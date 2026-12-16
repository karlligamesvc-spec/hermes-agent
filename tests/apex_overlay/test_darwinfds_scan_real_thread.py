"""ApexNodes hc-1400: the macOS holder scan keeps a real thread when a test swaps threading.Thread.

v1.0.4's persistence/sqlite/_state/darwinfds.py starts its walk thread under its scan lock, and the walk
takes that lock again when it ends. Many tests under tests/tui_gateway/ replace the global
``threading.Thread`` with a runner that calls the target inside ``start()``; with that stand-in the walk
runs in the caller, still under the lock, and the first state.db writer open on macOS never returns.
tests/conftest.py binds the scan to the real Thread class. These tests fail if that binding goes.
"""

from __future__ import annotations

import sqlite3
import sys
import threading

import pytest

from persistence.sqlite._state import darwinfds, dbfile

REAL_THREAD = threading.Thread


class _InlineThread:
    """The stand-in the tui_gateway tests install as threading.Thread."""

    def __init__(self, target=None, daemon=None, args=(), kwargs=None, name=None):
        self._target, self._args, self._kwargs = target, args, kwargs or {}

    def start(self):
        self._target(*self._args, **self._kwargs)


def test_the_scan_keeps_the_real_thread_class_and_every_other_threading_name(monkeypatch):
    monkeypatch.setattr(threading, "Thread", _InlineThread)
    monkeypatch.setattr(threading, "Event", type("PatchedEvent", (), {}))

    assert darwinfds.threading.Thread is REAL_THREAD
    assert darwinfds.threading.Event is threading.Event  # only Thread is pinned; the rest follows threading
    assert darwinfds.threading.Lock is threading.Lock
    assert darwinfds.threading.get_ident is threading.get_ident  # a name the scan does not use today


@pytest.mark.skipif(sys.platform != "darwin", reason="the libproc walk thread runs on macOS only")
def test_a_writer_open_under_an_inline_thread_stand_in_finishes_on_macos(tmp_path, monkeypatch):
    # A scan object of this test's own, so a stuck lock (binding removed) cannot reach other tests.
    scan = darwinfds._DarwinHolderScan()
    monkeypatch.setattr(darwinfds, "_SCAN", scan)
    db = tmp_path / "state.db"
    conn = sqlite3.connect(db)
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("CREATE TABLE t(x)")
    conn.commit()  # -wal and -shm exist, held (not deleted) by this process
    monkeypatch.setattr(threading, "Thread", _InlineThread)
    out = {}
    caller = REAL_THREAD(
        target=lambda: out.setdefault("holders", dbfile.iter_deleted_sqlite_sidecar_holders(db)), daemon=True)
    try:
        caller.start()
        caller.join(10)
        assert not caller.is_alive(), "the holder scan deadlocked on its own lock"
        assert out["holders"] == []
        assert scan.current is not None and scan.current.done.is_set()  # a real walk ran and ended
        assert not scan.lock.locked()
    finally:
        conn.close()
