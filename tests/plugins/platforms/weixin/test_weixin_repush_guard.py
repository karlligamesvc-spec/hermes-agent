"""ApexNodes hc-1370: an identical text is an iLink re-push only while the first copy is unanswered.

Upstream dropped every identical text from one sender for 300 s (``content:`` dedup, #16182), so a user who
answered 「1」 or 「好的」 twice in five minutes got no reply the second time. iLink's real re-push comes about
3 s after the first copy under a new ``message_id``, before any reply can exist.
"""

from __future__ import annotations

import asyncio
from unittest.mock import AsyncMock, patch

import pytest

from gateway.config import PlatformConfig
from weixin_plugin import adapter as weixin
from weixin_plugin.adapter import WeixinAdapter

USER = "wxid_user1"


def _adapter(**extra) -> tuple[WeixinAdapter, list, list]:
    adapter = WeixinAdapter(PlatformConfig(enabled=True, token="test-token", extra={"account_id": "test-account", **extra}))
    adapter._poll_session = adapter._send_session = object()
    adapter._base_url = "https://weixin.example.com"
    adapter._fetch_typing_ticket = AsyncMock(return_value=None)
    now = [1000.0]
    if hasattr(adapter, "_repush_guard"):  # absent before hc-1370: the behaviour tests then show upstream's drop
        adapter._repush_guard._clock = lambda: now[0]
    dispatched: list = []
    adapter._enqueue_text_event = dispatched.append
    return adapter, dispatched, now


def _text(message_id: str, text: str, sender: str = USER) -> dict:
    return {"from_user_id": sender, "message_id": message_id, "item_list": [{"type": 1, "text_item": {"text": text}}]}


def _receive(adapter: WeixinAdapter, *messages: dict) -> None:
    async def drive():
        for message in messages:
            await adapter._process_message(message)
    asyncio.run(drive())


def test_a_re_push_of_an_unanswered_message_is_dropped():
    adapter, dispatched, now = _adapter()
    _receive(adapter, _text("m1", "帮我写个标题"))
    now[0] += 3
    _receive(adapter, _text("m2", "帮我写个标题"))
    assert [event.text for event in dispatched] == ["帮我写个标题"]


@patch("weixin_plugin.adapter._send_message", new_callable=AsyncMock, return_value={"ret": 0})
def test_the_same_answer_after_a_reply_is_a_new_message(send_message):
    adapter, dispatched, now = _adapter()
    _receive(adapter, _text("m1", "1"))
    now[0] += 4
    assert asyncio.run(adapter.send(USER, "好的。下一步选 1 还是 2？")).success
    now[0] += 4
    _receive(adapter, _text("m2", "1"))
    assert [event.text for event in dispatched] == ["1", "1"]


@patch("weixin_plugin.adapter._send_message", new_callable=AsyncMock,
       return_value={"ret": -1, "errcode": -1, "errmsg": "boom"})
def test_a_failed_reply_does_not_count_as_answered(send_message):
    adapter, dispatched, now = _adapter()
    _receive(adapter, _text("m1", "好的"))
    now[0] += 1
    assert not asyncio.run(adapter.send(USER, "收到")).success
    now[0] += 1
    _receive(adapter, _text("m2", "好的"))
    assert [event.text for event in dispatched] == ["好的"]


@patch("weixin_plugin.adapter._send_items", new_callable=AsyncMock, return_value={"ret": 0})
def test_a_delivered_file_counts_as_answered(send_items, tmp_path):
    adapter, dispatched, now = _adapter()
    _receive(adapter, _text("m1", "再来一张"))
    path = tmp_path / "a.png"
    path.write_bytes(b"\x89PNG\r\n\x1a\n" + b"0" * 32)
    with patch("weixin_plugin.adapter._get_upload_url", new_callable=AsyncMock, return_value={"upload_full_url": "https://cdn.example/u"}), \
            patch("weixin_plugin.adapter._upload_ciphertext", new_callable=AsyncMock, return_value="eqp"):
        asyncio.run(adapter._send_file(USER, str(path), ""))
    now[0] += 5
    _receive(adapter, _text("m2", "再来一张"))
    assert [event.text for event in dispatched] == ["再来一张", "再来一张"]


def test_the_same_text_after_the_window_is_a_new_message():
    adapter, dispatched, now = _adapter()
    _receive(adapter, _text("m1", "好的"))
    now[0] += weixin.REPUSH_WINDOW_SECONDS
    _receive(adapter, _text("m2", "好的"))
    assert [event.text for event in dispatched] == ["好的", "好的"]


def test_the_window_is_much_shorter_than_upstreams_five_minutes():
    assert 3 * 3 <= weixin.REPUSH_WINDOW_SECONDS <= 60 < weixin.MESSAGE_DEDUP_TTL_SECONDS


def test_other_senders_and_texts_are_not_conflated():
    adapter, dispatched, _now = _adapter()
    _receive(adapter, _text("m1", "好的"), _text("m2", "好的", sender="wxid_user2"), _text("m3", "好的呀"))
    assert [(event.source.user_id, event.text) for event in dispatched] == [
        (USER, "好的"), ("wxid_user2", "好的"), (USER, "好的呀")]


@pytest.mark.parametrize("window", ["0", 0])
def test_a_zero_window_turns_the_guard_off(window):
    adapter, dispatched, _now = _adapter(repush_window_seconds=window)
    _receive(adapter, _text("m1", "好的"), _text("m2", "好的"))
    assert len(dispatched) == 2


def test_the_window_reads_the_scoped_env(monkeypatch):
    monkeypatch.setenv("WEIXIN_REPUSH_WINDOW_SECONDS", "12")
    adapter, _dispatched, _now = _adapter()
    assert adapter._repush_guard._window == 12.0


def test_the_same_message_id_is_still_dropped_after_a_reply():
    adapter, dispatched, _now = _adapter()
    _receive(adapter, _text("m1", "好的"))
    adapter._repush_guard.answered(USER)
    _receive(adapter, _text("m1", "好的"))
    assert len(dispatched) == 1
