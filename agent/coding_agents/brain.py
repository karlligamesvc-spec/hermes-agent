"""An assistant whose conversation another agent app runs ("this assistant's brain is Codex").

The app the user installed and signed in to runs the whole conversation on the
user's own account. APEX adds three things on the thread itself, the way Orca
(``stablyai/orca``) drives the same app: the assistant's identity and memory as
opening instructions, its APEX tools as a per-thread MCP server, and a permission
mode that brings the app's questions back to ``permission_callback``. Codex is the
only app wired so far.

**Off means nothing.** The product switch is ``APEX_APP_BRAIN_ACTIVE=1`` in the
engine's environment, the same shape as the other Desktop switches: Desktop's main
process settles a feature into the variable before the engine starts. Without it
:func:`brain_choice` answers ``None`` for every assistant, :func:`open_brain`
opens nothing, and the harness the ``/codex`` IM command and Desktop's
``run_once`` build is the one they built before: neither passes thread settings.

**Which assistant, which app.** One assistant is one profile. Its choice lives in
that profile's ``profile.yaml`` under ``ui_meta["apex-brain"]``::

    ui_meta:
      apex-brain:
        app: codex
        permission: ask          # ask | auto | full-access | own
        tools: [doc_file_write]  # APEX tools offered to the app, by name

Why there and not ``config.yaml``: ``profile.yaml`` already holds what Desktop
knows *about* an assistant (``ui_meta.apex``: its name and look), Desktop already
writes it through ``profiles.configure`` with a per-key revision check, and a key of
its own is not replaced when the name or look is saved. ``config.yaml`` is copied
when an assistant is created from another and is rewritten by Desktop's relay and
model heals, so a choice stored there would follow a copy and sit next to keys
other code rewrites. A missing or unknown ``permission`` means ``ask``, the
strictest mode; an unknown ``app`` means the assistant keeps the engine's own
model.

Not here: Desktop's screens, scheduled runs, the IM entries, writing memory back,
and a stored record of the conversation on the APEX side.
"""

from __future__ import annotations

import os
import re
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Mapping

from .apex_tools_mcp_server import ENV_TOOLS, SERVER_NAME
from .brain_preamble import build_brain_preamble
from .channel import LineChannel
from .codex_thread import ASK, PERMISSION_MODES, CodexThreadSettings
from .direct import CodexDirectHarness
from .harness import PermissionCallback
from .ledger import SpawnLedger
from .registry import get_spec

SWITCH_ENV = "APEX_APP_BRAIN_ACTIVE"
#: The ``profile.yaml`` ``ui_meta`` key that names an assistant's agent app.
META_KEY = "apex-brain"
CODEX = "codex"
#: Agent apps this engine can run an assistant's conversation on.
BRAIN_APPS: tuple[str, ...] = (CODEX,)

# The launch switches that decide which APEX tools exist (``HERMES_DESKTOP`` and every
# ``APEX_*_ACTIVE``). The tool server is started by the agent app with a bare environment, so
# it is handed the engine's own, or a tool the engine has would be missing there.
_SURFACE_ENV_RE = re.compile(r"^(?:HERMES_DESKTOP|APEX_[A-Z0-9_]+_ACTIVE)$")
_TOOL_NAME_RE = re.compile(r"^[A-Za-z0-9_.-]{1,64}$")


def switch_on() -> bool:
    """Running an assistant on another agent app is on for this engine."""
    return os.environ.get(SWITCH_ENV, "").strip() == "1"


@dataclass(frozen=True, slots=True)
class BrainChoice:
    """The agent app one assistant runs on, and how far it may go unasked."""

    app: str
    permission_mode: str = ASK
    tools: tuple[str, ...] = ()


def stored_choice(profile_home: str | Path) -> BrainChoice | None:
    """``ui_meta["apex-brain"]`` of the profile at ``profile_home``, or None when it names no app this engine drives."""
    import hermes_yaml as yaml

    path = Path(profile_home) / "profile.yaml"
    try:
        document = yaml.safe_load(path.read_text(encoding="utf-8-sig")) if path.is_file() else None
    except (OSError, UnicodeDecodeError, yaml.YAMLError):
        return None
    ui_meta = document.get("ui_meta") if isinstance(document, dict) else None
    entry = ui_meta.get(META_KEY) if isinstance(ui_meta, dict) else None
    if not isinstance(entry, dict) or entry.get("app") not in BRAIN_APPS:
        return None
    mode = entry.get("permission")
    tools = entry.get("tools") if isinstance(entry.get("tools"), list) else []
    return BrainChoice(
        app=entry["app"],
        permission_mode=mode if mode in PERMISSION_MODES else ASK,
        tools=tuple(dict.fromkeys(name for name in tools if isinstance(name, str) and _TOOL_NAME_RE.match(name))),
    )


def brain_choice(profile_home: str | Path) -> BrainChoice | None:
    """The agent app this assistant runs on, or None: the switch is off, or nothing usable is stored."""
    return stored_choice(profile_home) if switch_on() else None


def tool_server_entry(profile_home: str | Path, tool_names: tuple[str, ...]) -> dict[str, Any]:
    """The Codex ``mcp_servers`` entry that starts this assistant's APEX tool server.

    The shape of the engine's own ``hermes-tools`` entry
    (``hermes_cli/codex_runtime_plugin_migration.py``), given per thread instead of
    being written to ``~/.codex/config.toml``. The environment names the profile and
    the tools and carries the launch switches; it holds no key: the server reads the
    relay key from the profile's own config.
    """
    env = {key: value for key, value in os.environ.items() if _SURFACE_ENV_RE.match(key)}
    if os.environ.get("PYTHONPATH"):
        env["PYTHONPATH"] = os.environ["PYTHONPATH"]
    env.update({
        "HERMES_HOME": str(Path(profile_home)),
        ENV_TOOLS: ",".join(tool_names),
        "HERMES_QUIET": "1",
        "HERMES_REDACT_SECRETS": "true",
    })
    return {
        "command": sys.executable,
        # -P: codex starts this in the user's working directory, which must not shadow the engine's packages.
        "args": ["-P", "-m", "agent.coding_agents.apex_tools_mcp_server"],
        "env": env,
        # The engine's own entry gives the same room: an image or a voice-over takes a while.
        "startup_timeout_sec": 30.0,
        "tool_timeout_sec": 600.0,
    }


def codex_thread_settings(
    profile_home: str | Path,
    choice: BrainChoice,
    *,
    ephemeral: bool = False,
    turn: Mapping[str, Any] | None = None,
) -> CodexThreadSettings:
    """What this assistant's Codex thread is opened with, new or resumed."""
    config: dict[str, Any] = {}
    if choice.tools:
        # A dotted key sets this one server and leaves every other ``mcp_servers`` entry alone,
        # so the servers the user set up in their own Codex config load in this thread as usual
        # (Orca adds its tools the same way). The name is the one thing that can clash: a user
        # server called ``apex-tools`` would be replaced in this thread.
        config[f"mcp_servers.{SERVER_NAME}"] = tool_server_entry(profile_home, choice.tools)
    return CodexThreadSettings(
        permission_mode=choice.permission_mode,
        developer_instructions=build_brain_preamble(
            profile_home, tool_server=SERVER_NAME if choice.tools else None, tool_names=choice.tools
        ),
        config=config,
        ephemeral=ephemeral,
        turn=dict(turn or {}),
    )


def open_brain(
    profile_home: str | Path,
    cwd: str | os.PathLike[str] | None = None,
    *,
    permission_callback: PermissionCallback | None = None,
    resume_thread_id: str | None = None,
    ephemeral: bool = False,
    turn: Mapping[str, Any] | None = None,
    ledger: SpawnLedger | None = None,
    channel_factory: Callable[[], LineChannel] | None = None,
    turn_timeout: float = 900.0,
) -> CodexDirectHarness | None:
    """The harness that runs this assistant's conversation on its agent app, not yet opened.

    ``None`` when the switch is off or the assistant has no usable choice stored: the
    caller then runs the conversation on the engine's own model, as before.
    ``resume_thread_id`` continues a stored thread; the resume carries the same
    permission mode, instructions and tool server as a new thread.
    ``permission_callback`` answers what the app asks; without one every question
    is declined.
    """
    choice = brain_choice(profile_home)
    if choice is None:
        return None
    harness = CodexDirectHarness(
        get_spec(choice.app),
        cwd,
        ledger=ledger,
        permission_callback=permission_callback,
        channel_factory=channel_factory,
        turn_timeout=turn_timeout,
        thread_settings=codex_thread_settings(profile_home, choice, ephemeral=ephemeral, turn=turn),
    )
    if resume_thread_id:
        # The harness's own convention (hc-546): a preset id makes open() resume it.
        harness.session_id = resume_thread_id
    return harness
