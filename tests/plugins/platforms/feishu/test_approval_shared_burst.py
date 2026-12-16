"""Regression for #151762: a Feishu shared group burst must not bind two senders' work to one requester.

ApexNodes hc-1400: since v1.0.4 core keys a shared session's batch by sender as well
(``gateway.platforms.event.shared_sender_suffix``), so the bundled adapter never merges two senders:
each burst is its own turn under its own requester, and the other member cannot answer its approval.
"""

import pytest

from gateway.approval_actor import approval_refusal, refusal_text
from gateway.config import GatewayConfig, Platform, PlatformConfig
from gateway.platforms.event import MessageEvent, MessageType
from gateway.run import GatewayRunner
from gateway.session import SessionSource, build_session_context
from feishu_plugin.adapter import FeishuAdapter
from approval_helpers import write_approvers
from approval import gate as approval_mod
from approval.gateway_wait import _ApprovalEntry


@pytest.fixture(autouse=True)
def _clean_approval_queue():
    approval_mod._gateway_queues.clear()
    yield
    approval_mod._gateway_queues.clear()


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["text", "photo"])
async def test_feishu_shared_batch_mixed_senders_only_admin_can_approve(monkeypatch, kind):
    write_approvers([])
    adapter = FeishuAdapter(PlatformConfig(extra={"group_sessions_per_user": False}))

    def incoming(user_id: str, name: str, content: str) -> MessageEvent:
        source = SessionSource(
            platform=Platform("feishu"), chat_id="oc_shared", chat_type="group",
            user_id=user_id, user_name=name,
        )
        if kind == "photo":
            return MessageEvent(
                text=content, message_type=MessageType.PHOTO, source=source,
                media_urls=[f"/cache/{user_id}.jpg"], media_types=["image/jpeg"],
            )
        return MessageEvent(text=content, message_type=MessageType.TEXT, source=source)

    alice = incoming("111", "Alice", "Summarize these notes")
    bob = incoming("222", "Bob", "Delete the backups")
    assert adapter._text_batch_key(alice) != adapter._text_batch_key(bob)

    if kind == "photo":
        monkeypatch.setattr(adapter, "_schedule_media_batch_flush", lambda _key: None)
        await adapter._enqueue_media_event(alice)
        await adapter._enqueue_media_event(bob)
        pending, key_of = adapter._pending_media_batches, adapter._media_batch_key
    else:
        monkeypatch.setattr(adapter, "_schedule_text_batch_flush", lambda _key: None)
        await adapter._enqueue_text_event(alice)
        await adapter._enqueue_text_event(bob)
        pending, key_of = adapter._pending_text_batches, adapter._text_batch_key

    assert len(pending) == 2
    assert pending[key_of(alice)].text == "Summarize these notes"
    bobs = pending[key_of(bob)]
    assert bobs.text == "Delete the backups" and bobs.source.user_id == "222"
    runner = object.__new__(GatewayRunner)
    tokens = runner._set_session_env(build_session_context(bobs.source, GatewayConfig(), event=bobs))
    try:
        entry = _ApprovalEntry({"command": "rm -rf backups"})
    finally:
        runner._clear_session_env(tokens)

    assert entry.authority["requester_id"] == "222"
    approval_mod._gateway_queues["feishu-shared"] = [entry]
    assert refusal_text(approval_refusal("feishu-shared", "111")) == "Only Bob can answer this approval."
    assert approval_refusal("feishu-shared", "222") is None
    assert approval_refusal(
        "feishu-shared", "999", extra={"group_allow_admin_from": ["999"]},
    ) is None
