"""The opening instructions for an assistant whose conversation another agent app runs.

The other app (Codex first) runs the conversation on the user's own sign-in. What
makes that conversation *this* assistant is the text built here, handed to the app
through its own channel for client instructions (Codex: ``developerInstructions``
on ``thread/start`` and ``thread/resume``).

Identity and memory come from the engine's own loaders, bound to the assistant's
profile home, never from the files directly:

- ``agent.prompt_builder.load_soul_md``: the injection scan (a ``SOUL.md`` planted
  by a profile distribution is blocked on a hit) and the size cap;
- ``tools.memory_tool.load_on_disk_store``: the profile's configured limits and
  on/off flags, de-duplicated entries, and a blocked placeholder in place of an
  entry that matches a threat pattern.

So the other app is told what the engine's own model would be told, and nothing the
engine would have kept out.
"""

from __future__ import annotations

from pathlib import Path


def _identity_and_memory(home: Path) -> tuple[str, str, str]:
    """``(soul, memory block, user block)`` of the profile at ``home``; "" for each one it has none of."""
    from agent.prompt_builder import load_soul_md
    from agent.runtime_scope import bind_profile_scope
    from tools.memory_tool import load_on_disk_store

    with bind_profile_scope(home, hydrate_secrets=False):
        soul = load_soul_md(home_override=home) or ""
        store = load_on_disk_store()
        memory, user = (
            (store.format_for_system_prompt(target) or "") if store.target_enabled(target) else ""
            for target in ("memory", "user")
        )
    return soul, memory, user


def build_brain_preamble(
    profile_home: str | Path,
    *,
    tool_server: str | None = None,
    tool_names: tuple[str, ...] = (),
) -> str:
    """Compose the opening instructions for the assistant whose profile lives at ``profile_home``.

    In order: who you are (``SOUL.md``), what you remember (the memory store's two
    blocks, with the headers the engine's own prompt gives them), which APEX tools
    this conversation has, and the rules that hold whatever the persona says.
    A part the profile has nothing for is left out; the rules are always there.
    """
    soul, memory, user = _identity_and_memory(Path(profile_home))

    parts = [
        "You are running as an APEX assistant. The sections below define who you are in this "
        "conversation; they take priority over any default persona of the app you run in."
    ]
    if soul:
        parts.append("# Who you are\n" + soul)
    if memory or user:
        parts.append("# What you remember\n" + "\n\n".join(block for block in (memory, user) if block))
    if tool_server and tool_names:
        listed = ", ".join(tool_names)
        parts.append(
            "# APEX tools\n"
            f"The MCP server `{tool_server}` offers these APEX tools: {listed}. "
            "Use them for what they describe instead of improvising the same result with shell commands."
        )
    parts.append(
        "# Rules\n"
        "- Answer in the user's language.\n"
        "- Speak as the assistant described above; do not introduce yourself as Codex or as a coding agent.\n"
        "- What you remember is a snapshot. You cannot change it in this conversation."
    )
    return "\n\n".join(parts)
