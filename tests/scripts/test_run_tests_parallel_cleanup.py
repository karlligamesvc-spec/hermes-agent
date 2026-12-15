"""scripts/run_tests_parallel.py deletes an attempt's temp root even where a test left it locked.

A file the runner kills (its file timeout) never runs its own ``finally``, so a folder it made mode 000
is still mode 000 when the runner deletes the attempt's root. The old cleanup handed each failed path
back to the call that failed; on the fd-based walk (Linux, macOS) that call is ``os.open``, which cannot
take a bare path, and the TypeError escaped the runner's own ``finally``: the file read "runner crashed"
instead of its timeout (tests/hermes_cli/test_plugin_identity_property.py on the macOS lane, 2026-12-04).
"""

from __future__ import annotations

import importlib.util
import os
import shutil
import stat
import subprocess
import sys
import textwrap
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
_RUNNER_PATH = REPO_ROOT / "scripts" / "run_tests_parallel.py"

pytestmark = pytest.mark.skipif(
    hasattr(os, "geteuid") and os.geteuid() == 0, reason="root reads and writes a mode-000 folder anyway",
)


def _load_runner():
    spec = importlib.util.spec_from_file_location("run_tests_parallel", _RUNNER_PATH)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


@pytest.fixture(autouse=True)
def _tmp_path_stays_removable(tmp_path: Path):
    """Whatever a test left locked (and a reverted fix leaves), pytest can still clear tmp_path."""
    yield
    stack = [tmp_path]
    while stack:
        path = stack.pop()
        try:
            if hasattr(os, "chflags") and not os.path.islink(path):
                os.chflags(path, 0)
            if not stat.S_ISDIR(os.lstat(path).st_mode):
                continue
            os.chmod(path, 0o700)
            stack.extend(path.iterdir())
        except OSError:
            continue


# Shape -> (files to create, (folder, mode) locks applied in order, the call a plain rmtree fails at first).
# By name: tests/home_io_guard.py wraps the os functions during a test.
_SHAPES = {
    # What test_plugin_identity_property.py leaves when it is killed inside a "catalog+unreadable" case.
    "unreadable folder": (["plugins/zz-broken/plugin.yaml", "plugins/zz-broken/__init__.py"],
                          [("plugins/zz-broken", 0o000)], "open"),
    "folder without read permission": (["w/a.txt"], [("w", 0o300)], "open"),
    "unreadable folder inside a read-only one": (["ro/locked/a.txt"], [("ro/locked", 0o000), ("ro", 0o500)], "open"),
    "read-only folder": (["ro/a.txt", "ro/sub/b.txt"], [("ro", 0o500)], "unlink"),
    "folder without search permission": (["nx/a.txt"], [("nx", 0o600)], "unlink"),
}


def _build(root: Path, files: list[str], locks: list[tuple[str, int]]) -> None:
    for rel in files:
        (root / rel).parent.mkdir(parents=True, exist_ok=True)
        (root / rel).write_text("x", encoding="utf-8")
    for rel, mode in locks:
        (root / rel).chmod(mode)


@pytest.mark.platforms("posix")  # mode bits lock a folder only on POSIX
@pytest.mark.parametrize("shape", sorted(_SHAPES))
def test_cleanup_removes_what_a_killed_test_left_locked(tmp_path: Path, shape: str) -> None:
    files, locks, first_failure = _SHAPES[shape]
    plain, forced = tmp_path / "plain", tmp_path / "forced"
    _build(plain, files, locks)
    _build(forced, files, locks)

    # Landing: the shape stops a plain rmtree, and at the call the old retry could not make again.
    reported: list[str] = []
    shutil.rmtree(plain, onerror=lambda func, _path, _exc: reported.append(func.__name__))
    assert plain.exists() and reported
    if first_failure != "open" or shutil.rmtree.avoids_symlink_attacks:  # os.open: the fd-based walk only
        assert first_failure in reported, reported

    _load_runner()._rmtree_force(str(forced))

    assert not forced.exists()


@pytest.mark.platforms("posix")
def test_cleanup_changes_nothing_outside_the_tree_or_through_a_symlink(tmp_path: Path) -> None:
    outside = tmp_path / "outside"
    (outside / "kept").mkdir(parents=True)
    outside.chmod(0o500)
    container = tmp_path / "container"
    root = container / "root"
    _build(root, ["ro/a.txt"], [])
    (root / "ro" / "link").symlink_to(outside, target_is_directory=True)
    (root / "ro").chmod(0o500)  # the link cannot be unlinked until its folder is writable again
    root.chmod(0o000)  # the root itself fails first: the folder above it is not the tree's
    container.chmod(0o755)

    _load_runner()._rmtree_force(str(root))

    assert not os.path.lexists(root)
    assert stat.S_IMODE(container.stat().st_mode) == 0o755
    assert stat.S_IMODE(outside.stat().st_mode) == 0o500
    assert (outside / "kept").is_dir()


@pytest.mark.platforms("macos")  # an owner can make a file immutable (chflags uchg) only on macOS / BSD
def test_cleanup_gives_up_on_a_file_it_cannot_remove_instead_of_retrying_forever(tmp_path: Path) -> None:
    root = tmp_path / "root"
    _build(root, ["d/stuck.txt"], [])
    os.chflags(root / "d" / "stuck.txt", stat.UF_IMMUTABLE)
    with pytest.raises(PermissionError):  # landing: unlocking cannot help this one
        os.unlink(root / "d" / "stuck.txt")

    _load_runner()._rmtree_force(str(root))

    assert (root / "d" / "stuck.txt").exists()


@pytest.mark.platforms("posix")
def test_a_file_killed_while_a_folder_is_locked_reports_its_death_not_a_runner_crash(tmp_path: Path) -> None:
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
    marker = probe_dir / "locked-at.txt"
    # SIGKILL as the file timeout sends it: the test's own finally never runs.
    (probe_dir / "test_probe_locked_then_killed.py").write_text(textwrap.dedent(f"""
        import os, pathlib, signal

        def test_locks_a_folder_then_dies(tmp_path):
            locked = tmp_path / "zz-broken"
            locked.mkdir()
            (locked / "plugin.yaml").write_text("name: zz-broken")
            locked.chmod(0)
            pathlib.Path({str(marker)!r}).write_text(os.environ["PYTEST_DEBUG_TEMPROOT"])
            os.kill(os.getpid(), signal.SIGKILL)
    """), encoding="utf-8")

    env = {**os.environ, "PYTEST_DISABLE_PLUGIN_AUTOLOAD": "1"}
    proc = subprocess.run(
        [sys.executable, str(runner_root / "scripts" / "run_tests_parallel.py"), "--paths", str(probe_dir),
         "-j", "1", "--file-timeout", "60", "--file-retries", "0"],
        cwd=probe_dir, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        encoding="utf-8", errors="replace", timeout=120, check=False,
    )

    attempt_root = Path(marker.read_text(encoding="utf-8"))  # landing: the folder was locked before the kill
    assert proc.returncode != 0
    assert "runner crashed" not in proc.stdout, proc.stdout
    assert "killed by SIGKILL" in proc.stdout, proc.stdout
    assert not os.path.lexists(attempt_root)
