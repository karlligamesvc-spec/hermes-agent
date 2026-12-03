"""Another connection's last close removes state.db-wal/-shm while a store holder opens.

SQLite checkpoints the WAL, unlinks -wal/-shm and only then closes their descriptors. Besides the
writability preflight (test_readonly_preflight.py), an opener racing that close failed
in two places: the pre-connect retired-generation scan took the closing connection for a holder
(false FATAL), and the sidecar chmod hit the unlink (raw FileNotFoundError). Both made
test_concurrent_quarantine_no_clobber flaky (hc-1019).
"""

import os
from pathlib import Path

import pytest

from persistence.sqlite import _holder
from persistence.sqlite._state import dbfile as state_dbfile
from persistence.sqlite._state.errors import DeletedWalGenerationError


@pytest.fixture
def scans(monkeypatch):
    """Scripted results of successive holder scans, with no real pause between the two looks."""
    script: list[list[tuple[int, str]]] = []
    monkeypatch.setattr(state_dbfile, "_HOLDER_CONFIRM_SECONDS", 0)
    monkeypatch.setattr(state_dbfile, "iter_deleted_sqlite_sidecar_holders",
                        lambda _path: script.pop(0) if script else [])
    return script


def test_a_connection_closing_during_the_scan_is_not_a_holder(tmp_path, scans):
    wal = str(tmp_path / "state.db-wal")
    scans += [[(4242, wal)], []]  # first look lands between the unlink and the close; second: fd gone

    state_dbfile.refuse_deleted_wal_generation(tmp_path / "state.db")

    assert scans == [], "both looks must be taken"


@pytest.mark.parametrize("second_look", [
    [(4242, "state.db-wal")],  # the same holder, still there
    [(5151, "state.db-shm")],  # a holder that appeared while the opener waited
], ids=["same-holder", "new-holder"])
def test_a_holder_on_the_second_look_is_refused(tmp_path, scans, second_look):
    scans += [[(4242, str(tmp_path / "state.db-wal"))],
              [(pid, str(tmp_path / name)) for pid, name in second_look]]

    with pytest.raises(DeletedWalGenerationError):
        state_dbfile.refuse_deleted_wal_generation(tmp_path / "state.db")


@pytest.mark.platforms("posix")  # the 0600 tightening is POSIX-only
@pytest.mark.parametrize("vanishing", ["state.db-wal", "state.db-shm"])
def test_sidecar_tightening_skips_a_sidecar_removed_after_its_lstat(tmp_path, monkeypatch, vanishing):
    names = ("state.db", "state.db-wal", "state.db-shm")
    db = tmp_path / "state.db"
    for name in names:
        (tmp_path / name).write_bytes(b"")
        os.chmod(tmp_path / name, 0o644)
    gone = tmp_path / vanishing
    real_chmod = _holder._chmod_pinned_inode
    landed = []

    # The close lands after the lstat, right before the real chmod reaches the inode (a no-follow
    # chmod of the path, or an O_PATH descriptor and /proc/self/fd on Linux).
    def close_lands_first(path, mode):
        if Path(path) == gone:
            landed.append(path)
            gone.unlink()
        return real_chmod(path, mode)

    monkeypatch.setattr(_holder, "_chmod_pinned_inode", close_lands_first)
    _holder._secure_state_db_files(db)

    survivors = [tmp_path / name for name in names if name != vanishing]
    assert len(landed) == 1
    assert not gone.exists()
    assert {p.name: p.stat().st_mode & 0o777 for p in survivors} == {p.name: 0o600 for p in survivors}
