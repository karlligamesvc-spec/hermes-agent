"""Unattended-turn gate for paid generation and outward publishing (hc-1346).

在没人看着的回合里(定时任务、Hermes 自己发起的回合、APEX Scheduler 替主人发起的回合),
工具调用前用 ``pre_tool_call`` 返回 ``block``,挡住会花钱的生成和对外发布。有人在聊的回合不受影响。
``block`` 是无条件否决;云端 ``approvals.mode`` 是 off,``approve`` 在那里不起作用。

One file, two homes, byte-identical (a test in each repo pins its sha256):
  * apex-nodes ``app/runtime_plugins/apexnodes-unattended-gate/gate.py``: the cloud plugin's
    ``__init__.py`` calls ``register_hooks``. The plugin is in ``plugins.enabled`` only for the
    owners the Scheduler switch lets in (``app/services/unattended_gate.py``).
  * hermes-agent fork ``apex_overlay/unattended_gate.py``: the apex-overlay plugin calls ``apply``,
    which registers only while Desktop main has set ``APEX_UNATTENDED_GATE_ACTIVE=1``.

A turn is unattended (``unattended_origin``) when:
  * its session id starts with ``apex-unattended-``. The APEX Scheduler sends such an id as
    ``X-Hermes-Session-Id`` for a turn it starts with no one waiting, and the container's
    api_server makes it the turn's session id. Without it a scheduled turn would look like the
    owner's chat: both use the same ``X-Hermes-Session-Key``. Only the session id the hooks are
    given counts: ``HERMES_SESSION_ID`` is also mirrored into ``os.environ`` for the whole process,
    last writer wins, so after a marked turn it would mark the next chat turn too.
  * its platform is ``cron``, ``webhook`` or ``msgraph_webhook``;
  * ``HERMES_CRON_SESSION`` is bound (a cron job, and the subagents it starts: they copy the context);
  * Hermes produced its input itself (``bound_turn_origin``: ``process_notification``,
    ``delegation_result``, ``kanban_wake``; only where the engine has it). The engine lists them in
    ``gateway.platforms.event.TURN_ORIGINS``; a fork test fails when it names one missing here.
Not unattended: ``api_server`` without the marker (the cloud's Feishu chats come in through it),
the IM platforms, the Desktop chat, the CLI and ``-q``.

The owner's consent when creating a task is not seen here: the Scheduler does not mark a turn the
owner agreed to (``agent_scheduled_tasks.unattended_consent``).

The decision is made once per turn in ``pre_llm_call`` and kept by ``turn_id``, so it holds after a
compression gives the turn a new session id; ``pre_tool_call`` also looks at the call itself.
"""

from __future__ import annotations

import json
import logging
import os
import threading
from collections import OrderedDict
from typing import Any, Optional

logger = logging.getLogger(__name__)

SWITCH_ENV = "APEX_UNATTENDED_GATE_ACTIVE"
SESSION_ID_PREFIX = "apex-unattended-"

# Paid generation: each call spends the user's quota or a vendor's money (media, transcription,
# downloads, analysis). Reads that feed a scheduled report (social_* lookups, image_ocr) are not here.
SPEND_TOOLS = frozenset({
    "generate_image",
    "generate_video",
    "image_generate",
    "video_generate",
    "media_transcribe",
    "social_download",
    "social_batch_submit",
    "video_breakdown",
    "video_highlights",
    "video_moment_search",
    "coze_call",
    "own_voice",
})
# Outward publishing: writes that land outside this assistant, where others can see them or act on them.
PUBLISH_TOOLS = frozenset({
    "feishu_doc_write",
    "feishu_bitable_write",
    "send_message",
    "dispatch_to_device",
    "chatcut_upload_files",
})
GATED_TOOLS = SPEND_TOOLS | PUBLISH_TOOLS

UNATTENDED_PLATFORMS = frozenset({"cron", "webhook", "msgraph_webhook"})
HERMES_TURN_ORIGINS = frozenset({"process_notification", "delegation_result", "kanban_wake"})
ORIGIN_APEX_SCHEDULER = "apex_scheduler"

_MAX_TURNS = 512
_lock = threading.Lock()
_turns: OrderedDict[str, str] = OrderedDict()


def switch_on() -> bool:
    """Desktop: main sets ``APEX_UNATTENDED_GATE_ACTIVE=1`` while the switch is on."""
    return os.environ.get(SWITCH_ENV, "").strip() == "1"


def _session_env(name: str) -> str:
    try:
        from gateway.session_context import get_session_env
    except ImportError:
        return ""
    return str(get_session_env(name, "") or "")


def _cron_bound() -> bool:
    return _session_env("HERMES_CRON_SESSION").strip().lower() in {"1", "true", "yes", "on"}


def _hermes_turn_origin() -> str:
    try:
        from gateway.session_context import bound_turn_origin  # fork main; not in the cloud image
    except ImportError:
        return ""
    origin = bound_turn_origin()
    return origin if origin in HERMES_TURN_ORIGINS else ""


def _marked(session_id: Any) -> bool:
    return isinstance(session_id, str) and session_id.startswith(SESSION_ID_PREFIX)


def unattended_origin(*, session_id: str = "", platform: str = "") -> str:
    """Why no one is watching this turn, or ``""`` when someone may be."""
    if _marked(session_id):
        return ORIGIN_APEX_SCHEDULER
    platform = (platform or "").strip().lower()
    if platform in UNATTENDED_PLATFORMS:
        return platform
    if _cron_bound():
        return "cron"
    return _hermes_turn_origin()


def _remember(turn_id: str, origin: str) -> None:
    with _lock:
        if origin:
            _turns[turn_id] = origin
            _turns.move_to_end(turn_id)
            while len(_turns) > _MAX_TURNS:
                _turns.popitem(last=False)
        else:
            _turns.pop(turn_id, None)


def _remembered(turn_id: str) -> str:
    if not turn_id:
        return ""
    with _lock:
        return _turns.get(turn_id, "")


def block_message(tool_name: str) -> str:
    return (
        f"[无人值守 · {tool_name} 没有执行] 这一轮是定时任务或后台自动运行，没有人在看。"
        "会花钱的生成和对外发布只在有人在聊的回合里做，或者用户建任务时明确同意过才做；这个任务没有。"
        "不要换别的工具或写代码绕过。能做的部分照常做完，在结果里写明本来要用它做什么，"
        "并告诉用户：想要的话在聊天里说一声就会去做。"
        f" / [Unattended · {tool_name} was not run] This turn is a scheduled or background run with no one "
        "watching. Paid generation and outward publishing only run in a turn someone is chatting in, or when "
        "the user agreed to it when creating the task; this task did not. Do not work around it with another "
        "tool or with code. Finish the rest, say in the result what it would have done, and tell the user to "
        "ask in chat if they want it."
    )


def _on_pre_llm_call(session_id: str = "", turn_id: str = "", platform: str = "", **_: Any) -> None:
    try:
        if turn_id:
            _remember(str(turn_id), unattended_origin(session_id=str(session_id or ""), platform=str(platform or "")))
    except Exception:
        logger.warning("unattended_gate: could not classify the turn", exc_info=True)


def _on_pre_tool_call(
    tool_name: str = "", session_id: str = "", turn_id: str = "", **_: Any
) -> Optional[dict]:
    if tool_name not in GATED_TOOLS:
        return None
    try:
        origin = _remembered(str(turn_id or "")) or unattended_origin(session_id=str(session_id or ""))
    except Exception:
        logger.warning("unattended_gate: could not classify the call", exc_info=True)
        return None
    if not origin:
        return None
    logger.info(
        "unattended_gate %s",
        json.dumps({"event": "block", "tool": tool_name, "origin": origin}, ensure_ascii=False, sort_keys=True),
    )
    return {"action": "block", "message": block_message(tool_name)}


def register_hooks(ctx: Any) -> None:
    ctx.register_hook("pre_llm_call", _on_pre_llm_call)
    ctx.register_hook("pre_tool_call", _on_pre_tool_call)


def apply(ctx: Any) -> bool:
    """Desktop (apex-overlay): only with the switch on, register the two hooks, once per plugin manager."""
    if not switch_on():
        return True
    if getattr(ctx, "register_hook", None) is None:
        logger.warning("apex-overlay: this plugin host cannot register the unattended gate hooks")
        return False
    hooks = getattr(getattr(ctx, "_manager", None), "_hooks", {})
    if _on_pre_tool_call in hooks.get("pre_tool_call", ()):
        logger.warning("apex-overlay: unattended gate already registered on this plugin manager")
        return False
    register_hooks(ctx)
    return True
