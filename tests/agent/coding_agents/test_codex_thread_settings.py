"""A Codex thread opened for an APEX assistant: what ``thread/start`` and ``thread/resume``
carry, what each permission mode sends, the streamed reply, the question before a tool call;
and that a harness built without thread settings sends and yields what it did before."""

from __future__ import annotations

from pathlib import Path

import pytest

from agent.coding_agents import ALLOW_ONCE, DENY, EventKind, ScriptedLineChannel, harness_for
from agent.coding_agents.codex_thread import (
    ASK,
    AUTO,
    FULL_ACCESS,
    OWN,
    PERMISSION_MODES,
    CodexThreadSettings,
    codex_permission_policy,
)
from agent.coding_agents.direct import CodexDirectHarness
from agent.coding_agents.registry import get_spec

CWD = str(Path("/").resolve())
TOOL_SERVER = {"command": "python", "args": ["-m", "x"], "env": {"HERMES_HOME": "/p"}}

# What codex 0.146.0 sends before it runs a tool of an MCP server (taken from a recorded thread).
_TOOL_PROMPT = {
    "id": "ask-1",
    "method": "mcpServer/elicitation/request",
    "params": {
        "threadId": "thr-1",
        "turnId": "turn-1",
        "serverName": "apex-tools",
        "mode": "form",
        "_meta": {
            "codex_approval_kind": "mcp_tool_call",
            "persist": ["session", "always"],
            "tool_params": {"title": "周报"},
        },
        "message": 'Allow the apex-tools MCP server to run tool "doc_file_write"?',
        "requestedSchema": {"type": "object", "properties": {}},
    },
}
# A server's own form: the same request without codex's approval mark.
_SERVER_FORM = {
    "id": "ask-1",
    "method": "mcpServer/elicitation/request",
    "params": {
        "threadId": "thr-1",
        "serverName": "someone-elses",
        "mode": "form",
        "message": "Your API key?",
        "requestedSchema": {"type": "object", "properties": {"key": {"type": "string"}}},
    },
}


def _delta(text: str) -> dict:
    return {
        "method": "item/agentMessage/delta",
        "params": {"threadId": "thr-1", "turnId": "turn-1", "itemId": "msg-1", "delta": text},
    }


def _codex(*, ask: dict | None = None):
    """A scripted app-server: one thread, one turn that streams 你 + 好 and may ask once."""

    def responder(msg: dict) -> list[dict]:
        method = msg.get("method")
        if method == "initialize":
            return [{"id": msg["id"], "result": {}}]
        if method == "thread/start":
            return [{"id": msg["id"], "result": {"thread": {"id": "thr-1"}, "approvalPolicy": "on-request"}}]
        if method == "thread/resume":
            return [{"id": msg["id"], "result": {"thread": {"id": msg["params"]["threadId"]}, "sandbox": "read-only"}}]
        if method == "turn/start":
            return [
                {"id": msg["id"], "result": {}},
                {"method": "turn/started", "params": {"turn": {"id": "turn-1"}}},
                _delta("你"),
                _delta("好"),
                *([ask] if ask else []),
                {"method": "item/completed", "params": {"item": {"type": "agentMessage", "id": "msg-1", "text": "你好"}}},
                {"method": "turn/completed", "params": {"turn": {"id": "turn-1", "status": "completed"}}},
            ]
        return []

    return responder


def _assistant(settings: CodexThreadSettings, *, ask: dict | None = None, **kwargs) -> CodexDirectHarness:
    return CodexDirectHarness(
        get_spec("codex"),
        "/",
        channel_factory=lambda: ScriptedLineChannel(_codex(ask=ask)),
        thread_settings=settings,
        **kwargs,
    )


def _plain(*, ask: dict | None = None, **kwargs):
    """The harness every caller on main builds: through ``harness_for``, no thread settings."""
    return harness_for("codex", "/", channel_factory=lambda: ScriptedLineChannel(_codex(ask=ask)), **kwargs)


def _params(harness, method: str) -> dict:
    return next(msg for msg in harness.channel.sent if msg.get("method") == method)["params"]


def _answer(harness) -> dict:
    return next(msg for msg in harness.channel.sent if msg.get("id") == "ask-1")


SETTINGS = CodexThreadSettings(
    permission_mode=ASK,
    developer_instructions="你叫岚。",
    config={"mcp_servers.apex-tools": TOOL_SERVER},
)
THE_FOUR = {
    "approvalPolicy": "on-request",
    "sandbox": "read-only",
    "approvalsReviewer": "user",
    "developerInstructions": "你叫岚。",
    "config": {"mcp_servers.apex-tools": TOOL_SERVER},
}


# --- without thread settings: what main sends, byte for byte -------------------------------


def test_a_plain_harness_sends_exactly_what_it_sent_before() -> None:
    harness = _plain(ask=_TOOL_PROMPT)
    harness.open()
    events = list(harness.prompt("hi"))

    assert harness.channel.sent == [
        {
            "id": 1,
            "method": "initialize",
            "params": {
                "clientInfo": {"name": "apexnodes-harness", "title": "ApexNodes Agent Harness", "version": "0.1.0"},
                "capabilities": {},
            },
        },
        {"method": "initialized", "params": {}},
        {"id": 2, "method": "thread/start", "params": {"cwd": CWD}},
        {"id": 3, "method": "turn/start", "params": {"threadId": "thr-1", "input": [{"type": "text", "text": "hi"}]}},
        {"id": "ask-1", "error": {"code": -32601, "message": "unsupported: mcpServer/elicitation/request"}},
    ]
    # The streamed pieces are not events here, and the reply carries nothing new.
    assert [event.kind for event in events] == [
        EventKind.SESSION_STARTED,
        EventKind.AGENT_MESSAGE,
        EventKind.TURN_COMPLETED,
    ]
    assert events[1].text == "你好" and events[1].data == {}


def test_a_plain_resume_names_only_the_thread() -> None:
    harness = _plain()
    harness.session_id = "thr-9"
    assert harness.open() == "thr-9"
    assert _params(harness, "thread/resume") == {"threadId": "thr-9"}
    assert not [msg for msg in harness.channel.sent if msg.get("method") == "thread/start"]


# --- with thread settings: start and resume carry the same four ----------------------------


def test_a_new_thread_carries_policy_sandbox_instructions_and_tools() -> None:
    harness = _assistant(SETTINGS)
    assert harness.open() == "thr-1"
    assert _params(harness, "thread/start") == {"cwd": CWD, **THE_FOUR}
    assert harness.thread_open_result["approvalPolicy"] == "on-request"


def test_a_resumed_thread_carries_them_again() -> None:
    harness = _assistant(SETTINGS)
    harness.session_id = "thr-9"
    assert harness.open() == "thr-9"
    assert _params(harness, "thread/resume") == {"threadId": "thr-9", "cwd": CWD, **THE_FOUR}
    assert harness.thread_open_result["sandbox"] == "read-only"
    assert not [msg for msg in harness.channel.sent if msg.get("method") == "thread/start"]


def test_only_a_new_thread_is_marked_ephemeral_and_turn_fields_ride_every_turn() -> None:
    settings = CodexThreadSettings(permission_mode=ASK, ephemeral=True, turn={"effort": "low"})

    fresh = _assistant(settings)
    fresh.open()
    list(fresh.prompt("hi"))
    assert _params(fresh, "thread/start")["ephemeral"] is True
    assert _params(fresh, "turn/start") == {
        "threadId": "thr-1",
        "input": [{"type": "text", "text": "hi"}],
        "effort": "low",
    }

    resumed = _assistant(settings)
    resumed.session_id = "thr-9"
    resumed.open()
    assert "ephemeral" not in _params(resumed, "thread/resume")


# --- permission modes ---------------------------------------------------------------------

_MODES = [
    (ASK, {"approvalPolicy": "on-request", "sandbox": "read-only", "approvalsReviewer": "user"}),
    (AUTO, {"approvalPolicy": "on-request", "sandbox": "workspace-write", "approvalsReviewer": "auto_review"}),
    (FULL_ACCESS, {"approvalPolicy": "never", "sandbox": "danger-full-access"}),
    (OWN, {}),
]


def test_the_table_covers_every_mode() -> None:
    assert tuple(mode for mode, _ in _MODES) == PERMISSION_MODES


@pytest.mark.parametrize(("mode", "policy"), _MODES)
@pytest.mark.parametrize("resume", [False, True], ids=["start", "resume"])
def test_each_mode_sends_its_policy_on_start_and_on_resume(mode: str, policy: dict, resume: bool) -> None:
    harness = _assistant(CodexThreadSettings(permission_mode=mode))
    if resume:
        harness.session_id = "thr-9"
    harness.open()
    sent = _params(harness, "thread/resume" if resume else "thread/start")

    assert codex_permission_policy(mode) == policy
    assert {key: sent[key] for key in sent if key not in ("cwd", "threadId")} == policy


def test_an_unknown_mode_cannot_become_thread_settings() -> None:
    with pytest.raises(ValueError, match="unknown Codex permission mode 'yolo'"):
        CodexThreadSettings(permission_mode="yolo")


# --- the reply, as it is written ----------------------------------------------------------


def test_the_reply_streams_as_delta_events_then_arrives_whole() -> None:
    harness = _assistant(SETTINGS)
    harness.open()
    events = list(harness.prompt("hi"))

    assert [(event.kind, event.text) for event in events[1:-1]] == [
        (EventKind.AGENT_MESSAGE_DELTA, "你"),
        (EventKind.AGENT_MESSAGE_DELTA, "好"),
        (EventKind.AGENT_MESSAGE, "你好"),
    ]
    # One id on the pieces and on the finished reply, so a caller can swap one for the other.
    assert {event.data["item_id"] for event in events[1:-1]} == {"msg-1"}


# --- codex's question before a tool call --------------------------------------------------


@pytest.mark.parametrize(("decision", "action"), [(ALLOW_ONCE, "accept"), (DENY, "decline")])
def test_the_question_before_a_tool_call_goes_to_the_permission_callback(decision: str, action: str) -> None:
    seen: list[dict] = []

    def callback(request: dict) -> str:
        seen.append(request)
        return decision

    harness = _assistant(SETTINGS, ask=_TOOL_PROMPT, permission_callback=callback)
    harness.open()
    events = list(harness.prompt("save it"))

    assert len(seen) == 1
    assert (seen[0]["kind"], seen[0]["server"], seen[0]["input"]) == ("tool_approval", "apex-tools", {"title": "周报"})
    assert seen[0]["title"] == 'Allow the apex-tools MCP server to run tool "doc_file_write"?'
    assert [event.data["request"] for event in events if event.kind == EventKind.PERMISSION_REQUEST] == seen
    assert _answer(harness) == {"id": "ask-1", "result": {"action": action, "content": None, "_meta": None}}


def test_without_a_callback_the_tool_call_is_declined() -> None:
    harness = _assistant(SETTINGS, ask=_TOOL_PROMPT)
    harness.open()
    list(harness.prompt("save it"))
    assert _answer(harness)["result"]["action"] == "decline"


def test_a_servers_own_form_is_declined_without_asking_anyone() -> None:
    asked: list[dict] = []

    def callback(request: dict) -> str:
        asked.append(request)
        return ALLOW_ONCE

    harness = _assistant(SETTINGS, ask=_SERVER_FORM, permission_callback=callback)
    harness.open()
    events = list(harness.prompt("go"))

    assert asked == []
    assert EventKind.PERMISSION_REQUEST not in [event.kind for event in events]
    assert _answer(harness) == {"id": "ask-1", "result": {"action": "decline", "content": None, "_meta": None}}
