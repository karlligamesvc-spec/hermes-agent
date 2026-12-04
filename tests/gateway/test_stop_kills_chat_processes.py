"""Invariant: messaging ``/stop`` kills the background processes THIS chat's session started (idle, or
mid-turn through the busy fast path) and never another chat's, so a forgotten server cannot outlive
the stop that should have ended it. Real ``GatewayRunner``, real process registry, real ``sleep``.
"""
import pytest

from gateway.config import GatewayConfig, Platform, PlatformConfig
from gateway.platforms.event import MessageEvent, MessageType
from gateway.run import GatewayRunner
from gateway.session import SessionSource
from tests.gateway.test_stop_ends_background_delegations import _Adapter
from terminal_backends.process_registry import process_registry

pytestmark = pytest.mark.platforms("posix")


def _status(key: str) -> list[str]:
    return [p["status"] for p in process_registry.list_sessions(session_key=key)]


@pytest.mark.asyncio
@pytest.mark.parametrize("session_state", ["idle", "busy"])
async def test_stop_kills_only_this_chats_background_processes(monkeypatch, session_state):
    monkeypatch.setenv("TELEGRAM_ALLOWED_USERS", "u1")
    adapter = _Adapter()
    runner = GatewayRunner(config=GatewayConfig(platforms={Platform.TELEGRAM: PlatformConfig(enabled=True, token="x")}))
    runner.adapters = {Platform.TELEGRAM: adapter}
    def chat(chat_id: str) -> MessageEvent:
        source = SessionSource(platform=Platform.TELEGRAM, chat_id=chat_id, chat_type="dm", user_id="u1",
                               user_name="tester")
        return MessageEvent(text="/stop", message_type=MessageType.TEXT, source=source)
    event = chat(f"mine-{session_state}")
    source, key = event.source, adapter._event_session_key(event)
    other_key = adapter._event_session_key(chat(f"other-{session_state}"))
    mine = process_registry.spawn_local("sleep 300", session_key=key)
    other = process_registry.spawn_local("sleep 300", session_key=other_key)
    try:
        if session_state == "busy":
            reply = await runner._busy_stop_command(event, key, source)
        else:
            reply = await runner._handle_stop_command(event)
        assert "background process" in str(reply), reply  # not "No active task to stop."
        assert _status(key) == ["exited"]
        assert _status(other_key) == ["running"]  # another chat's process is untouched
    finally:
        for proc in (mine, other):
            process_registry.kill_process(proc.id)


@pytest.mark.asyncio
async def test_stop_kills_a_process_a_subagent_handed_back_to_this_chat(monkeypatch):
    """``handoff_process`` re-keys a subagent's process to the parent agent's ``session_id`` (the
    conversation id), not the route key: an idle ``/stop`` still ends it, and never another chat's."""
    monkeypatch.setenv("TELEGRAM_ALLOWED_USERS", "u1")
    adapter = _Adapter()
    runner = GatewayRunner(config=GatewayConfig(platforms={Platform.TELEGRAM: PlatformConfig(enabled=True, token="x")}))
    runner.adapters = {Platform.TELEGRAM: adapter}

    def chat(chat_id: str) -> MessageEvent:
        source = SessionSource(platform=Platform.TELEGRAM, chat_id=chat_id, chat_type="dm", user_id="u1",
                               user_name="tester")
        return MessageEvent(text="/stop", message_type=MessageType.TEXT, source=source)

    event, other_event = chat("handoff-mine"), chat("handoff-other")
    mine_sid = (await runner.async_session_store.get_or_create_session(event.source)).session_id
    other_sid = (await runner.async_session_store.get_or_create_session(other_event.source)).session_id
    mine = process_registry.spawn_local("sleep 300", session_key=mine_sid)
    other = process_registry.spawn_local("sleep 300", session_key=other_sid)
    try:
        reply = await runner._handle_stop_command(event)
        assert "background process" in str(reply), reply
        assert _status(mine_sid) == ["exited"]
        assert _status(other_sid) == ["running"]
    finally:
        for proc in (mine, other):
            process_registry.kill_process(proc.id)


@pytest.mark.asyncio
async def test_stop_kills_the_child_of_a_shell_that_ignores_sigterm(monkeypatch):
    """The interactive ``bash -lic`` wrapper ignores SIGTERM, so the tree kill SIGKILLs it before the
    child it started; the child is reparented away from the gateway by the time its own SIGKILL comes.
    ``/stop`` still ends it and says so (CI caught "No active task to stop." when the wrapper was still
    starting up at ``/stop``, so its first snapshot missed the child). Here both ignore SIGTERM, which
    makes that order certain: the child is only ever ended by the SIGKILL that follows the shell's."""
    import os
    import signal

    import psutil

    from terminal_backends.process_registry import ProcessRegistry
    from tests.waiting import wait_until

    monkeypatch.setattr(ProcessRegistry, "_daemon_term_grace_seconds", staticmethod(lambda: 0.2))
    monkeypatch.setenv("TELEGRAM_ALLOWED_USERS", "u1")
    adapter = _Adapter()
    runner = GatewayRunner(config=GatewayConfig(platforms={Platform.TELEGRAM: PlatformConfig(enabled=True, token="x")}))
    runner.adapters = {Platform.TELEGRAM: adapter}
    source = SessionSource(platform=Platform.TELEGRAM, chat_id="ignores-term", chat_type="dm", user_id="u1",
                           user_name="tester")
    event = MessageEvent(text="/stop", message_type=MessageType.TEXT, source=source)
    key = adapter._event_session_key(event)
    # The shell's own trap is not enough: zsh does not pass an ignored SIGTERM on to its children.
    proc = process_registry.spawn_local("""trap '' TERM; sh -c "trap '' TERM; exec sleep 300" & wait""",
                                        session_key=key)

    def dead(p) -> bool:
        try:
            return p.status() == psutil.STATUS_ZOMBIE
        except psutil.NoSuchProcess:
            return True

    def sleep_child():
        try:
            return next((c for c in shell.children() if c.name() == "sleep"), None)
        except psutil.NoSuchProcess:
            return None

    shell = psutil.Process(proc.pid)
    child = wait_until(sleep_child, what="the shell started sleep")
    sigkills: list[tuple[int, bool]] = []
    guarded_kill = os.kill

    def kill_recording_sigkills(pid, sig, *args, **kwargs):
        if sig == signal.SIGKILL:
            sigkills.append((pid, os.getpid() in {p.pid for p in psutil.Process(pid).parents()}))
        guarded_kill(pid, sig, *args, **kwargs)
        if sig == signal.SIGKILL and pid == shell.pid:
            wait_until(lambda: dead(shell), what="the SIGKILLed shell exited")  # the child is reparented now

    monkeypatch.setattr(os, "kill", kill_recording_sigkills)
    try:
        reply = await runner._handle_stop_command(event)
        assert "background process" in str(reply), reply
        assert _status(key) == ["exited"]
        # Landing: the shell was SIGKILLed while ours, then the child after it had left this test's tree.
        assert sigkills == [(shell.pid, True), (child.pid, False)]
        wait_until(lambda: dead(child), what="the orphaned sleep killed")
    finally:
        process_registry.kill_process(proc.id)
