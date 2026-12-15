"""ApexNodes hc-1400: no test may leave hosted-room task progress behind for the next test in the same process.

``tui_gateway.hosted_room_member_activity._progress`` is a process-wide table keyed by ``(room_id, task_id)``.
Task ids are derived from the room and its source event, so two tests that build the same room (``room`` /
``source``) get the same key. ``groups.retry`` leaves a fencing entry for generation 2, and a later test's
generation-1 progress for that key is then dropped: ``test_peer_poll_uses_the_task_generation_and_late_replaced_
polls_stay_out`` read ``{}`` after ``test_retry_row_round_trips_through_groups_retry`` shared its process. CI runs
one file per process, so only shared-process runs (``HERMES_TEST_POOLED=1``, a plain ``pytest`` over many files)
hit it. ``tests/conftest.py::_forget_hosted_room_task_progress`` empties the table around every test.

This runs the writers found in the hc-1400 inventory, then the test that was hurt, then a probe outside ``tests/``
(no conftest applies to it) that asks whether the table is empty, all in one child pytest process.

Limit: this guards the autouse reset, not new module-level tables a future test may leak.
"""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]

PROGRESS_WRITING_TESTS = (
    "tests/tui_gateway/test_change_watcher_groups.py::test_member_progress_is_signed_once_for_the_process",
    "tests/tui_gateway/test_change_watcher_groups.py::test_finished_attempts_fencing_entries_move_no_room",
    "tests/tui_gateway/test_groups_retry_coordinates.py::test_retry_row_round_trips_through_groups_retry",
)

HURT_TEST = (
    "tests/tui_gateway/test_hosted_room_peer_progress.py::"
    "test_peer_poll_uses_the_task_generation_and_late_replaced_polls_stay_out"
)

PROBE = '''
import sys


def test_no_hosted_room_task_progress_is_left_behind():
    activity = sys.modules["tui_gateway.hosted_room_member_activity"]
    assert dict(activity._progress) == {}, f"a test left hosted-room task progress: {dict(activity._progress)}"
'''


def test_progress_writing_tests_leave_no_task_progress_for_the_next_test(tmp_path):
    probe = tmp_path / "test_zz_room_task_progress_probe.py"
    probe.write_text(PROBE, encoding="utf-8")
    # The child builds its own hermetic home: an inherited HERMES_HOME reads as the real home to its tripwire.
    scratch = tmp_path / "tmp"
    scratch.mkdir()
    env = {k: v for k, v in os.environ.items()
           if k not in ("HERMES_HOME", "TMPDIR", "TMP", "TEMP", "HERMES_SCRATCH_DIR", "HERMES_TEST_SANDBOX_HOME")}
    env["TMPDIR"] = str(scratch)
    result = subprocess.run(
        [sys.executable, "-m", "pytest", "-q", "-p", "no:cacheprovider", "-p", "no:randomly",
         f"--rootdir={REPO}", f"--basetemp={tmp_path / 'bt'}", *PROGRESS_WRITING_TESTS, HURT_TEST, str(probe)],
        cwd=REPO, env=env, capture_output=True, text=True, timeout=600, check=False,
    )
    tail = "\n".join((result.stdout + result.stderr).splitlines()[-25:])
    assert result.returncode == 0, tail
    assert f"{len(PROGRESS_WRITING_TESTS) + 2} passed" in result.stdout, tail
