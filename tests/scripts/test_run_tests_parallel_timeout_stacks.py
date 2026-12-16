"""scripts/run_tests_parallel.py shows where a timed-out file hangs, even after its summary line.

A file can pass every test, print "1 passed" and then never exit: during interpreter finalization
a finalizer waited forever on the import lock that a frozen daemon thread held (hc-1337,
tests/gateway/test_active_list_viewer_requests.py). The runner SIGKILL'd it at the file timeout,
and the log showed only the green summary. Now the file's pytest runs with faulthandler on and
gets SIGABRT first, so the log carries the stack of the code that hangs.
"""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
import textwrap
import time
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]

# hc-1337's shape: the test passes, then a finalizer that the interpreter's last collection runs
# never returns. A grandchild in the file's process group must still be SIGKILL'd afterwards.
_HANGS_IN_A_FINALIZER = textwrap.dedent("""
    import os, subprocess, time

    _grandchild = subprocess.Popen(["sleep", "600"], env={{"PATH": os.environ["PATH"]}})
    with open({pid_file!r}, "w", encoding="utf-8") as fh:
        fh.write(str(_grandchild.pid))


    class _HoldsTheExit:
        def __del__(self, sleep=time.sleep):
            sleep(600)


    _held = _HoldsTheExit()
    _held.cycle = _held  # only a collection frees it, and the last one runs in finalization


    def test_passes():
        pass
""")

# A fork-server child never finalizes (it leaves through os._exit); its exit runs atexit handlers.
_HANGS_IN_AN_ATEXIT_HANDLER = textwrap.dedent("""
    import atexit, time


    def _holds_the_exit():
        time.sleep(600)


    atexit.register(_holds_the_exit)


    def test_passes():
        pass
""")


def _run_runner(tmp_path: Path, probe: str, *, fork_server: bool) -> subprocess.CompletedProcess:
    runner_root = tmp_path / "runner-root"
    (runner_root / "scripts" / "ci").mkdir(parents=True)
    for rel in ("run_tests_parallel.py", "run_tests_launch.py", "run_tests_fork_child.py", "ci/list_os_marked_tests.py"):
        shutil.copy2(REPO_ROOT / "scripts" / rel, runner_root / "scripts" / rel)
    # ApexNodes hc-1400: since v1.0.4 the runner imports scripts/run_tests/split.py; copied the way
    # upstream's own runner-root tests copy it (tests/scripts/test_run_tests_parallel.py).
    shutil.copytree(REPO_ROOT / "scripts" / "run_tests", runner_root / "scripts" / "run_tests",
                    ignore=shutil.ignore_patterns("__pycache__"))
    probe_dir = tmp_path / "probe"
    probe_dir.mkdir()
    (probe_dir / "test_probe_exit_hang.py").write_text(probe, encoding="utf-8")
    env = {**os.environ, "PYTEST_DISABLE_PLUGIN_AUTOLOAD": "1", "HERMES_TEST_FORKSERVER": "1" if fork_server else ""}
    return subprocess.run(
        [sys.executable, str(runner_root / "scripts" / "run_tests_parallel.py"), "--paths", str(probe_dir),
         "-j", "1", "--file-timeout", "10", "--file-retries", "0"],
        cwd=probe_dir, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        encoding="utf-8", errors="replace", timeout=120, check=False,
    )


def _assert_stack_of_the_hang(out: str, frame: str) -> None:
    assert "1 passed" in out, out  # landing: the hang came after the summary line
    assert "10s exceeded; process tree SIGKILL'd; SIGABRT first" in out, out
    assert "Fatal Python error: Aborted" in out, out
    assert f"in {frame}" in out, out
    assert "interpreter crashed" not in out, out  # the runner's own SIGABRT is not reported as a crash


def _pid_alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)  # windows-footgun: ok -- POSIX-only test
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


@pytest.mark.platforms("posix")
def test_a_file_hung_in_finalization_after_its_summary_shows_the_finalizer(tmp_path: Path) -> None:
    pid_file = tmp_path / "grandchild.pid"
    proc = _run_runner(tmp_path, _HANGS_IN_A_FINALIZER.format(pid_file=str(pid_file)), fork_server=False)

    assert proc.returncode != 0, proc.stdout
    _assert_stack_of_the_hang(proc.stdout, "__del__")
    grandchild = int(pid_file.read_text(encoding="utf-8-sig"))
    deadline = time.monotonic() + 5
    while _pid_alive(grandchild) and time.monotonic() < deadline:
        time.sleep(0.1)
    assert not _pid_alive(grandchild), "the timed-out file's grandchild outlived it"


@pytest.mark.platforms("linux")
def test_a_fork_server_file_hung_in_its_exit_after_its_summary_shows_the_handler(tmp_path: Path) -> None:
    proc = _run_runner(tmp_path, _HANGS_IN_AN_ATEXIT_HANDLER, fork_server=True)

    assert proc.returncode != 0, proc.stdout
    assert "fork server: on" in proc.stdout, proc.stdout
    _assert_stack_of_the_hang(proc.stdout, "_holds_the_exit")
