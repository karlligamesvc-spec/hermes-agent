"""ApexNodes hc-1400: a test that starts a session's notification poller must stop it before the next test runs.

``tui_gateway.server._init_session`` starts a ``tui-notif-poller-<sid>`` daemon thread per session. Clearing
``server._sessions`` does not stop it: every 5 s it reads the /loop and /heartbeat state of whatever store the
current ``HERMES_HOME`` names, through ``persistence_assembly.open_persistence`` looked up at call time. In a shared
pytest process that is the NEXT test's store, through that test's spy; this is how
``tests/tui_gateway/test_session_delete_rpc.py::test_session_delete_honors_params_profile_sessions_dir`` recorded
``hermes_test/state.db`` instead of the profile's.

The probe checks the stop events, not whether the threads are alive: a leaked poller sometimes exits on its own,
so a thread count would pass by luck. The listed files are every file that calls ``_init_session`` without
stubbing or reaping the poller (hc-1400 inventory); the teardown itself is tests/tui_gateway/conftest.py's
``_stop_notification_pollers_after_each_test``. Limit: only these files are run here; a shared-process run finds
new ones.
"""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]

POLLER_STARTING_TESTS = (
    "tests/tui_gateway/test_compute_host_routed_secret_hydration.py",
    "tests/tui_gateway/test_compute_host_turn_protocol.py",
    "tests/tui_gateway/test_remote_backend_launch_cwd.py",
    "tests/tui_gateway/test_review_summary_callback.py",
    "tests/tui_gateway/test_session_resume_db_ownership.py",
)

PROBE = '''
import sys


def test_every_notification_poller_was_told_to_stop():
    server = sys.modules.get("tui_gateway.server")
    pollers = list(getattr(server, "_notification_pollers", []) or [])
    unstopped = sorted(thread.name for stop, thread in pollers if not stop.is_set())
    assert unstopped == [], f"a test left notification pollers running: {unstopped}"
'''


def test_poller_starting_tests_stop_their_notification_pollers(tmp_path):
    probe = tmp_path / "test_zz_notification_poller_probe.py"
    probe.write_text(PROBE, encoding="utf-8")
    # The child builds its own hermetic home: an inherited HERMES_HOME reads as the real home to its tripwire.
    scratch = tmp_path / "tmp"
    scratch.mkdir()
    env = {k: v for k, v in os.environ.items()
           if k not in ("HERMES_HOME", "TMPDIR", "TMP", "TEMP", "HERMES_SCRATCH_DIR", "HERMES_TEST_SANDBOX_HOME")}
    env["TMPDIR"] = str(scratch)
    result = subprocess.run(
        [sys.executable, "-m", "pytest", "-q", "-p", "no:cacheprovider", "-p", "no:randomly",
         f"--rootdir={REPO}", f"--basetemp={tmp_path / 'bt'}", *POLLER_STARTING_TESTS, str(probe)],
        cwd=REPO, env=env, capture_output=True, text=True, timeout=600, check=False,
    )
    tail = "\n".join((result.stdout + result.stderr).splitlines()[-25:])
    assert result.returncode == 0, tail
