"""The session teardown closes the registry-shared stores a test left open (hc-1337).

``_close_leaked_session_dbs`` leaves registry-shared holders to the registry, and nothing closed
them before the interpreter exited. Their ``__del__`` then closed them during finalization. That
close imports ``persistence.sqlite._registry``, and a daemon thread frozen while holding the import
lock made it wait forever: the process printed "1 passed" and never exited
(tests/gateway/test_active_list_viewer_requests.py on fork CI). A store opened by modules imported
inside ``patch.dict(sys.modules)`` must be closed too: the session imports the one registry first.
"""
from __future__ import annotations

import os
import subprocess
import sys
import textwrap
from pathlib import Path

import pytest

from tests import conftest as suite_conftest

REPO_ROOT = Path(__file__).resolve().parents[1]

# Loaded into a child pytest session (PYTEST_PLUGINS). During the session it opens a shared holder
# and never releases it, as a leaking test does. After the suite's own teardown it starts a daemon
# thread that holds the import lock, as plugin loads and prompt observers did when the process
# exited. A deadline ends the child with every thread's stack if the exit hangs anyway.
_EXIT_HAZARD = textwrap.dedent("""
    import _imp, faulthandler, sys, threading, time, types, weakref
    from pathlib import Path
    from unittest.mock import patch

    import pytest


    def pytest_sessionstart(session):
        {opens_the_store}
        session.config.left_open = holder._shared_registry_owned and holder._conn is not None
        # From here only the registry holds it: at exit it is garbage the interpreter's last
        # collection frees, which is where hc-1337's finalizer ran.
        session.config.leaked_holder = weakref.ref(holder)


    @pytest.hookimpl(trylast=True)
    def pytest_unconfigure(config):
        def imports_forever():
            while True:
                _imp.acquire_lock()
                time.sleep(0.05)
                _imp.release_lock()

        threading.Thread(target=imports_forever, daemon=True).start()
        while not _imp.lock_held():
            time.sleep(0.01)
        holder = config.leaked_holder()
        still_open = holder is not None and holder.__dict__.get("_conn") is not None
        del holder
        print(f"import lock held at exit; shared holder left open by the session: {{config.left_open}};"
              f" still open at exit: {{still_open}}", flush=True)
        faulthandler.dump_traceback_later(30, exit=True)
""")

_OPENED_DIRECTLY = """
from persistence.sqlite import _registry

holder = _registry.acquire(Path({db!r}))
"""

# As in tests/tui_gateway/test_loop_command.py: modules imported inside ``patch.dict(sys.modules)``
# open the store, and the block drops them when it ends. Something outside sys.modules keeps that
# registry alive until exit, as each dropped tui_gateway.server's idle reaper thread did there.
_OPENED_INSIDE_PATCHED_SYS_MODULES = """
with patch.dict(sys.modules):
    from persistence.sqlite import _registry

    holder = _registry.acquire(Path({db!r}))
keeper = types.ModuleType("keeps_the_registry_alive")
keeper.registry = _registry
sys.modules[keeper.__name__] = keeper
"""


def test_session_teardown_closes_shared_stores_before_removing_its_temp_root(monkeypatch):
    from persistence.sqlite import _registry

    steps = []
    monkeypatch.setattr(_registry, "close_all", lambda: steps.append("close shared stores") or 0)
    monkeypatch.setattr(suite_conftest, "_reap_session_hermes_processes", lambda config: steps.append("reap"))
    monkeypatch.setattr(suite_conftest, "_remove_relocated_basetemp", lambda config: steps.append("remove temp root"))

    suite_conftest.pytest_unconfigure(object())

    # A store still open keeps its files open, and Windows cannot delete open files.
    assert steps.index("close shared stores") < steps.index("remove temp root"), steps


@pytest.mark.parametrize("opens_the_store", [_OPENED_DIRECTLY, _OPENED_INSIDE_PATCHED_SYS_MODULES],
                         ids=["directly", "inside-patched-sys-modules"])
def test_a_shared_holder_left_open_cannot_hang_the_exit(tmp_path, opens_the_store):
    opens = textwrap.indent(opens_the_store.format(db=str(tmp_path / "state.db")).strip(), "    ").lstrip()
    (tmp_path / "exit_hazard.py").write_text(_EXIT_HAZARD.format(opens_the_store=opens), encoding="utf-8")
    env = {**os.environ, "PYTEST_PLUGINS": "exit_hazard",
           "PYTHONPATH": os.pathsep.join(filter(None, [str(tmp_path), os.environ.get("PYTHONPATH")]))}

    # Collecting is enough: the session starts, the suite's teardown runs, the interpreter exits.
    proc = subprocess.run(
        [sys.executable, "-m", "pytest", __file__, "--collect-only", "-q", "-p", "no:cacheprovider"],
        cwd=REPO_ROOT, env=env, capture_output=True, text=True, timeout=120, check=False,
    )

    out = proc.stdout + proc.stderr
    assert "shared holder left open by the session: True; still open at exit: False" in out, out
    assert proc.returncode == 0, out  # the exit did not hang until the deadline
