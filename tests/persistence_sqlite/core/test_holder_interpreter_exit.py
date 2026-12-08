"""A store holder still open when the interpreter exits never hangs the exit.

A registry-shared holder lives until the interpreter tears its modules down, so its ``__del__`` runs during
finalization. ``close()`` there would release it through the registry, an import, and finalization freezes
daemon threads wherever they are: one frozen while holding the import lock (a thread importing as the process
exits) blocks that import forever, so the process finishes its work and never exits. The child below leaves
such a holder open and freezes a daemon thread on the import lock as the interpreter starts to exit. A
faulthandler deadline prints every stack and ends the child if the exit hangs.
"""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import pytest

DEADLINE_S = 20
_ROOT = Path(__file__).resolve().parents[3]

_CHILD = """
import _imp, atexit, faulthandler, os, sys, threading
from pathlib import Path


def freeze_a_daemon_thread_on_the_import_lock():
    held = threading.Event()

    def hold():
        _imp.acquire_lock()
        held.set()
        threading.Event().wait()  # never set: the lock stays held through finalization

    threading.Thread(target=hold, daemon=True).start()
    held.wait()
    faulthandler.dump_traceback_later({deadline}, exit=True)


# Registered before anything else, so it is the last atexit callback to run.
atexit.register(freeze_a_daemon_thread_on_the_import_lock)

from persistence.sqlite import _registry

holder = _registry.acquire(Path(sys.argv[1]) / "state.db")
from persistence.sqlite._holder import StoreHolder


def report_then_finalize(self, _finalize=StoreHolder.__del__, _write=os.write, _finalizing=sys.is_finalizing):
    _write(1, b"finalized at exit: %d, still open: %d\\n" % (_finalizing(), self.__dict__.get("_conn") is not None))
    _finalize(self)


StoreHolder.__del__ = report_then_finalize
{keep}
del holder  # never released: only the registry holds it now
"""


@pytest.mark.parametrize("keep", [
    "",
    # The holder's module now outlives the registry, which imported it later, so the interpreter clears the
    # module's globals (``sys`` among them) before the registry's teardown finalizes the handle.
    'keep = sys.modules["persistence.sqlite._holder"]',
], ids=["registry-holds-it", "holder-module-globals-cleared-first"])
def test_an_open_shared_holder_cannot_hang_the_exit_on_a_frozen_import_lock(tmp_path, keep):
    child = subprocess.run(
        [sys.executable, "-c", _CHILD.format(deadline=DEADLINE_S, keep=keep), str(tmp_path)],
        cwd=_ROOT, capture_output=True, text=True, timeout=DEADLINE_S * 3, check=False,
    )

    output = child.stdout + child.stderr
    if child.returncode:  # the deadline ends a hung exit with 1 once it has printed every stack
        pytest.fail(f"the child exited {child.returncode}:\n{output}", pytrace=False)
    # The handle was still open when the exiting interpreter finalized it: the case that hung.
    assert "finalized at exit: 1, still open: 1" in child.stdout, output
    # A finalizer that raises during finalization prints a traceback, and printing it imports.
    assert "Exception ignored" not in child.stderr, output
