"""hc-1373: card numbers in what the assistant writes into memory or skills become placeholders.

A ``pre_tool_call`` hook that returns ``{"action": "modify", "args": {...}}`` with the card numbers
(and the expiry dates and security codes that go with them) replaced by ``card_redaction`` (the same
file, byte for byte, as the server's ``app/services/card_redaction.py``). Both engines apply a modify
before the tool runs; its keys are merged over the call's arguments.

Which calls: ``memory`` (also each ``operations`` entry of a batch), APEX Desktop's ``apex_memory``,
the cloud IM ``memory_ledger``, ``skill_manage`` (also its ``operations``), and ``write_file`` /
``patch`` whose path is under ``skills/`` or ``memories/``. Which fields: only new text (``content``,
``new_string``, ``file_content``, ``new_text``, and the ``+`` lines of a V4A ``patch`` for a file under
those trees). ``old_text`` / ``old_string`` stay as they are: they must match what is already stored.

What a code-running tool writes into ``memories/`` is checked after the call by ``exec_writes``
(hc-1195): a new line with a card number is undone. ``HONESTY_GUARDS_DISABLE=1`` turns this off with
the plugin's other guards.
"""

from __future__ import annotations

import importlib.util
import re
from pathlib import Path
from typing import Any, Callable

WRITE_TOOLS = frozenset({"memory", "apex_memory", "memory_ledger", "skill_manage"})
FILE_TOOLS = frozenset({"write_file", "patch"})
TEXT_KEYS = ("content", "new_string", "file_content", "new_text")
_DURABLE_PATH = re.compile(r"(?:^|[\\/])(?:skills|memories)[\\/]")
_V4A_FILE = re.compile(r"^\*\*\* (?:Add|Update) File: (.+?)\s*$")
_V4A_SECTION = re.compile(r"^\*\*\* ")


def _sibling(name: str):
    spec = importlib.util.spec_from_file_location(f"{__name__}_{name}", Path(__file__).with_name(f"{name}.py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


card_redaction = _sibling("card_redaction")
redact_card_data = card_redaction.redact_card_data


def _redact_v4a(patch: str) -> str:
    """The ``+`` lines of the sections that add to or update a file under skills/ or memories/."""
    durable = False
    out = []
    for line in patch.split("\n"):
        if _V4A_SECTION.match(line):
            match = _V4A_FILE.match(line)
            durable = bool(match and _DURABLE_PATH.search(match.group(1)))
        elif durable and line.startswith("+"):
            line = "+" + redact_card_data(line[1:])
        out.append(line)
    return "\n".join(out)


def _redact_fields(item: dict) -> dict:
    """The new-text fields of one call (or one batch operation) whose text changes."""
    return {
        key: redacted
        for key in TEXT_KEYS
        if isinstance(item.get(key), str) and (redacted := redact_card_data(item[key])) != item[key]
    }


def redacted_args(tool_name: str, args: dict) -> dict:
    """The argument keys to replace (merged over ``args``); empty when nothing changes."""
    if tool_name in FILE_TOOLS:
        if isinstance(args.get("patch"), str):
            redacted = _redact_v4a(args["patch"])
            return {"patch": redacted} if redacted != args["patch"] else {}
        if not _DURABLE_PATH.search(str(args.get("path") or args.get("file_path") or "")):
            return {}
    elif tool_name not in WRITE_TOOLS:
        return {}
    changes = _redact_fields(args)
    operations = args.get("operations")
    if isinstance(operations, list):
        redacted_ops = [{**op, **_redact_fields(op)} if isinstance(op, dict) else op for op in operations]
        if redacted_ops != operations:
            changes["operations"] = redacted_ops
    return changes


def register(ctx: Any, disabled: Callable[[], bool]) -> Callable[..., dict | None]:
    def on_pre_tool_call(tool_name: str = "", args: Any = None, **_: Any) -> dict | None:
        if not isinstance(args, dict) or disabled():
            return None
        changes = redacted_args(tool_name, args)
        return {"action": "modify", "args": changes} if changes else None

    ctx.register_hook("pre_tool_call", on_pre_tool_call)
    return on_pre_tool_call
