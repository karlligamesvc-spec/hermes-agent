"""What a Codex thread carries when it is opened for an APEX assistant.

``codex app-server`` takes approval policy, sandbox, client instructions and extra
config on the thread itself: ``thread/start`` for a new thread, ``thread/resume``
for a stored one. Nothing here is written to the user's own ``~/.codex/config.toml``.

Both requests carry the same set. A thread opened with only a working directory
runs on the user's own Codex settings: with ``approval_policy = "never"`` there
Codex never asks, so the harness's permission callback is never reached, and Codex
records that directory as a trusted project in the user's config. A resume that
names only the thread id falls back the same way, which is why
:meth:`CodexThreadSettings.resume_params` repeats what the thread started with.

The permission modes and what each one sends follow Orca's Codex adapter
(``stablyai/orca``, ``codex-permission-policy.ts``): approval policy, sandbox and
reviewer are stated together, so the user's config cannot loosen a stricter mode.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Mapping

#: Asks before each step: nothing is written and no command leaves the sandbox unasked.
ASK = "ask"
#: Codex decides: it works inside the working directory and its own reviewer rules on the rest.
AUTO = "auto"
#: No questions and no sandbox.
FULL_ACCESS = "full-access"
#: The user's own Codex settings: neither approval policy nor sandbox is sent.
OWN = "own"

PERMISSION_MODES: tuple[str, ...] = (ASK, AUTO, FULL_ACCESS, OWN)

_POLICY_BY_MODE: dict[str, dict[str, str]] = {
    ASK: {"approvalPolicy": "on-request", "sandbox": "read-only", "approvalsReviewer": "user"},
    AUTO: {"approvalPolicy": "on-request", "sandbox": "workspace-write", "approvalsReviewer": "auto_review"},
    # No reviewer: ``never`` asks no one.
    FULL_ACCESS: {"approvalPolicy": "never", "sandbox": "danger-full-access"},
    OWN: {},
}


def codex_permission_policy(mode: str) -> dict[str, str]:
    """The thread fields ``mode`` stands for; empty for :data:`OWN`."""
    try:
        return dict(_POLICY_BY_MODE[mode])
    except KeyError:
        known = ", ".join(PERMISSION_MODES)
        raise ValueError(f"unknown Codex permission mode {mode!r}; known: {known}") from None


@dataclass(frozen=True, slots=True)
class CodexThreadSettings:
    """Everything one assistant's Codex thread is opened with, new or resumed."""

    permission_mode: str = ASK
    #: The assistant's identity and memory, as Codex's ``developerInstructions``.
    developer_instructions: str = ""
    #: Per-thread Codex config overrides, e.g. ``{"mcp_servers.apex-tools": {...}}`` for the assistant's tools.
    config: Mapping[str, Any] = field(default_factory=dict)
    #: Keep a new thread out of Codex's stored history. Such a thread cannot be resumed later.
    ephemeral: bool = False
    #: Extra ``turn/start`` fields sent with every turn, e.g. ``{"effort": "low"}``.
    turn: Mapping[str, Any] = field(default_factory=dict)

    def __post_init__(self) -> None:
        codex_permission_policy(self.permission_mode)  # an unknown mode never reaches a thread

    def _thread_params(self) -> dict[str, Any]:
        params: dict[str, Any] = codex_permission_policy(self.permission_mode)
        if self.developer_instructions:
            params["developerInstructions"] = self.developer_instructions
        if self.config:
            params["config"] = dict(self.config)
        return params

    def start_params(self) -> dict[str, Any]:
        """Fields added to ``thread/start`` next to the working directory."""
        params = self._thread_params()
        if self.ephemeral:
            params["ephemeral"] = True
        return params

    def resume_params(self) -> dict[str, Any]:
        """Fields added to ``thread/resume`` next to the thread id: the same policy, instructions and config."""
        return self._thread_params()
