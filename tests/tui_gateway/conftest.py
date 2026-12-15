"""tui_gateway test fixtures.

Several files here import ``tui_gateway.server`` inside a ``patch.dict("sys.modules", {"hermes_constants":
MagicMock(...)})`` window so the module binds a fixed home. The server's import graph reaches
``agent.process_bootstrap`` → ``hermes_bootstrap``, which is process boot: PM dependency activation reads
the real install root through ``hermes_constants`` and exits the process when that is a MagicMock.
Importing it once here, before any window opens, keeps boot out of the mocked import.

The SQLite backend is loaded whole here for the same window: ``patch.dict`` restores ``sys.modules`` on exit,
dropping every module first imported inside it. When the store's repository modules (``register_repository`` at
import) and the registry in ``persistence.sqlite._backend`` land in different generations, the next import of a
dropped repository module (``hosted_rooms`` imports ``hosted_room_attachments`` lazily) registers into a registry
that still holds it: ``sqlite repository 'hosted_room_attachments' already registered`` in a later file of the
same pooled worker.
"""

import hermes_bootstrap
import persistence.sqlite

import sys
import threading
import time

import pytest

from tests.waiting import DEFAULT_TIMEOUT

# The package's first public-name read imports every repository module.
_SQLITE_BACKEND = persistence.sqlite.SQLiteBackend


_TURN_WORKER_PREFIXES = ("prompt-submit-", "prompt-turn-")


@pytest.fixture(autouse=True)
def _reopen_full_duplex_mic():
    """A test that drives ``_shutdown_sessions`` closes the one-way full-duplex mic fence; lower it after."""
    yield
    if (srv := sys.modules.get("tui_gateway.server")) is not None:
        srv._fd_closed = False


@pytest.fixture(autouse=True)
def _join_leaked_turn_workers(monkeypatch):
    """Join the turn workers a test's prompt.submit started, before its patches undo.

    prompt.submit returns while its worker (``prompt-submit-<sid>``, which then
    starts ``prompt-turn-<sid>``) is still running. Unjoined, a worker finishes
    in a LATER test and emits message.start/complete through that test's
    patched ``_emit`` (seen as a stray ``row-id-trunc-sid`` message.complete in
    test_notification_poller_live_loop_requeues_foreign_completion_for_owner
    under load). Depending on ``monkeypatch`` makes this teardown run first, so
    the worker ends against the fakes of the test that started it.
    """
    # A worker wedged by an earlier test is that test's failure, not every later test's.
    inherited = set(threading.enumerate())
    yield

    def own_workers():
        return [
            t
            for t in threading.enumerate()
            if t not in inherited and t.name.startswith(_TURN_WORKER_PREFIXES) and t.is_alive()
        ]

    deadline = time.monotonic() + DEFAULT_TIMEOUT
    while workers := own_workers():
        for thread in workers:
            thread.join(timeout=max(0.0, deadline - time.monotonic()))
        if time.monotonic() >= deadline and (still := own_workers()):
            pytest.fail(f"turn workers still running at teardown: {[t.name for t in still]}")


@pytest.fixture()
def _no_session_boundary_hook(server, monkeypatch):
    """ApexNodes hc-1400: stub the session-boundary hook for a test that reaps a session through the real server.
    The hook runs plugin discovery on the reaper's thread, which outlives the test and claims the bundled plugins'
    module names for the next test in the same process. Not autouse: only the tests that ask for it lose the hook.
    ``server`` is the requesting module's own fixture, so this patches the module that test drives.
    Guard: tests/apex_overlay/test_plugin_namespace_not_leaked.py."""
    monkeypatch.setattr(server, "_notify_session_boundary", lambda *a, **k: None)


@pytest.fixture(autouse=True)
def _stop_notification_pollers_after_each_test():
    """ApexNodes hc-1400: stop every session notification poller a test left behind, after the test has run.

    ``server._init_session`` starts a ``tui-notif-poller-<sid>`` daemon thread. Its ticks open the session store
    through ``persistence_assembly`` looked up at call time, so a poller left by one test lands in whichever test
    shares the process next (seen as a wrong ``db_path`` in test_session_delete_rpc). Same teardown as
    test_tui_gateway_server.py's ``_reap_leaked_notification_pollers``, for every file here: set each stop event
    that is still clear, then join the live threads on one shared 3 s budget.
    Guard: tests/apex_overlay/test_notification_poller_not_leaked.py."""
    yield
    server = sys.modules.get("tui_gateway.server")
    if server is None:
        return
    registry = getattr(server, "_notification_pollers", None)
    if registry is None:
        return
    pollers = list(registry)
    for stop, _thread in pollers:
        if not stop.is_set():
            stop.set()
    deadline = time.monotonic() + 3.0
    for _stop, thread in pollers:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            break
        thread.join(timeout=remaining)
    registry[:] = [(stop, thread) for stop, thread in registry if thread.is_alive()]
