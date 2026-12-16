"""hc-1346: in a turn no one is watching, paid generation and outward publishing are blocked.

``apex_overlay/unattended_gate.py`` is byte-identical to apex-nodes'
``app/runtime_plugins/apexnodes-unattended-gate/gate.py`` (the cloud twin; both repos pin one
sha256). On Desktop it registers its two hooks only while main has set
``APEX_UNATTENDED_GATE_ACTIVE=1`` (``desktop_features.unattended_gate`` / ``APEXNODES_UNATTENDED_GATE``,
electron/apex-unattended-gate.ts).

The injection tests run the engine's own path: a real PluginManager and PluginContext,
``hermes_cli.plugins.invoke_hook("pre_llm_call", ...)`` once per turn, then
``tools.calls.handle_function_call`` for one tool call, which fires ``pre_tool_call`` and only
then reaches the registry (a recording stand-in, so no tool body really runs).
"""

from __future__ import annotations

import contextvars
import hashlib
import importlib.util
import json
import sys
import uuid
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest

from apex_overlay import unattended_gate
from hermes_cli import plugins
from hermes_cli.plugins import PluginContext, PluginManager, PluginManifest

ROOT = Path(__file__).resolve().parents[2]
# apex-nodes app/runtime_plugins/apexnodes-unattended-gate/gate.py pins the same hash: change both
# files together, then both constants.
GATE_SHA256 = "7be5ce239298aa88599a9845bce2b646f3392a71e875cf48dcf51306a554a0be"


def test_the_gate_is_the_cloud_twin_byte_for_byte():
    assert hashlib.sha256((ROOT / "apex_overlay" / "unattended_gate.py").read_bytes()).hexdigest() == GATE_SHA256


@pytest.fixture
def engine(monkeypatch):
    """The switch on, the seam applied on a fresh manager, every gate verdict counted."""
    monkeypatch.setenv(unattended_gate.SWITCH_ENV, "1")
    monkeypatch.setattr(unattended_gate, "_turns", type(unattended_gate._turns)())
    hits: list[str] = []
    real = unattended_gate._on_pre_tool_call

    def counting(**kwargs):
        hits.append(kwargs.get("tool_name", ""))
        return real(**kwargs)

    monkeypatch.setattr(unattended_gate, "_on_pre_tool_call", counting)
    manager = PluginManager()
    manager._discovered = True
    ctx = PluginContext(PluginManifest(name="apex-overlay", key="apex-overlay", source="bundled"), manager)
    assert unattended_gate.apply(ctx) is True
    monkeypatch.setattr(plugins, "_plugin_manager", manager)
    return manager, hits


def _turn(tool: str, *, platform: str, session_id: str = "", cron: bool = False, origin: str = "",
          event: object = None) -> tuple[str, list]:
    """One turn as the agent loop runs it: pre_llm_call, then one tool call. Runs in its own context
    (the cron runner binds HERMES_CRON_SESSION as a ContextVar, a gateway turn binds its event).
    ``event``: a real MessageEvent, bound the way gateway/run.py binds a turn's event."""
    from gateway.session_context import _SESSION_TURN_EVENT, _VAR_MAP

    ran: list = []

    def dispatch(name, args, **_kwargs):
        ran.append(name)
        return json.dumps({"ok": True})

    def run() -> str:
        if cron:
            _VAR_MAP["HERMES_CRON_SESSION"].set("1")
        if origin:
            _SESSION_TURN_EVENT.set(type("Event", (), {"turn_origin": lambda self: origin})())
        if event is not None:
            from gateway.session_context import set_session_vars

            set_session_vars(platform=platform, turn_event=event)
        turn_id = uuid.uuid4().hex
        sid = session_id or f"20261210_{uuid.uuid4().hex[:6]}"
        plugins.invoke_hook("pre_llm_call", session_id=sid, task_id="t1", turn_id=turn_id, user_message="…",
                            conversation_history=[], is_first_turn=True, model="m", platform=platform,
                            parent_session_id="", sender_id="")
        registry = MagicMock()
        registry.dispatch.side_effect = dispatch
        with patch("tools.calls.registry", registry):
            from tools.calls import handle_function_call

            return handle_function_call(tool, {"prompt": "新品短视频"}, task_id="t1", session_id=sid, turn_id=turn_id)

    return contextvars.copy_context().run(run), ran


@pytest.mark.parametrize(
    ("platform", "cron", "origin"),
    [("cron", True, ""), ("subagent", True, ""), ("feishu", False, "process_notification"),
     ("cli", False, "delegation_result")],
    ids=["a 定时运行 job", "a subagent it started", "a process notification", "a delegation result"],
)
def test_an_unattended_turn_cannot_generate_video(engine, platform, cron, origin):
    _, hits = engine
    result, ran = _turn("generate_video", platform=platform, cron=cron, origin=origin)
    # Landed: the call reached the gate exactly once…
    assert hits == ["generate_video"]
    # …and was blocked before the registry: nothing ran, the model is told why.
    assert ran == []
    assert "generate_video 没有执行" in result


def _kanban_wake(producer: str):
    """A Kanban card's terminal event waking the session subscribed to it, as the engine builds it:
    gateway/wake.py names the event itself; a wake committed to the session FIFO is restored with
    the origin its row's identity names (gateway/session_automation.py)."""
    from gateway.config import Platform
    from gateway.platforms.event import MessageEvent, MessageType
    from gateway.session import SessionSource
    from gateway.session_automation import restore_origin

    event = MessageEvent(text="卡片「新品短视频」完成了", message_type=MessageType.TEXT,
                         source=SessionSource(platform=Platform("feishu"), chat_id="oc_1"), internal=True)
    if producer == "deliver_wake":
        event.set_turn_origin("kanban_wake")
    else:
        restore_origin(event, {"identity": json.dumps(["kanban-wake", "card-1", 1])})
    return event


@pytest.mark.parametrize("producer", ["deliver_wake", "restored_admission"])
@pytest.mark.parametrize("tool", ["generate_video", "feishu_doc_write"], ids=["spend", "publish"])
def test_a_kanban_wake_turn_cannot_spend_or_publish(engine, producer, tool):
    _, hits = engine
    event = _kanban_wake(producer)
    assert event.turn_origin() == "kanban_wake"  # landed: the engine named the producer
    result, ran = _turn(tool, platform="feishu", event=event)
    assert hits == [tool]
    assert ran == []
    assert f"{tool} 没有执行" in result


def test_the_same_wake_event_without_its_producer_still_runs(engine):
    """Positive control: binding the event is not what blocks; its producer is."""
    _, hits = engine
    event = _kanban_wake("deliver_wake")
    event.clear_turn_origin()
    result, ran = _turn("generate_video", platform="feishu", event=event)
    assert hits == ["generate_video"] and ran == ["generate_video"]
    assert json.loads(result) == {"ok": True}


def test_every_producer_the_engine_names_makes_its_turn_unattended():
    """The engine owns the list of producers (``TURN_ORIGINS``; the v1 sync added ``kanban_wake``). One
    the gate does not know would let that turn spend and publish: this fails when the engine adds one."""
    from gateway.platforms.event import TURN_ORIGINS, MessageEvent
    from gateway.session_context import set_session_vars

    def classify(origin: str) -> str:
        event = MessageEvent(text="…", internal=True)
        event.set_turn_origin(origin)
        assert event.turn_origin() == origin
        set_session_vars(platform="feishu", turn_event=event)
        return unattended_gate.unattended_origin(session_id="20261211_a1b2c3", platform="feishu")

    assert {o: contextvars.copy_context().run(classify, o) for o in TURN_ORIGINS} == {o: o for o in TURN_ORIGINS}
    assert TURN_ORIGINS <= unattended_gate.HERMES_TURN_ORIGINS


@pytest.mark.parametrize("platform", ["tui", "desktop", "cli", "feishu", "weixin", "api_server"])
@pytest.mark.parametrize("tool", ["generate_video", "generate_image", "feishu_doc_write", "chatcut_upload_files"])
def test_a_turn_someone_is_chatting_in_still_spends_and_publishes(engine, platform, tool):
    _, hits = engine
    result, ran = _turn(tool, platform=platform)
    assert hits == [tool] and ran == [tool]
    assert json.loads(result) == {"ok": True}


def test_without_the_seam_the_same_cron_run_generates(monkeypatch):
    """Positive control for the blocking test: the same cron turn with the switch off."""
    monkeypatch.delenv(unattended_gate.SWITCH_ENV, raising=False)
    manager = PluginManager()
    manager._discovered = True
    ctx = PluginContext(PluginManifest(name="apex-overlay", key="apex-overlay", source="bundled"), manager)
    assert unattended_gate.apply(ctx) is True
    assert not manager._hooks.get("pre_tool_call") and not manager._hooks.get("pre_llm_call")
    monkeypatch.setattr(plugins, "_plugin_manager", manager)
    _, ran = _turn("generate_video", platform="cron", cron=True)
    assert ran == ["generate_video"]


def test_registering_twice_or_without_a_host_reports_false(engine):
    manager, _ = engine
    ctx = PluginContext(PluginManifest(name="apex-overlay", key="apex-overlay", source="bundled"), manager)
    assert unattended_gate.apply(ctx) is False
    assert manager._hooks["pre_tool_call"].count(unattended_gate._on_pre_tool_call) == 1
    assert unattended_gate.apply(object()) is False


def test_the_plugin_applies_the_seam_with_the_other_context_seams():
    from tests.apex_overlay.conftest import run_plugin_register_with_stubbed_seams

    assert "unattended_gate" in run_plugin_register_with_stubbed_seams("hc1346_plugin_register")


# ── the side that is already right (hard rule 12) ────────────────────────────


def test_cron_runs_never_get_the_messaging_toolset():
    """send_message is in the gate's list, but a cron run has no messaging tools to begin with;
    allowing agent scheduling or adding the user's own disabled toolsets does not give them back."""
    from cron.scheduler import _resolve_cron_disabled_toolsets

    for cfg in ({}, {"cron": {"allow_agent_scheduling": True}}, {"agent": {"disabled_toolsets": ["web"]}}):
        assert "messaging" in _resolve_cron_disabled_toolsets(cfg)


# ── exit list: every tool APEX adds on Desktop ───────────────────────────────

# Not blocked in an unattended turn, and why. Shared names have the same reason as on the cloud.
NOT_GATED = {
    "apex_memory": "the account's own memory notes",
    "apex_rename": "renames this assistant on screen",
    "chatcut_save_export": "saves a ChatCut export into the user's own folder",
    "creator_top_posts": "read; scheduled reports are made of reads",
    "doc_file_write": "a file in the user's own folder or chat, not published",
    "douyin_my_favorites": "reads the user's own Douyin account",
    "douyin_my_video_text": "reads the user's own Douyin account",
    "douyin_my_works": "reads the user's own Douyin account",
    "find_music": "searches the free music library",
    "honesty_verify": "checks the reply's own claims",
    "image_ocr": "read",
    "jianying_draft": "writes a 剪映 draft into the user's own 剪映 folder",
    "live_record_start": "records a live stream on this computer; no spend, no publish",
    "live_record_status": "reads the recording's state",
    "live_record_stop": "stops a local recording",
    "pptx_file_write": "a file in the user's own folder or chat, not published",
    "social_api": "read",
    "social_audience": "read",
    "social_batch_status": "reads the state of a batch already submitted",
    "social_captions": "read",
    "social_comments": "read",
    "social_content": "read",
    "social_creator_discovery": "read",
    "social_keyword_insight": "read",
    "social_posts": "read",
    "social_product": "read",
    "social_profile": "read",
    "social_search": "read",
    "social_trending": "read",
    "write_draft": "text by the writing model, charged like the turn's own tokens",
    "xlsx_file_write": "a file in the user's own folder or chat, not published",
}
# Gated names APEX does not register on Desktop, and where they come from.
GATED_ELSEWHERE = {
    "coze_call": "the cloud's Coze plugin",
    "dispatch_to_device": "the cloud's local-agent plugin",
    "image_generate": "the engine's own image tool",
    "video_generate": "the engine's own video tool",
    "send_message": "the engine's messaging toolset",
}


class _RecordingCtx:
    def __init__(self) -> None:
        self.tools: list[str] = []

    def register_tool(self, *args, name=None, **_kwargs) -> None:
        self.tools.append(name or args[0])

    def __getattr__(self, _name):
        return lambda *args, **kwargs: None


def _desktop_tools() -> set[str]:
    names: set[str] = set()
    for plugin_dir in sorted((ROOT / "plugins").glob("apexnodes-*")):
        if not (plugin_dir / "__init__.py").is_file():
            continue
        module_name = f"hc1346_census_{plugin_dir.name.replace('-', '_')}"
        spec = importlib.util.spec_from_file_location(module_name, plugin_dir / "__init__.py")
        module = importlib.util.module_from_spec(spec)
        sys.modules[module_name] = module
        spec.loader.exec_module(module)
        ctx = _RecordingCtx()
        module.register(ctx)
        names.update(ctx.tools)
    from apex_overlay import assistant_name, chatcut_files, doubao_tts, douyin_read, jianying_draft, memory_ledger

    names.update({assistant_name.TOOL_NAME, memory_ledger.TOOL_NAME, chatcut_files.UPLOAD_TOOL, chatcut_files.SAVE_TOOL,
                  doubao_tts.OWN_VOICE_TOOL, douyin_read.WORKS_TOOL, douyin_read.FAVORITES_TOOL, douyin_read.TEXT_TOOL,
                  jianying_draft.TOOL})
    return names


def test_every_tool_apex_adds_on_desktop_is_classified():
    tools = _desktop_tools()
    assert len(tools) >= 40 and {"generate_video", "own_voice", "chatcut_upload_files", "live_record_start"} <= tools
    assert not (set(NOT_GATED) & unattended_gate.GATED_TOOLS)
    assert tools - unattended_gate.GATED_TOOLS == set(NOT_GATED), "classify the new tool: the gate's lists or NOT_GATED"
    assert unattended_gate.GATED_TOOLS - tools == set(GATED_ELSEWHERE), "a gated name nothing registers: a typo?"
