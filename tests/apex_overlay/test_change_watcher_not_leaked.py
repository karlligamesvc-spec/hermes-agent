"""ApexNodes hc-1400: no test that drives the real ``handle_ws`` may leave the process-wide change watcher running.

``tui_gateway.ws.handle_ws`` calls ``server._ensure_skin_watcher()``, which starts the ``hermes-change-watcher``
thread once per process and never stops it. A test that leaves it running makes the thread broadcast
``skills.changed`` / ``sessions.changed`` into whichever test shares the process next (seen as extra frames in
``tests/tui_gateway/test_ws_concurrent_reads.py`` and an extra event in
``tests/apex_overlay/test_cron_desktop_delivery_seam.py`` when files share one pytest process). CI runs one file per
process, so only shared-process runs (``HERMES_TEST_POOLED=1``, a plain ``pytest`` over many files) hit it.

The files below are every test path that reached the real ``_ensure_skin_watcher`` in the hc-1400 inventory; each
now stubs it. This runs them in one child pytest process and then asks that process whether the thread exists.

Limit: this only guards these tests against regressing. A new test that starts the watcher without stubbing it is
not covered here; a shared-process run (one plain ``pytest`` over many files, or ``HERMES_TEST_POOLED=1``) finds it.
"""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]

WATCHER_STARTING_TESTS = (
    "tests/gateway/test_restart_wait_prompt_reach.py::test_restart_wait_lets_a_webapp_tab_dial_back_in_to_answer_the_parked_prompt",
    "tests/gateway/test_session_hello.py::test_the_ready_frame_advertises_the_fold_and_the_skin_etag_per_connection",
    "tests/gateway/test_session_hello.py::test_malformed_display_or_skin_config_falls_back_to_default_skin_for_ready_and_etag",
    "tests/hermes_cli/test_webapp_socket_profile_scope.py::test_billing_state_on_a_webapp_socket_reaches_its_tickets_profile_portal",
    "tests/tui_gateway/test_tui_gateway_ws.py",
    "tests/tui_gateway/test_ws_keepalive_strikes.py",
)

PROBE = '''
import threading


def test_no_change_watcher_thread_is_left_running():
    alive = sorted(t.name for t in threading.enumerate() if t.name == "hermes-change-watcher")
    assert alive == [], f"a test left the process-wide change watcher running: {alive}"
'''


def test_watcher_starting_tests_leave_no_change_watcher_thread(tmp_path):
    probe = tmp_path / "test_zz_change_watcher_probe.py"
    probe.write_text(PROBE, encoding="utf-8")
    # The child builds its own hermetic home: an inherited HERMES_HOME reads as the real home to its tripwire.
    scratch = tmp_path / "tmp"
    scratch.mkdir()
    env = {k: v for k, v in os.environ.items()
           if k not in ("HERMES_HOME", "TMPDIR", "TMP", "TEMP", "HERMES_SCRATCH_DIR", "HERMES_TEST_SANDBOX_HOME")}
    env["TMPDIR"] = str(scratch)
    result = subprocess.run(
        [sys.executable, "-m", "pytest", "-q", "-p", "no:cacheprovider", "-p", "no:randomly",
         f"--rootdir={REPO}", f"--basetemp={tmp_path / 'bt'}", *WATCHER_STARTING_TESTS, str(probe)],
        cwd=REPO, env=env, capture_output=True, text=True, timeout=600, check=False,
    )
    tail = "\n".join((result.stdout + result.stderr).splitlines()[-25:])
    assert result.returncode == 0, tail
