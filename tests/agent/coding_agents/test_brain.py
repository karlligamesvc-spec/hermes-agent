"""An assistant whose brain is Codex: the switch, the choice stored per assistant, and the
thread ``open_brain`` builds from them. With the switch off nothing is opened, and the
harness the existing callers build stays the plain one whatever is stored."""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

from agent.coding_agents import ScriptedLineChannel, harness_for
from agent.coding_agents import brain
from agent.coding_agents.codex_thread import ASK, AUTO, FULL_ACCESS, OWN

CWD = str(Path("/").resolve())


def _codex(msg: dict) -> list[dict]:
    method = msg.get("method")
    if method == "initialize":
        return [{"id": msg["id"], "result": {}}]
    if method == "thread/start":
        return [{"id": msg["id"], "result": {"thread": {"id": "thr-1"}}}]
    if method == "thread/resume":
        return [{"id": msg["id"], "result": {"thread": {"id": msg["params"]["threadId"]}}}]
    if method == "turn/start":
        return [
            {"id": msg["id"], "result": {}},
            {"method": "turn/completed", "params": {"turn": {"id": "turn-1", "status": "completed"}}},
        ]
    return []


def _channel() -> ScriptedLineChannel:
    return ScriptedLineChannel(_codex)


def _params(harness, method: str) -> dict:
    return next(msg for msg in harness.channel.sent if msg.get("method") == method)["params"]


def _assistant(tmp_path: Path, entry: object = None, *, soul: str = "你叫「岚」。\n", memory: str = "") -> Path:
    """A profile home with a name, optional memory, and ``entry`` stored as its brain choice."""
    import hermes_yaml as yaml

    home = tmp_path / "assistant"
    (home / "memories").mkdir(parents=True)
    (home / "SOUL.md").write_text(soul, encoding="utf-8")
    if memory:
        (home / "memories" / "MEMORY.md").write_text(memory, encoding="utf-8")
    if entry is not None:
        document = {"ui_meta": {"apex": {"name": "岚"}, brain.META_KEY: entry}}
        (home / "profile.yaml").write_text(yaml.safe_dump(document, allow_unicode=True), encoding="utf-8")
    return home


@pytest.fixture
def switch(monkeypatch):
    monkeypatch.setenv(brain.SWITCH_ENV, "1")


CODEX_ASK = {"app": "codex", "permission": "ask", "tools": ["doc_file_write"]}


# --- the switch ---------------------------------------------------------------------------


@pytest.mark.parametrize("value", [None, "", "0", "true", "on"])
def test_without_the_switch_no_assistant_has_a_brain_app(tmp_path, monkeypatch, value) -> None:
    if value is None:
        monkeypatch.delenv(brain.SWITCH_ENV, raising=False)
    else:
        monkeypatch.setenv(brain.SWITCH_ENV, value)
    home = _assistant(tmp_path, CODEX_ASK)

    assert brain.stored_choice(home) is not None  # the choice is there; only the switch is missing
    assert brain.brain_choice(home) is None
    assert brain.open_brain(home, "/", channel_factory=_channel) is None


def test_the_existing_callers_harness_stays_plain_even_with_the_switch_on(tmp_path, switch) -> None:
    """``/codex`` and ``run_once`` build through ``harness_for``: no stored choice reaches it."""
    _assistant(tmp_path, CODEX_ASK)
    harness = harness_for("codex", "/", channel_factory=_channel)
    harness.open()
    assert _params(harness, "thread/start") == {"cwd": CWD}


# --- the stored choice --------------------------------------------------------------------


@pytest.mark.parametrize(
    ("entry", "expected"),
    [
        (CODEX_ASK, brain.BrainChoice("codex", ASK, ("doc_file_write",))),
        ({"app": "codex", "permission": "auto"}, brain.BrainChoice("codex", AUTO, ())),
        ({"app": "codex", "permission": "full-access"}, brain.BrainChoice("codex", FULL_ACCESS, ())),
        ({"app": "codex", "permission": "own"}, brain.BrainChoice("codex", OWN, ())),
        # No mode, or one this engine does not know: the strictest.
        ({"app": "codex"}, brain.BrainChoice("codex", ASK, ())),
        ({"app": "codex", "permission": "yolo"}, brain.BrainChoice("codex", ASK, ())),
        ({"app": "codex", "permission": True}, brain.BrainChoice("codex", ASK, ())),
        # Tool names: strings that look like names, each once, in order.
        (
            {"app": "codex", "tools": ["b_tool", "a_tool", "b_tool", 7, "rm -rf /", ""]},
            brain.BrainChoice("codex", ASK, ("b_tool", "a_tool")),
        ),
        ({"app": "codex", "tools": "doc_file_write"}, brain.BrainChoice("codex", ASK, ())),
        # An app this engine cannot run a conversation on, or no usable entry: the engine's own model.
        ({"app": "claude"}, None),
        ({"app": ["codex"]}, None),
        ({}, None),
        ("codex", None),
        (None, None),
    ],
)
def test_the_stored_choice(tmp_path, switch, entry, expected) -> None:
    home = _assistant(tmp_path, entry)
    assert brain.brain_choice(home) == expected


def test_an_unreadable_profile_file_means_no_choice(tmp_path, switch) -> None:
    home = _assistant(tmp_path)
    (home / "profile.yaml").write_text("ui_meta: [unclosed\n", encoding="utf-8")
    assert brain.brain_choice(home) is None
    assert brain.open_brain(home, "/", channel_factory=_channel) is None


# --- the thread open_brain builds ---------------------------------------------------------


def test_a_new_thread_carries_the_mode_the_assistant_and_its_tool_server(tmp_path, switch) -> None:
    home = _assistant(tmp_path, CODEX_ASK, memory="用户的猫叫「芝麻」。\n")
    harness = brain.open_brain(home, "/", channel_factory=_channel)
    assert harness.open() == "thr-1"
    sent = _params(harness, "thread/start")

    assert sent["cwd"] == CWD
    assert (sent["approvalPolicy"], sent["sandbox"], sent["approvalsReviewer"]) == ("on-request", "read-only", "user")
    assert "你叫「岚」。" in sent["developerInstructions"] and "用户的猫叫「芝麻」。" in sent["developerInstructions"]
    assert "`apex-tools`" in sent["developerInstructions"] and "doc_file_write" in sent["developerInstructions"]
    # Only this one server is set, so the user's own Codex servers stay in the thread.
    assert list(sent["config"]) == ["mcp_servers.apex-tools"]
    server = sent["config"]["mcp_servers.apex-tools"]
    assert server["command"] == sys.executable
    assert server["args"] == ["-P", "-m", "agent.coding_agents.apex_tools_mcp_server"]
    assert server["env"]["HERMES_HOME"] == str(home)
    assert server["env"]["APEX_BRAIN_TOOLS"] == "doc_file_write"
    assert (server["startup_timeout_sec"], server["tool_timeout_sec"]) == (30.0, 600.0)
    assert "ephemeral" not in sent


def test_a_stored_thread_is_resumed_with_everything_a_new_one_gets(tmp_path, switch) -> None:
    home = _assistant(tmp_path, CODEX_ASK, memory="用户的猫叫「芝麻」。\n")

    fresh = brain.open_brain(home, "/", channel_factory=_channel)
    fresh.open()
    resumed = brain.open_brain(home, "/", channel_factory=_channel, resume_thread_id="thr-9")
    assert resumed.open() == "thr-9"

    started, again = _params(fresh, "thread/start"), _params(resumed, "thread/resume")
    assert again.pop("threadId") == "thr-9"
    assert again == started
    assert {"approvalPolicy", "sandbox", "developerInstructions", "config"} <= set(again)
    assert not [msg for msg in resumed.channel.sent if msg.get("method") == "thread/start"]


def test_own_settings_sends_neither_policy_nor_sandbox(tmp_path, switch) -> None:
    home = _assistant(tmp_path, {"app": "codex", "permission": "own"})
    harness = brain.open_brain(home, "/", channel_factory=_channel)
    harness.open()
    sent = _params(harness, "thread/start")
    assert not {"approvalPolicy", "sandbox", "approvalsReviewer"} & set(sent)
    assert "你叫「岚」。" in sent["developerInstructions"]


def test_no_tools_means_no_tool_server_and_no_tools_section(tmp_path, switch) -> None:
    home = _assistant(tmp_path, {"app": "codex"})
    harness = brain.open_brain(home, "/", channel_factory=_channel)
    harness.open()
    sent = _params(harness, "thread/start")
    assert "config" not in sent
    assert "APEX tools" not in sent["developerInstructions"]


def test_an_ephemeral_thread_and_turn_fields_are_the_callers_to_ask_for(tmp_path, switch) -> None:
    home = _assistant(tmp_path, {"app": "codex"})
    harness = brain.open_brain(home, "/", channel_factory=_channel, ephemeral=True, turn={"effort": "low"})
    harness.open()
    list(harness.prompt("hi"))
    assert _params(harness, "thread/start")["ephemeral"] is True
    assert _params(harness, "turn/start")["effort"] == "low"


# --- the tool server's environment --------------------------------------------------------


def test_the_tool_server_gets_the_launch_switches_and_no_key(tmp_path, monkeypatch) -> None:
    for name, value in {
        "HERMES_DESKTOP": "1",
        "APEX_SINGLE_THREAD_ACTIVE": "1",
        "APEX_JIANYING_ACTIVE": "1",
        "PYTHONPATH": "/src",
        "HERMES_HOME": "/another/profile",
        "OPENAI_API_KEY": "sk-not-for-the-thread",
        "APEX_RELAY_KEY": "not-for-the-thread",
        "FEISHU_APP_SECRET": "not-for-the-thread",
    }.items():
        monkeypatch.setenv(name, value)
    monkeypatch.delenv("APEX_MULTI_BOT_ACTIVE", raising=False)
    home = tmp_path / "assistant"

    entry = brain.tool_server_entry(home, ("doc_file_write", "xlsx_file_write"))

    assert entry["env"] == {
        "HERMES_DESKTOP": "1",
        "APEX_SINGLE_THREAD_ACTIVE": "1",
        "APEX_JIANYING_ACTIVE": "1",
        "PYTHONPATH": "/src",
        "HERMES_HOME": str(home),  # this assistant's, not the engine's ambient one
        "APEX_BRAIN_TOOLS": "doc_file_write,xlsx_file_write",
        "HERMES_QUIET": "1",
        "HERMES_REDACT_SECRETS": "true",
    }
