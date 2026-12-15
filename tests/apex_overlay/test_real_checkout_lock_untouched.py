"""ApexNodes hc-1400: code under test that takes the checkout lock must not write this repository's real lock file.

Paused-gateway recovery resumes under the checkout lock (``update_pause_record._resume_claimed`` ->
``UpdateLock.acquire_checkout(install_root())``), and ``install_root()`` is this repository. Without
the suite-wide redirect a gateway test left ``<git common dir>/hermes-update.lock`` (or
``<repo>/.hermes-update.lock`` for a tree without ``.git``) behind, recording the test process.
"""

from __future__ import annotations

from pathlib import Path

from hermes_cli import update_lock
from hermes_cli import update_pause_record as pause_record


def _real_lock_paths() -> list[Path]:
    # Resolved without update_lock.checkout_lock_path, which is the seam under test.
    repo = Path(update_lock.__file__).resolve().parents[1]
    common = update_lock._git_common_dir(repo)
    paths = [repo / update_lock.CHECKOUT_LOCK_NAME]
    if common is not None:
        paths.append(common / update_lock.GIT_CHECKOUT_LOCK_NAME)
    return paths


def _snapshot(paths: list[Path]) -> dict[Path, tuple | None]:
    out: dict[Path, tuple | None] = {}
    for path in paths:
        try:
            stat = path.stat()
        except FileNotFoundError:
            out[path] = None
            continue
        out[path] = (stat.st_ino, stat.st_mtime_ns, path.read_bytes())
    return out


def test_taking_the_checkout_lock_for_this_repo_leaves_its_real_lock_file_alone():
    paths = _real_lock_paths()
    before = _snapshot(paths)
    fence = update_lock.UpdateLock()
    assert fence.acquire_checkout(pause_record.install_root()), "premise: the lock was taken"
    try:
        assert update_lock.holds_checkout_lock(pause_record.install_root()), "premise: held by this process"
    finally:
        fence.release()
    assert _snapshot(paths) == before, f"a test wrote this repository's real checkout lock: {paths}"
