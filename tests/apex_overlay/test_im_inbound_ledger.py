"""hc-1370 入站账本 (``apex_overlay/im_inbound_ledger.py``).

The fault each adapter test injects is the one the ledger exists for: the platform already counts the
message as delivered, the gateway has it only in memory (a text batch, the busy slot, Feishu's loop-down
queue), and the process dies before the turn writes its active-turn marker. "The process dies" is: every
adapter object and every in-process table of the seam is thrown away; only the files under HERMES_HOME
stay. A fresh adapter then connects and must get the message back.
"""

from __future__ import annotations

import asyncio
import json
import os
import stat
import threading
import time
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from apex_overlay import im_inbound_ledger as ledger_mod
from gateway.config import Platform, PlatformConfig
from gateway.platforms.base import BasePlatformAdapter
from gateway.platforms.event import MessageEvent
from gateway.session import SessionSource
from plugins.platforms.feishu.adapter import FeishuAdapter
from plugins.platforms.qqbot.adapter import QQAdapter
from plugins.platforms.weixin.adapter import WeixinAdapter

ACCOUNT = "acct-1"
USER = "wxid_user1"


@pytest.fixture(autouse=True)
def _ledger_home(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path / "home"))
    monkeypatch.setenv(ledger_mod.SWITCH_ENV, "1")
    for cls, platform in ((WeixinAdapter, "weixin"), (QQAdapter, "qqbot"), (FeishuAdapter, "feishu")):
        assert ledger_mod.instrument_adapter_class(cls, platform)
    import gateway.platforms.event as event_mod
    import gateway.shutdown_flush as flush_mod
    assert ledger_mod._install_event(event_mod)
    assert ledger_mod._install_flush(flush_mod)
    _process_dies()
    yield tmp_path / "home"
    _process_dies()


def _process_dies() -> None:
    """Everything the old process held in memory is gone; the files under HERMES_HOME stay."""
    ledger_mod._LIVE.clear()
    ledger_mod._BY_KEY.clear()
    with ledger_mod._LEDGERS_LOCK:
        for ledger in ledger_mod._LEDGERS.values():
            ledger._db.close()
        ledger_mod._LEDGERS.clear()


def _rows(home) -> list[tuple]:
    import sqlite3
    db = sqlite3.connect(str(home / ledger_mod.LEDGER_FILE))
    try:
        return db.execute("SELECT message_id, state, reason, attempts FROM inbound ORDER BY seq").fetchall()
    finally:
        db.close()


# ---- Weixin ----------------------------------------------------------------------------------------------

def _weixin(batch_delay: float = 60.0) -> WeixinAdapter:
    adapter = WeixinAdapter(PlatformConfig(enabled=True, token="test-token", extra={"account_id": ACCOUNT}))
    adapter._poll_session = adapter._send_session = object()
    adapter._fetch_typing_ticket = AsyncMock(return_value=None)
    adapter._text_batch_delay_seconds = adapter._text_batch_split_delay_seconds = batch_delay
    return adapter


def _wx_text(message_id: str, text: str, sender: str = USER) -> dict:
    return {"from_user_id": sender, "message_id": message_id, "item_list": [{"type": 1, "text_item": {"text": text}}]}


def _batched_texts(adapter) -> list[str]:
    return [event.text for event in adapter._pending_text_batches.values()]


def _run(coro_factory):
    """Run on a fresh loop; pending batch-flush tasks die with it, as they would with the process."""
    async def main():
        return await coro_factory()
    return asyncio.run(main())


def test_weixin_message_received_before_a_kill_is_processed_after_restart(_ledger_home):
    before = _weixin()

    async def receive():
        await before._process_message_safe(_wx_text("m1", "帮我把这段剪短"))  # poll loop's entry, cursor saved after
        return _batched_texts(before)
    assert _run(receive) == ["帮我把这段剪短"]  # buffered, turn not started

    _process_dies()
    after = _weixin()

    async def restart():
        replayed = await ledger_mod.replay(after, ledger_mod.SPECS["weixin"])
        return replayed, _batched_texts(after)
    assert _run(restart) == (1, ["帮我把这段剪短"])
    assert _rows(_ledger_home) == [("m1", "pending", None, 1)]


def test_a_started_turn_is_never_redone(_ledger_home):
    import gateway.run as run_mod
    assert ledger_mod._install_runner(run_mod)
    adapter = _weixin()

    async def receive_and_start_turn():
        await adapter._process_message_safe(_wx_text("m1", "生成三张封面"))
        event = next(iter(adapter._pending_text_batches.values()))
        runner = SimpleNamespace(async_session_store=SimpleNamespace(mark_turn_active=AsyncMock(return_value="tok")))
        assert await run_mod.GatewayRunner._mark_durable_active_turn(runner, event, "agent:main:weixin:dm:x")
    _run(receive_and_start_turn)
    assert _rows(_ledger_home) == [("m1", "done", "turn_started", 0)]

    _process_dies()
    assert _run(lambda: ledger_mod.replay(_weixin(), ledger_mod.SPECS["weixin"])) == 0


def test_a_message_the_adapter_drops_is_closed(_ledger_home):
    adapter = _weixin()
    _run(lambda: adapter._process_message_safe(_wx_text("m1", "回声", sender=ACCOUNT)))  # the bot's own message
    assert _rows(_ledger_home) == [("m1", "done", "dropped", 0)]


@pytest.mark.parametrize("redelivery_first", [False, True], ids=["replay-first", "redelivery-first"])
def test_a_platform_redelivery_after_restart_runs_once(_ledger_home, redelivery_first):
    before = _weixin()
    _run(lambda: before._process_message_safe(_wx_text("m1", "你好")))
    _process_dies()
    after = _weixin()

    async def restart():
        steps = [lambda: ledger_mod.replay(after, ledger_mod.SPECS["weixin"]),
                 # iLink re-sends: the cursor was never saved
                 lambda: after._process_message_safe(_wx_text("m1", "你好"))]
        for step in (reversed(steps) if redelivery_first else steps):
            await step()
        return _batched_texts(after)
    assert _run(restart) == ["你好"]


def test_a_finished_message_the_platform_sends_again_after_a_restart_is_dropped(_ledger_home):
    """iLink re-delivers what the saved cursor had not covered (#56026); the adapter's own id dedup is
    in memory and empty after a restart."""
    import gateway.run as run_mod
    assert ledger_mod._install_runner(run_mod)
    before = _weixin()

    async def receive_and_start_turn():
        await before._process_message_safe(_wx_text("m1", "生成一段口播"))
        runner = SimpleNamespace(async_session_store=SimpleNamespace(mark_turn_active=AsyncMock(return_value="tok")))
        await run_mod.GatewayRunner._mark_durable_active_turn(runner, _event_for(before, "m1"), "k")
    _run(receive_and_start_turn)
    _process_dies()
    after = _weixin()
    _run(lambda: after._process_message_safe(_wx_text("m1", "生成一段口播")))
    assert _batched_texts(after) == []


def test_each_row_is_replayed_at_most_once(_ledger_home):
    before = _weixin()
    _run(lambda: before._process_message_safe(_wx_text("m1", "会让网关崩溃的消息")))
    _process_dies()
    _run(lambda: ledger_mod.replay(_weixin(), ledger_mod.SPECS["weixin"]))
    _process_dies()  # the replay itself dies before a turn starts
    assert _run(lambda: ledger_mod.replay(_weixin(), ledger_mod.SPECS["weixin"])) == 0


def test_merged_messages_close_together_when_their_turn_starts(_ledger_home):
    import gateway.run as run_mod
    assert ledger_mod._install_runner(run_mod)
    adapter = _weixin()

    async def receive_two_and_start():
        await adapter._process_message_safe(_wx_text("m1", "第一句"))
        await adapter._process_message_safe(_wx_text("m2", "第二句"))
        (event,) = adapter._pending_text_batches.values()  # one batch: m2 merged into m1's event
        runner = SimpleNamespace(async_session_store=SimpleNamespace(mark_turn_active=AsyncMock(return_value="tok")))
        await run_mod.GatewayRunner._mark_durable_active_turn(runner, event, "k")
    _run(receive_two_and_start)
    assert _rows(_ledger_home) == [("m1", "done", "turn_started", 0), ("m2", "done", "turn_started", 0)]


def test_a_superseded_message_closes_when_a_newer_turn_of_that_sender_starts(_ledger_home):
    import gateway.run as run_mod
    assert ledger_mod._install_runner(run_mod)
    adapter = _weixin()

    async def scenario():
        await adapter._process_message_safe(_wx_text("m1", "旧的"))
        old = next(iter(adapter._pending_text_batches.values()))
        adapter._pending_text_batches.clear()  # replaced in the busy slot: upstream keeps only the newest
        await adapter._process_message_safe(_wx_text("m2", "新的"))
        new = next(iter(adapter._pending_text_batches.values()))
        assert old is not new
        runner = SimpleNamespace(async_session_store=SimpleNamespace(mark_turn_active=AsyncMock(return_value="tok")))
        await run_mod.GatewayRunner._mark_durable_active_turn(runner, new, "k")
    _run(scenario)
    assert [row[:3] for row in _rows(_ledger_home)] == [("m1", "done", "turn_started"), ("m2", "done", "turn_started")]


def test_a_message_without_a_platform_id_is_not_recorded(_ledger_home):
    adapter = _weixin()
    _run(lambda: adapter._process_message_safe({"from_user_id": USER, "item_list": [{"type": 1, "text_item": {"text": "x"}}]}))
    assert _batched_texts(adapter) == ["x"]
    assert not (_ledger_home / ledger_mod.LEDGER_FILE).exists() or _rows(_ledger_home) == []


def test_the_ledger_file_is_private(_ledger_home):
    _run(lambda: _weixin()._process_message_safe(_wx_text("m1", "x")))
    mode = stat.S_IMODE(os.stat(_ledger_home / ledger_mod.LEDGER_FILE).st_mode)
    assert mode == 0o600


def test_switch_off_passes_straight_through(_ledger_home, monkeypatch):
    monkeypatch.delenv(ledger_mod.SWITCH_ENV)
    adapter = _weixin()
    _run(lambda: adapter._process_message_safe(_wx_text("m1", "照常")))
    assert _batched_texts(adapter) == ["照常"]
    assert not (_ledger_home / ledger_mod.LEDGER_FILE).exists()


# ---- runner hooks ----------------------------------------------------------------------------------------

def _event_for(adapter, message_id: str) -> MessageEvent:
    return next(event for event in adapter._pending_text_batches.values() if event.message_id == message_id)


def test_a_message_answered_without_a_turn_is_closed_and_a_queued_one_is_not(_ledger_home):
    """A slash command, a refusal or a steer into the running turn returns from ``_handle_message`` without
    a turn of its own; a message parked in the busy slot returns too, but is still owed a turn."""
    adapter = _weixin()
    _run(lambda: adapter._process_message_safe(_wx_text("m1", "查一下进度")))
    _run(lambda: adapter._process_message_safe(_wx_text("m2", "排队中的消息", sender="wxid_user2")))
    status, queued = _event_for(adapter, "m1"), _event_for(adapter, "m2")
    runner = SimpleNamespace(_pending_messages={}, _startup_restore_queue=[], adapters={"weixin": SimpleNamespace(
        _pending_messages={"k2": queued})})

    async def handled(_self, event):
        return "ok"
    wrapped = ledger_mod._wrap_runner_handle_message(handled)
    _run(lambda: wrapped(runner, status))
    _run(lambda: wrapped(runner, queued))
    assert [row[:3] for row in _rows(_ledger_home)] == [("m1", "done", "handled"), ("m2", "pending", None)]


def test_a_turn_cancelled_by_shutdown_before_it_started_stays_pending(_ledger_home):
    adapter = _weixin()
    _run(lambda: adapter._process_message_safe(_wx_text("m1", "还没轮到")))
    event = _event_for(adapter, "m1")

    async def cancelled(_self, _event):
        raise asyncio.CancelledError
    wrapped = ledger_mod._wrap_runner_handle_message(cancelled)
    runner = SimpleNamespace(_pending_messages={}, _startup_restore_queue=[], adapters={})
    with pytest.raises(asyncio.CancelledError):
        _run(lambda: wrapped(runner, event))
    assert [row[:2] for row in _rows(_ledger_home)] == [("m1", "pending")]


def test_the_shutdown_spool_takes_over_what_it_wrote(_ledger_home):
    import gateway.shutdown_flush as flush_mod
    adapter = _weixin()
    _run(lambda: adapter._process_message_safe(_wx_text("m1", "关机时还在排队")))
    event = _event_for(adapter, "m1")
    assert flush_mod.flush_pending_to_file({"agent:main:weixin:dm:x": event}, reason="shutdown") == 1
    assert [row[:3] for row in _rows(_ledger_home)] == [("m1", "done", "spooled")]
    assert list((_ledger_home / "pending_messages").glob("pending-*.json"))


# ---- QQ --------------------------------------------------------------------------------------------------

def test_qq_message_received_before_a_kill_is_processed_after_restart(_ledger_home, monkeypatch):
    reached: list[str] = []

    async def pipeline(self, event):  # the base adapter would start the turn here; the process dies first
        reached.append(event.text)
    monkeypatch.setattr(BasePlatformAdapter, "handle_message", pipeline)

    def qq() -> QQAdapter:
        adapter = QQAdapter(PlatformConfig(enabled=True, extra={"app_id": "qq-app", "client_secret": "s"}))
        adapter._is_dm_intake_allowed = lambda _user: True
        return adapter
    payload = {"id": "qq-m1", "content": "下午三点提醒我", "author": {"user_openid": "u-1"},
               "timestamp": "2026-12-10T10:00:00+08:00"}
    _run(lambda: qq()._on_message("C2C_MESSAGE_CREATE", payload))
    assert reached == ["下午三点提醒我"]

    _process_dies()
    assert _run(lambda: ledger_mod.replay(qq(), ledger_mod.SPECS["qqbot"])) == 1
    assert reached == ["下午三点提醒我", "下午三点提醒我"]


# ---- Feishu ----------------------------------------------------------------------------------------------

def _feishu() -> FeishuAdapter:
    adapter = FeishuAdapter(PlatformConfig())
    adapter._app_id = "cli_app"
    adapter._admit = lambda _sender, _message: None
    adapter.get_chat_info = AsyncMock(return_value={"chat_id": "oc_chat", "name": "DM", "type": "dm"})
    adapter._resolve_sender_profile = AsyncMock(return_value={"user_id": "ou_user", "user_name": "张三", "user_id_alt": None})
    adapter._text_batch_delay_seconds = adapter._text_batch_split_delay_seconds = 60.0
    return adapter


def _feishu_payload(message_id: str, text: str) -> dict:
    """The receive event as Feishu's webhook delivers it (the WebSocket SDK object has the same shape)."""
    return {"schema": "2.0", "header": {"event_type": "im.message.receive_v1"}, "event": {
        "sender": {"sender_id": {"open_id": "ou_user", "user_id": None, "union_id": None}, "sender_type": "user"},
        "message": {"message_id": message_id, "chat_id": "oc_chat", "chat_type": "p2p", "message_type": "text",
                    "content": json.dumps({"text": text}), "thread_id": None, "parent_id": None,
                    "upper_message_id": None, "mentions": None}}}


def test_feishu_message_acked_before_a_kill_is_processed_after_restart(_ledger_home):
    before = _feishu()

    async def receive():
        before._loop = asyncio.get_running_loop()
        before._on_message_event(FeishuAdapter._namespace_from_mapping(_feishu_payload("om_1", "做个表格")))
        for _ in range(200):  # the SDK callback returned (ACK); processing runs on the adapter loop
            await asyncio.sleep(0.01)
            if before._pending_text_batches:
                break
        return _batched_texts(before)
    assert _run(receive) == ["做个表格"]
    # Feishu persisted the id as seen before processing: its own 24 h dedup would refuse a replay.
    assert "om_1" in json.loads((_ledger_home / "feishu_seen_message_ids.json").read_text()).get("message_ids", {})

    _process_dies()
    after = _feishu()

    async def restart():
        after._loop = asyncio.get_running_loop()
        return await ledger_mod.replay(after, ledger_mod.SPECS["feishu"]), _batched_texts(after)
    assert _run(restart) == (1, ["做个表格"])


def test_feishu_queue_dropped_while_the_loop_was_down_is_replayed_on_the_next_connect(_ledger_home):
    down = _feishu()
    down._loop = None
    down._running = False  # the drainer gives up at once instead of after 120 s
    down._on_message_event(FeishuAdapter._namespace_from_mapping(_feishu_payload("om_q", "断线时发的")))
    for thread in threading.enumerate():
        if thread.name == "feishu-pending-inbound-drainer":
            thread.join(timeout=5)
    assert not down._pending_inbound_events

    recreated = _feishu()  # same process: the gateway recreates the adapter

    async def reconnect():
        recreated._loop = asyncio.get_running_loop()
        return await ledger_mod.replay(recreated, ledger_mod.SPECS["feishu"]), _batched_texts(recreated)
    assert _run(reconnect) == (1, ["断线时发的"])


def test_a_feishu_message_still_in_flight_is_not_replayed_by_a_reconnect(_ledger_home):
    adapter = _feishu()

    async def scenario():
        adapter._loop = asyncio.get_running_loop()
        adapter._on_message_event(FeishuAdapter._namespace_from_mapping(_feishu_payload("om_2", "处理中")))
        for _ in range(200):
            await asyncio.sleep(0.01)
            if adapter._pending_text_batches:
                break
        other = _feishu()
        other._loop = adapter._loop
        return await ledger_mod.replay(other, ledger_mod.SPECS["feishu"])
    assert _run(scenario) == 0


# ---- what the seam binds to ------------------------------------------------------------------------------

def test_every_upstream_symbol_the_seam_binds_still_exists():
    import importlib
    registry = importlib.import_module(ledger_mod._TARGET_REGISTRY_MODULE)
    assert callable(getattr(getattr(registry, ledger_mod._TARGET_REGISTRY_CLS), ledger_mod._TARGET_FACTORY_METHOD))
    run_mod = importlib.import_module(ledger_mod._TARGET_RUN_MODULE)
    for name in ledger_mod._TARGET_RUNNER_METHODS:
        assert callable(getattr(getattr(run_mod, ledger_mod._TARGET_RUNNER_CLS), name))
    assert callable(getattr(MessageEvent, ledger_mod._TARGET_EVENT_METHOD))
    flush_mod = importlib.import_module(ledger_mod._TARGET_FLUSH_MODULE)
    for name in ledger_mod._TARGET_FLUSH_FUNCTIONS:
        assert callable(getattr(flush_mod, name))
    # Feishu internals the replay and the loop-down drop detection read.
    adapter = FeishuAdapter(PlatformConfig())
    for name in ("_dedup_lock", "_seen_message_ids", "_pending_inbound_events", "_pending_drain_scheduled",
                 "_pending_text_batches", "_pending_media_batches"):
        assert hasattr(adapter, name), name
    assert callable(adapter._loop_accepts_callbacks)
    # The runner's queues the hand-off check reads.
    import inspect
    shutdown_src = inspect.getsource(importlib.import_module("gateway.run_shutdown"))
    assert "conversation.queued_events" in shutdown_src and "_startup_restore_queue" in inspect.getsource(
        importlib.import_module("gateway.run_startup"))


def test_the_turn_marker_hook_runs_where_upstream_marks_a_turn_durable():
    import inspect
    import gateway.run_turn_prepare as prepare
    assert "await self._mark_durable_active_turn(event," in inspect.getsource(prepare)


def test_apply_arms_every_hook_and_the_plugin_calls_it():
    from tests.apex_overlay.conftest import run_plugin_register_with_stubbed_seams
    assert "im_inbound_ledger" in run_plugin_register_with_stubbed_seams("_apex_overlay_hc1370_register")
    assert ledger_mod.apply()


def test_rewritten_copies_keep_their_rows(_ledger_home):
    adapter = _weixin()
    _run(lambda: adapter._process_message_safe(_wx_text("m1", "原文")))
    original = _event_for(adapter, "m1")
    import dataclasses
    copy = dataclasses.replace(original, text="插件改写后的文本", message_id=None)
    copy._rewritten_from = original
    assert ledger_mod.keys_of(copy) == ledger_mod.keys_of(original) != set()


def test_threads_do_not_share_one_ledger_connection_unsafely(_ledger_home):
    ledger = ledger_mod.ledger_at(_ledger_home)
    errors: list[BaseException] = []

    def record(n):
        try:
            for i in range(50):
                ledger.record("feishu", "app", f"om_{n}_{i}", "{}")
        except BaseException as exc:  # pragma: no cover - the assertion below reports it
            errors.append(exc)
    threads = [threading.Thread(target=record, args=(n,)) for n in range(4)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert not errors and len(_rows(_ledger_home)) == 200


def test_old_pending_rows_expire_instead_of_replaying(_ledger_home):
    ledger = ledger_mod.ledger_at(_ledger_home)
    ledger.record("weixin", ACCOUNT, "old", json.dumps(_wx_text("old", "两小时前")), now=time.time() - 7200)
    assert ledger.replayable("weixin", ACCOUNT, exclude=set()) == []
    assert _rows(_ledger_home) == [("old", "done", "expired", 0)]


def test_a_source_less_event_has_no_rows():
    assert ledger_mod.keys_of(MessageEvent(text="x", source=SessionSource(platform=Platform.LOCAL, chat_id="c"))) == set()
