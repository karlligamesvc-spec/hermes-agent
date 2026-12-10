"""ApexNodes hc-1371: one idempotency key per logical IM message, so a retry cannot post it twice.

Retries are where duplicate IM messages come from. Before this seam:

- Feishu's adapter retried a failed request (a read timeout included) three times with a fresh ``uuid``
  each time, so the platform's one-hour ``uuid`` dedup never applied;
- QQ drew a new random ``msg_seq`` on every request (adapter retries times base retries: up to 9 posts);
- WeChat reported a request timeout as an empty error, which the base retry read as a formatting
  failure and answered with a plain-text resend of the whole reply;
- a final reply whose send timed out was ledgered as an ordinary failure and redelivered 30 s / 120 s
  later (cloud: at the next start) with an English "may be a duplicate" marker;
- a scheduled job whose live send timed out at the platform fell through to the standalone lane and
  sent the result again.

What this module does:

- ``logical_part_key(part)``: the key the adapters derive their platform idempotency value from (Feishu
  ``uuid``, QQ ``msg_seq``, WeChat ``client_id``), stable for one logical message and ``part``; None
  outside a logical send. The vendored adapters call it (``plugins/platforms/*/adapter.py``).
- ``BasePlatformAdapter._send_with_retry`` gets a fresh key when none is active, so the adapter's own
  retries, the base retries and the plain-text fallback of one reply share it.
- A ledgered final reply (``ledger_bracket``) and its redelivery (``_redeliver_claimed_obligations``)
  use the obligation id, so the redelivery carries the original's key.
- A final whose send timed out is ledgered as ``uncertain: <error>`` instead of a plain failure.
- The redelivery marker is Chinese for weixin/qqbot/feishu, and names a timeout as a timeout.
- A scheduled job's live send that timed out at the platform is treated as in flight, like the
  confirmation timeout upstream already handles: no standalone resend.

Always on (no switch): every change only removes a resend or rewords a marker. Pure functions and a
ContextVar at import; the hooks install through ``post_import`` when their modules load.
"""

from __future__ import annotations

import contextvars
import dataclasses
import functools
import hashlib
import logging
import re
import uuid
from typing import Any, Optional

from apex_overlay import post_import

logger = logging.getLogger(__name__)

_MARK = "_apex_im_send_idempotency"
_TARGET_BASE_MODULE = "gateway.platforms.base"
_TARGET_RUN_MODULE = "gateway.run"
_TARGET_LEDGER_MODULE = "gateway.delivery_ledger"
_TARGET_CRON_MODULE = "cron.scheduler_delivery"

_LOGICAL_KEY: contextvars.ContextVar[Optional[str]] = contextvars.ContextVar("apex_im_send_key", default=None)

UNCERTAIN_PREFIX = "uncertain: "
_TIMEOUT_RE = re.compile(r"timed out|timeout", re.IGNORECASE)
# A connect timeout never reached the platform: an ordinary retryable failure, not an uncertain send.
_NEVER_SENT_RE = re.compile(r"connect ?timeout|connecttimeout|pool ?timeout", re.IGNORECASE)

_CN_IM_PLATFORMS = frozenset({"weixin", "qqbot", "feishu"})
MARKER_RESTARTED = "♻️ 补发：上次发送时助手重启了，这条可能和前面重复：\n\n"
MARKER_FAILED = "♻️ 补发：上次发送失败，现在重发一次，这条可能和前面重复：\n\n"
MARKER_FLOOD = "♻️ 补发：上次被平台限流拒收，前面可能已经收到一部分：\n\n"
MARKER_TIMEOUT = "♻️ 补发：上次发送超时，不确定有没有送到，这条可能和前面重复：\n\n"


# --- the key -------------------------------------------------------------------------------------

def logical_part_key(part: str) -> Optional[str]:
    """32 hex chars fixed by the active logical message and ``part``, or None outside one."""
    key = _LOGICAL_KEY.get()
    if not key:
        return None
    return hashlib.sha256(f"{key}\x1f{part}".encode()).hexdigest()[:32]


def text_part(text: str) -> str:
    """A ``part`` named by its text: a retry of the same text keeps the key, any other text gets its own."""
    return "text:" + hashlib.sha256(str(text).encode()).hexdigest()


def part_name(chunks: list, index: int) -> str:
    """Feishu's ``part`` for chunk ``index``. A one-chunk reply is "whole" whatever its text, so a
    marked redelivery or a plain-text fallback of it keeps the original's key (Feishu dedups a ``uuid``
    only against a send that succeeded); a chunk of a longer reply is named by its text."""
    return "whole" if len(chunks) == 1 else text_part(chunks[index])


class logical_send:
    """``with logical_send(key):`` makes ``key`` (a fresh one when None) the active key; an active key
    is kept unless ``key`` is given."""

    def __init__(self, key: Optional[str] = None) -> None:
        self._key = key
        self._token: Optional[contextvars.Token] = None

    def __enter__(self) -> logical_send:
        if self._key is None and _LOGICAL_KEY.get():
            return self
        self._token = _LOGICAL_KEY.set(self._key or uuid.uuid4().hex)
        return self

    def __exit__(self, *exc: object) -> None:
        if self._token is not None:
            _LOGICAL_KEY.reset(self._token)


def is_timeout_error(error: Any) -> bool:
    """A send that timed out after reaching the platform: it may have been delivered."""
    text = str(error or "")
    return bool(_TIMEOUT_RE.search(text)) and not _NEVER_SENT_RE.search(text)


# --- base send and the delivery ledger ------------------------------------------------------------

def _wrap_send_with_retry(orig):
    @functools.wraps(orig)
    async def _send_with_retry(self, *args, **kwargs):
        with logical_send():
            return await orig(self, *args, **kwargs)
    setattr(_send_with_retry, _MARK, True)
    return _send_with_retry


def _wrap_ledger_bracket(orig):
    @functools.wraps(orig)
    async def ledger_bracket(adapter, event, session_key, text_content, send, *args, **kwargs):
        async def keyed_send(delivery_adapter, obligation_id):
            if obligation_id is None:
                return await send(delivery_adapter, obligation_id)
            with logical_send(obligation_id):
                return await send(delivery_adapter, obligation_id)
        return await orig(adapter, event, session_key, text_content, keyed_send, *args, **kwargs)
    setattr(ledger_bracket, _MARK, True)
    return ledger_bracket


def _wrap_finalize(orig):
    @functools.wraps(orig)
    async def finalize_final_obligation(adapter, obligation_id, result, *args, **kwargs):
        error = str(getattr(result, "error", "") or "")
        if (not getattr(result, "success", False) and is_timeout_error(error)
                and not error.startswith(UNCERTAIN_PREFIX) and dataclasses.is_dataclass(result)):
            result = dataclasses.replace(result, error=UNCERTAIN_PREFIX + error)
        return await orig(adapter, obligation_id, result, *args, **kwargs)
    setattr(finalize_final_obligation, _MARK, True)
    return finalize_final_obligation


def _install_base(mod) -> bool:
    adapter_cls = getattr(mod, "BasePlatformAdapter", None)
    if not (callable(getattr(adapter_cls, "_send_with_retry", None)) and callable(getattr(mod, "ledger_bracket", None))
            and callable(getattr(mod, "finalize_final_obligation", None))):
        logger.error("[send idempotency] %s lacks BasePlatformAdapter._send_with_retry, ledger_bracket or "
                     "finalize_final_obligation; IM retries may post duplicates", _TARGET_BASE_MODULE)
        return False
    if not getattr(adapter_cls._send_with_retry, _MARK, False):
        adapter_cls._send_with_retry = _wrap_send_with_retry(adapter_cls._send_with_retry)
    if not getattr(mod.ledger_bracket, _MARK, False):
        mod.ledger_bracket = _wrap_ledger_bracket(mod.ledger_bracket)
    if not getattr(mod.finalize_final_obligation, _MARK, False):
        mod.finalize_final_obligation = _wrap_finalize(mod.finalize_final_obligation)
    return True


def _wrap_redeliver(orig):
    @functools.wraps(orig)
    async def _redeliver_claimed_obligations(self, claimed, *args, **kwargs):
        token = _LOGICAL_KEY.set(None)
        try:
            return await orig(self, claimed, *args, **kwargs)
        finally:
            _LOGICAL_KEY.reset(token)
    setattr(_redeliver_claimed_obligations, _MARK, True)
    return _redeliver_claimed_obligations


def _wrap_obligation_adapter(orig):
    @functools.wraps(orig)
    async def _obligation_adapter(self, row, *args, **kwargs):
        adapter = await orig(self, row, *args, **kwargs)
        # The row's send follows in the same task: it carries the original's key. The next row's lookup
        # replaces it, and _redeliver_claimed_obligations restores the caller's value at the end.
        _LOGICAL_KEY.set(str(row.get("obligation_id") or "") or None)
        return adapter
    setattr(_obligation_adapter, _MARK, True)
    return _obligation_adapter


def _install_runner(mod) -> bool:
    runner = getattr(mod, "GatewayRunner", None)
    names = ("_redeliver_claimed_obligations", "_obligation_adapter")
    if runner is None or not all(callable(getattr(runner, n, None)) for n in names):
        logger.error("[send idempotency] GatewayRunner lacks %s; a redelivered reply gets a new key", names)
        return False
    if not getattr(runner._redeliver_claimed_obligations, _MARK, False):
        runner._redeliver_claimed_obligations = _wrap_redeliver(runner._redeliver_claimed_obligations)
    if not getattr(runner._obligation_adapter, _MARK, False):
        runner._obligation_adapter = _wrap_obligation_adapter(runner._obligation_adapter)
    return True


def chinese_marker(platform: str, marker: Optional[str], last_error: Optional[str], mod: Any) -> Optional[str]:
    """The Chinese marker for a weixin/qqbot/feishu redelivery, None for other platforms."""
    if str(platform) not in _CN_IM_PLATFORMS:
        return None
    if str(last_error or "").startswith(UNCERTAIN_PREFIX):
        return MARKER_TIMEOUT
    if marker and marker == getattr(mod, "FLOOD_MARKER", None):
        return MARKER_FLOOD
    if marker:
        return MARKER_FAILED
    return MARKER_RESTARTED


def _wrap_claimed_dict(orig, mod):
    @functools.wraps(orig)
    def _claimed_dict(row, *args, **kwargs):
        claimed = orig(row, *args, **kwargs)
        if claimed.get("needs_marker"):
            zh = chinese_marker(getattr(row, "platform", ""), getattr(row, "marker", None),
                                getattr(row, "last_error", None), mod)
            if zh:
                claimed = {**claimed, "marker": zh}
        return claimed
    setattr(_claimed_dict, _MARK, True)
    return _claimed_dict


def _install_ledger(mod) -> bool:
    orig = getattr(mod, "_claimed_dict", None)
    if not callable(orig):
        logger.error("[send idempotency] %s lacks _claimed_dict; redelivery markers stay English",
                     _TARGET_LEDGER_MODULE)
        return False
    if not getattr(orig, _MARK, False):
        mod._claimed_dict = _wrap_claimed_dict(orig, mod)
    return True


# --- scheduled jobs ------------------------------------------------------------------------------

def _wrap_live_send_text(orig):
    @functools.wraps(orig)
    def _live_send_text(t, *args, **kwargs):
        try:
            return orig(t, *args, **kwargs)
        except Exception as exc:
            if not is_timeout_error(exc):
                raise
            job = getattr(t, "job", None) or {}
            logger.warning(
                "Job '%s': live adapter send to %s timed out at the platform; it may have been delivered, "
                "so the standalone lane does not send it again", job.get("id"), getattr(t, "where", "?"))
            return True, True, None
    setattr(_live_send_text, _MARK, True)
    return _live_send_text


def _install_cron(mod) -> bool:
    orig = getattr(mod, "_live_send_text", None)
    if not callable(orig):
        logger.error("[send idempotency] %s lacks _live_send_text; a scheduled result whose send timed out "
                     "may be sent twice", _TARGET_CRON_MODULE)
        return False
    if not getattr(orig, _MARK, False):
        mod._live_send_text = _wrap_live_send_text(orig)
    return True


def apply() -> bool:
    """Arm every hook (each runs once its module has imported). Idempotent; never raises."""
    try:
        armed = [
            post_import.when_imported(_TARGET_BASE_MODULE, _install_base),
            post_import.when_imported(_TARGET_RUN_MODULE, _install_runner),
            post_import.when_imported(_TARGET_LEDGER_MODULE, _install_ledger),
            post_import.when_imported(_TARGET_CRON_MODULE, _install_cron),
        ]
    except Exception:
        logger.warning("[send idempotency] could not arm its hooks", exc_info=True)
        return False
    return all(armed)


__all__ = [
    "UNCERTAIN_PREFIX",
    "apply",
    "is_timeout_error",
    "logical_part_key",
    "logical_send",
    "part_name",
    "text_part",
]
