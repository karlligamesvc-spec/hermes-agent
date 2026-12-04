"""hc-1322 「把这套做法学下来」: the Desktop entry and the engine agree on ``/learn``.

The product-mode entry (apps/desktop/src/app/single-thread/learn/learn-request.ts)
sends a bare ``/learn`` through slash.exec, and recognises the turn that starts
by the opening words of the prompt the engine builds (the engine stores that
prompt as the user's message, and Desktop shows 「把这套做法学下来」 in its place).
These tests read the two Desktop constants from the TypeScript source and pin
the engine side against them, so neither side can drift on its own.
"""

from __future__ import annotations

import re
import threading
import types
from pathlib import Path

import pytest

from agent.learn_prompt import build_learn_prompt

_LEARN_REQUEST_TS = (
    Path(__file__).resolve().parents[2] / "apps/desktop/src/app/single-thread/learn/learn-request.ts"
)


def _ts_const(name: str) -> str:
    """The value of ``export const <name> = '<value>'`` in learn-request.ts (exactly one)."""
    found = re.findall(rf"export const {name} = '([^']*)'", _LEARN_REQUEST_TS.read_text(encoding="utf-8"))
    assert len(found) == 1, f"{name}: expected one string constant in {_LEARN_REQUEST_TS}, found {found}"
    return found[0]


def test_desktop_constants_are_read_from_the_entry_source():
    # Landing check: the other tests compare against these, so they must be the real values.
    assert _ts_const("LEARN_THIS_CONVERSATION") == "/learn"
    assert _ts_const("LEARN_PROMPT_HEAD") == "[/learn] "


@pytest.mark.parametrize(
    "request_text",
    [
        "",  # the entry: learn from this conversation
        "   ",
        "the deploy flow, skip the dry run",  # typed `/learn <what>` gets the same bubble
    ],
)
def test_every_learn_prompt_starts_with_the_head_desktop_recognises(request_text):
    assert build_learn_prompt(request_text).startswith(_ts_const("LEARN_PROMPT_HEAD"))


def test_an_empty_request_learns_from_this_conversation():
    prompt = build_learn_prompt("")

    assert "the workflow we just went through in this conversation" in prompt


def test_slash_exec_turns_the_entry_command_into_a_send_of_the_conversation_prompt(monkeypatch):
    # The path Desktop takes: slash.exec with the entry's command, no argument.
    from hermes_cli import env_loader

    # Loading the gateway freezes the process's launch environment once; put it back afterwards so a
    # later test in the same interpreter can still set its own launch values.
    monkeypatch.setattr(env_loader, "_LAUNCH_ENVIRON", env_loader._LAUNCH_ENVIRON)
    from tui_gateway import server

    command = _ts_const("LEARN_THIS_CONVERSATION").lstrip("/")
    sid = "sid-hc1322-learn"
    server._sessions[sid] = {
        "agent": types.SimpleNamespace(),
        "attached_images": [],
        "cols": 80,
        "history": [],
        "history_lock": threading.Lock(),
        "history_version": 0,
        "image_counter": 0,
        "running": False,
        "session_key": "session-key",
        "show_reasoning": False,
        "slash_worker": None,
        "tool_progress_mode": "all",
    }
    try:
        res = server._methods["slash.exec"]("r", {"command": command, "session_id": sid})
    finally:
        server._sessions.pop(sid, None)

    assert res.get("result") == {"message": build_learn_prompt(""), "type": "send"}, res
