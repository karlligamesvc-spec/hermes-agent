"""ApexNodes hc-1371: one idempotency key per logical IM message; a send that timed out is not posted twice.

Each platform test injects the failure that produced duplicates: the first request reaches the platform
and is posted, but the answer never comes back (a timeout). The fakes implement only what the platforms
document: Feishu posts at most one message per ``uuid`` within an hour; QQ refuses a repeated
(``msg_id``, ``msg_seq``) as deduplicated; WeChat's iLink is given no dedup at all (undocumented).
"""

from __future__ import annotations

import asyncio
import dataclasses
from types import MethodType, SimpleNamespace
from unittest.mock import AsyncMock

import pytest

import cron.scheduler_delivery as cron_delivery
from gateway import delivery_ledger
import gateway.platforms.base as base_mod
import gateway.run as run_mod
import plugins.platforms.weixin.adapter as weixin_mod
from apex_overlay import im_send_idempotency as idem
from gateway.config import PlatformConfig
from gateway.platforms.base import SendResult
from persistence.authority.coordination import ClaimedObligation
from plugins.platforms.feishu.adapter import FeishuAdapter
from plugins.platforms.qqbot.adapter import QQAdapter
from plugins.platforms.weixin.adapter import WeixinAdapter


@pytest.fixture(autouse=True)
def _seam(monkeypatch, tmp_path):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    assert idem._install_base(base_mod) and idem._install_runner(run_mod)
    assert idem._install_ledger(delivery_ledger) and idem._install_cron(cron_delivery)

    async def no_wait(_seconds, *args, **kwargs):
        return None
    monkeypatch.setattr(asyncio, "sleep", no_wait)


def _run(coro):
    return asyncio.run(coro)


# --- Feishu: a fake that posts at most one message per uuid ---------------------------------------

class _FeishuServer:
    def __init__(self, time_out_first: int = 0):
        self.posted: dict[str, str] = {}  # uuid -> text
        self.calls = 0
        self._time_out_first = time_out_first

    async def run_blocking(self, _fn, request):
        self.calls += 1
        uid = request["uuid_value"]
        if uid not in self.posted:
            self.posted[uid] = request["content"]
        if self.calls <= self._time_out_first:
            raise TimeoutError("HTTPSConnectionPool(host='open.feishu.cn'): Read timed out.")
        return SimpleNamespace(success=lambda: True, code=0, msg="", data=SimpleNamespace(message_id="om_1"))


def _feishu(server: _FeishuServer) -> FeishuAdapter:
    adapter = FeishuAdapter(PlatformConfig())
    adapter._client = SimpleNamespace(im=SimpleNamespace(v1=SimpleNamespace(message=SimpleNamespace(
        create="create", reply="reply"))))
    adapter._build_create_message_body = lambda **kw: kw
    adapter._build_create_message_request = lambda _receive_id_type, body: body
    adapter._run_blocking = server.run_blocking
    return adapter


def test_feishu_a_send_that_timed_out_after_posting_is_posted_once():
    server = _FeishuServer(time_out_first=1)
    result = _run(_feishu(server)._send_with_retry(chat_id="oc_chat", content="周报已经整理好了"))
    assert result.success
    assert server.calls == 2 and len(server.posted) == 1  # upstream: a fresh uuid per attempt, two posts


def test_feishu_a_ledgered_reply_and_its_marked_redelivery_share_one_uuid():
    """The ledger redelivers a final whose send timed out under a marker; the marker must not give it a
    new uuid, or Feishu posts it a second time."""
    server = _FeishuServer(time_out_first=3)  # every SDK attempt of the original times out after posting
    adapter = _feishu(server)

    async def original():
        async def send(delivery_adapter, _obligation_id):
            return await delivery_adapter._send_with_retry(chat_id="oc_chat", content="周报已经整理好了")

        async def bracket(_adapter, _event, _key, _text, send_fn, **_kw):
            return await send_fn(adapter, "obl-1"), adapter
        return await idem._wrap_ledger_bracket(bracket)(adapter, None, "s", "周报已经整理好了", send)
    result, _ = _run(original())
    assert not result.success and len(server.posted) == 1

    async def lookup(_self, _row):
        return adapter
    runner = SimpleNamespace(_arm_flood_timers_for_waiting_rows=AsyncMock())
    runner._obligation_adapter = MethodType(idem._wrap_obligation_adapter(lookup), runner)
    row = {"obligation_id": "obl-1", "platform": "feishu", "chat_id": "oc_chat", "thread_id": None,
           "content": "周报已经整理好了", "needs_marker": True, "marker": idem.MARKER_TIMEOUT, "attempts": 1}
    delivered = _run(run_mod.GatewayRunner._redeliver_claimed_obligations(runner, [row]))
    assert delivered == 1
    assert len(server.posted) == 1  # without the obligation's key the redelivery is a second message


def test_feishu_chunks_of_one_reply_get_their_own_uuids_and_keys_differ_by_message():
    with idem.logical_send("obl-1"):
        whole = idem.logical_part_key("whole")
        parts = {idem.logical_part_key(idem.part_name(["一", "二"], i)) for i in range(2)}
    with idem.logical_send("obl-2"):
        other = idem.logical_part_key("whole")
    assert len(parts) == 2 and whole not in parts and other != whole
    assert idem.logical_part_key("whole") is None  # no logical send active


# --- QQ: a fake that refuses a repeated (msg_id, msg_seq) -----------------------------------------

class _QQServer:
    def __init__(self, time_out_first: int = 0):
        self.posted: list[tuple] = []
        self.calls = 0
        self._time_out_first = time_out_first

    async def api_request(self, _method, path, body=None, timeout=None):
        self.calls += 1
        key = (body.get("msg_id"), body.get("msg_seq"))
        if body.get("msg_id") and key in {k for k, _ in self.posted}:
            raise RuntimeError(f"QQ Bot API error [400] {path}: 消息被去重，请检查请求msgseq")
        self.posted.append((key, body.get("content") or body.get("markdown", {}).get("content")))
        if self.calls <= self._time_out_first:
            raise RuntimeError(f"QQ Bot API timeout [{path}]: ReadTimeout")
        return {"id": f"qq-{self.calls}"}


def _qq(server: _QQServer) -> QQAdapter:
    adapter = QQAdapter(PlatformConfig(enabled=True, extra={"app_id": "qq-app", "client_secret": "s"}))
    adapter._ensure_connected = AsyncMock(return_value=True)
    adapter._api_request = server.api_request
    adapter._markdown_support = False
    return adapter


def test_qq_a_reply_that_timed_out_after_posting_is_posted_once():
    server = _QQServer(time_out_first=1)
    result = _run(_qq(server)._send_with_retry(chat_id="u-1", content="好的，下午三点提醒你", reply_to="qq-m1"))
    assert result.success
    assert len(server.posted) == 1  # upstream: a new random msg_seq per attempt, two posts


def test_qq_a_message_without_msg_id_that_timed_out_is_not_posted_again():
    """With no msg_id QQ cannot dedup; the timed-out post may have landed, so nothing retries it."""
    server = _QQServer(time_out_first=1)
    result = _run(_qq(server)._send_with_retry(chat_id="u-1", content="定时提醒：开会"))
    assert not result.success and "timed out" in result.error
    assert server.calls == 1


def test_qq_base_retries_of_one_reply_reuse_its_msg_seq():
    seqs = []

    async def sender(_chat_id, _content, _reply_to):
        from plugins.platforms.qqbot import adapter as qq_mod
        seqs.append(qq_mod._PINNED_MSG_SEQ.get())
        return SendResult(success=False, error="ConnectionResetError", retryable=True)
    adapter = _qq(_QQServer())
    adapter._text_sender = lambda _chat_type, **_kw: sender
    _run(adapter._send_with_retry(chat_id="u-1", content="好的", reply_to="qq-m1"))
    # One adapter attempt per base round, all with one msg_seq; the delivery-failed notice after them is
    # another text, so it gets its own.
    assert len(seqs) == 4 and len(set(seqs[:3])) == 1 and seqs[3] != seqs[0]


# --- WeChat: iLink given no dedup; a timeout must read as a timeout --------------------------------

def _weixin_posting(monkeypatch, time_out_first: int):
    posted = []

    async def api_post(_session, *, base_url, endpoint, payload, token, timeout_ms):
        if endpoint != weixin_mod.EP_SEND_MESSAGE:
            return {"ret": 0}
        posted.append(payload["msg"]["client_id"])
        if len(posted) <= time_out_first:
            raise TimeoutError()  # what asyncio.wait_for raises: no text
        return {"ret": 0}
    monkeypatch.setattr(weixin_mod, "_api_post", api_post)
    adapter = WeixinAdapter(PlatformConfig(enabled=True, token="t", extra={"account_id": "acc"}))
    adapter._send_session = object()
    adapter._send_chunk_retries = 0  # the adapter's own retry is upstream's; this test is the base retry
    return adapter, posted


def test_weixin_a_send_that_timed_out_is_not_resent_as_plain_text(monkeypatch):
    adapter, posted = _weixin_posting(monkeypatch, time_out_first=1)
    result = _run(adapter._send_with_retry(chat_id="wx-user", content="**周报**已经整理好了"))
    assert not result.success and "timed out" in result.error
    assert len(posted) == 1  # upstream: an empty error, then a plain-text resend


def test_weixin_one_reply_keeps_its_client_id_across_sends():
    with idem.logical_send("obl-7"):
        first = idem.logical_part_key(idem.text_part("周报"))
        again = idem.logical_part_key(idem.text_part("周报"))
        other = idem.logical_part_key(idem.text_part("周报（纯文本）"))
    assert first == again != other


# --- the base retry and the delivery ledger ------------------------------------------------------

def test_each_send_gets_its_own_key_and_an_outer_key_is_kept():
    seen = []

    async def send(self, chat_id, content, reply_to=None, metadata=None):
        seen.append(idem.logical_part_key("whole"))
        return SendResult(success=True)
    adapter = _feishu(_FeishuServer())
    adapter.send = MethodType(send, adapter)

    async def sends():
        await adapter._send_with_retry(chat_id="c", content="一")
        await adapter._send_with_retry(chat_id="c", content="二")
        with idem.logical_send("obl-9"):
            await adapter._send_with_retry(chat_id="c", content="三")
            expected = idem.logical_part_key("whole")
        return expected
    expected = _run(sends())
    assert None not in seen and seen[0] != seen[1] and seen[2] == expected


@pytest.mark.parametrize(("error", "stored"), [
    ("HTTPSConnectionPool(host='open.feishu.cn'): Read timed out.", "uncertain: HTTPSConnectionPool"),
    ("iLink request timed out; the message may already have been delivered", "uncertain: iLink request timed out"),
    ("httpx.ConnectTimeout: connect timeout", "httpx.ConnectTimeout"),
    ("flood_control:30", "flood_control:30"),
])
def test_a_final_whose_send_timed_out_is_ledgered_as_uncertain(error, stored):
    seen = []

    async def finalize(_adapter, _obligation_id, result, *_args):
        seen.append(result.error)
    _run(idem._wrap_finalize(finalize)(None, "obl-1", SendResult(success=False, error=error), None, None))
    assert seen[0].startswith(stored)


def _claimed(platform: str, **kw) -> ClaimedObligation:
    return ClaimedObligation(obligation_id="obl-1", session_key="s", platform=platform, chat_id="c", thread_id=None,
                             content="周报", profile="default", attempts=1, needs_marker=True, **kw)


@pytest.mark.parametrize(("platform", "kw", "marker"), [
    ("feishu", {"last_error": "uncertain: Read timed out."}, idem.MARKER_TIMEOUT),
    ("weixin", {}, idem.MARKER_RESTARTED),
    ("qqbot", {"marker": delivery_ledger.RECONNECTED_MARKER, "runtime_recovery": True}, idem.MARKER_FAILED),
    ("feishu", {"marker": delivery_ledger.FLOOD_MARKER}, idem.MARKER_FLOOD),
    ("telegram", {"marker": delivery_ledger.RECONNECTED_MARKER}, delivery_ledger.RECONNECTED_MARKER),
    ("telegram", {}, None),
])
def test_redelivery_markers_are_chinese_on_cn_im(platform, kw, marker):
    assert delivery_ledger._claimed_dict(_claimed(platform, **kw)).get("marker") == marker


def test_markers_are_not_added_to_a_row_that_needs_none():
    row = dataclasses.replace(_claimed("feishu"), needs_marker=False)
    assert "marker" not in delivery_ledger._claimed_dict(row)


# --- scheduled jobs ------------------------------------------------------------------------------

def test_a_scheduled_result_whose_live_send_timed_out_is_not_sent_again():
    def times_out(_t, *_a, **_kw):
        raise RuntimeError("QQ send timed out; it may have been delivered: ReadTimeout")

    def refused(_t, *_a, **_kw):
        raise RuntimeError("bad request: content invalid")
    target = SimpleNamespace(job={"id": "job-1"}, where="qqbot:u-1")
    assert idem._wrap_live_send_text(times_out)(target) == (True, True, None)  # in flight: no standalone
    with pytest.raises(RuntimeError, match="bad request"):
        idem._wrap_live_send_text(refused)(target)  # a real refusal still falls through to standalone


def test_every_hook_is_installed_on_the_real_targets():
    marked = [base_mod.BasePlatformAdapter._send_with_retry, base_mod.ledger_bracket,
              base_mod.finalize_final_obligation, run_mod.GatewayRunner._redeliver_claimed_obligations,
              run_mod.GatewayRunner._obligation_adapter, delivery_ledger._claimed_dict,
              cron_delivery._live_send_text]
    assert all(getattr(fn, idem._MARK, False) for fn in marked)
    assert idem.apply() is True
