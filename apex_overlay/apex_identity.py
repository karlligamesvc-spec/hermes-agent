"""hc-1103 身份和版本说 APEX 的话: who the engine says it is and which version it reports, on APEX surfaces.

hc-1095 made Desktop's single-thread mode answer version questions with the APEX version and replaced
the engine's "You run on Hermes Agent (by Nous Research)" help line there. These exits still spoke as the
open-source engine:

* ``DEFAULT_AGENT_IDENTITY`` ("You are Hermes Agent, built by Nous Research. Be direct: ..."): the
  identity of every prompt that has no SOUL.md, which is every subagent, the background skill curator and
  a session whose SOUL.md is blank. Its first sentence becomes APEX's, the one Desktop's own SOUL.md
  starts with (apps/desktop/shared/apex-default-soul.ts); the behavior rules after it stay upstream's
  word for word;
* the help line in a cloud container's prompt (Desktop's single-thread mode already has hc-1095's APEX
  line; the cloud gets the same one);
* ``/version`` in IM, from the Desktop-hosted gateway and the cloud gateway (``hermes_cli.slash_exec``);
* ``/version`` typed in Desktop and ``hermes --version`` run by the agent's own terminal commands: both
  print through ``hermes_cli._startup_fast.print_fast_version_info``, which asks
  :func:`desktop_version_reply` first (hooked in place: ``hermes --version`` prints before any plugin
  loads);
* the realtime voice persona ("You are Hermes, a calm and friendly voice assistant") every live engine sends
  (GPT-Live, Grok Voice, Gemini Live, ElevenLabs Realtime), with the hand-off guidance and tool descriptions
  the function-calling engines add: speech/voice/live_policy.py, hooked in place (the web server that starts
  a voice session never loads plugins). The tool names stay upstream's: the model calls them by name.

Two surfaces say APEX. Desktop's single-thread mode (``APEX_SINGLE_THREAD_ACTIVE=1``, settled by Desktop's
main process before the engine starts and inherited by its IM gateway, slash worker, web server and the
agent's terminal commands) gets all of the above; ``/version`` there reads Desktop's version mirror
(apex_overlay/desktop_version.py). A cloud container (``HERMES_MANAGED_RUNTIME=1``, set in the image) gets
the identity, the help line and an IM ``/version`` naming its 运行版本 and where to change it; its
``hermes --version`` stays the engine's own, because only operators can run it there (hosted agents have no
terminal tool). Anywhere else (Desktop with single-thread mode off, a plain engine) nothing is patched and
every exit reads byte for byte as upstream's (tests/apex_overlay/__identity__/hc1103).

The identity a session reads from SOUL.md is not this seam's: Desktop's main process swaps an untouched
upstream SOUL.md for APEX's (hc-1042), and apex-nodes writes the cloud one.
"""

from __future__ import annotations

import logging
import os
import re
from typing import Any, Callable, Optional

from apex_overlay import desktop_version, post_import
from apex_overlay.single_thread_prompt import switch_on

logger = logging.getLogger(__name__)

DESKTOP = "desktop"
CLOUD = "cloud"
MANAGED_ENV = "HERMES_MANAGED_RUNTIME"
_TRUE_ENV = frozenset({"1", "true", "yes", "on"})

UPSTREAM_IDENTITY = "You are Hermes Agent, built by Nous Research."
# The first sentence of APEX Desktop's own SOUL.md.
APEX_IDENTITY = "You are APEX, an intelligent AI assistant from ApexNodes HK."

DESKTOP_VERSION_UNKNOWN = "APEX 的版本号这边读不到；可以到 设置 › 个性化 看版本号，点「立即检查」看有没有新版。"
CLOUD_VERSION = (
    "APEX 云端助手 · 运行版本 {release}\n"
    "运行版本由 APEX 平台管理，不需要你自己升级；想换版本，登录 apex-nodes.com，在「我的 AI 助手」里点开这个助手，"
    "到「运行版本」里选。"
)
CLOUD_VERSION_NO_RELEASE = (
    "APEX 云端助手\n"
    "运行版本由 APEX 平台管理，不需要你自己升级；想看或换版本，登录 apex-nodes.com，在「我的 AI 助手」里点开这个助手，"
    "到「运行版本」里看。"
)

# (upstream words, APEX words) in each live voice text the model reads, keyed by the text: the persona every
# live engine sends, the hand-off guidance and tool descriptions of the engines that delegate by function call
# (speech/voice/live_policy.py), and ElevenLabs' result line (speech/voice/elevenlabs_live.py). Each pair must
# occur exactly once in its text and no other "Hermes" may be left, or the text keeps upstream's words. The
# tool names (ask_hermes, steer_hermes, cancel_hermes) are what the model calls and stay as they are.
VOICE_RENAMES: dict[str, tuple[tuple[str, str], ...]] = {
    "persona": (
        ("You are Hermes, a calm and friendly voice assistant.", "You are APEX, a calm and friendly voice assistant."),
        ("hand a request to Hermes, only once", "hand a request to APEX, only once"),
        ("To the user you and Hermes are one assistant.", "To the user you and APEX are one assistant."),
        ("Never mention Hermes as someone else", "Never mention APEX as someone else"),
        ('"Hermes corrected it"', '"APEX corrected it"'),
        ("You are the voice of Hermes, a full AI agent on the user's machine. Hermes can run commands",
         "You are the voice of APEX, a full AI agent on the user's machine. APEX can run commands"),
        ("Hand every question and request to Hermes:", "Hand every question and request to APEX:"),
        ("(including results Hermes already gave)", "(including results APEX already gave)"),
        ("even when you know it: Hermes answers it. Starting, changing or stopping work Hermes is doing",
         "even when you know it: APEX answers it. Starting, changing or stopping work APEX is doing"),
        ("hand the change to Hermes.", "hand the change to APEX."),
        ("While Hermes works:\n- When you hand Hermes a task", "While APEX works:\n- When you hand APEX a task"),
        ("a promise only Hermes can keep: never say it without handing the request to Hermes in",
         "a promise only APEX can keep: never say it without handing the request to APEX in"),
        ("A side question goes to Hermes with the running task", "A side question goes to APEX with the running task"),
        ('find that out too." Hermes answers it.', 'find that out too." APEX answers it.'),
        ("Never hand a status question to Hermes.", "Never hand a status question to APEX."),
        ("Result policy: Hermes writes its result", "Result policy: APEX writes its result"),
        ('"Okay" or "Hermes says"', '"Okay" or "APEX says"'),
    ),
    "tool_guidance": (
        ("the delegation policy sends to Hermes,", "the delegation policy sends to APEX,"),
        ("While Hermes is already working, call no tool", "While APEX is already working, call no tool"),
        ("to change the task Hermes is already working on", "to change the task APEX is already working on"),
    ),
    "ask_hermes": (
        ("request to Hermes, the full agent with tools", "request to APEX, the full agent with tools"),
        ("Returns at once; Hermes works in the background.", "Returns at once; APEX works in the background."),
    ),
    "steer_hermes": (("the task Hermes is already working on", "the task APEX is already working on"),),
    "cancel_hermes": (("Stop the task Hermes is working on", "Stop the task APEX is working on"),),
    "elevenlabs_result_delivery": (("context from Hermes, not the user's words", "context from APEX, not the user's words"),),
}
_UPSTREAM_NAME = re.compile(r"\bHermes\b")

_IDENTITY_MODULE = "agent.system_prompt"
_SLASH_MODULE = "hermes_cli.slash_exec"
_MARK = "_apex_identity_version"


def managed_runtime() -> bool:
    return os.environ.get(MANAGED_ENV, "").strip().lower() in _TRUE_ENV


def surface() -> Optional[str]:
    """``"desktop"`` in Desktop's single-thread mode, ``"cloud"`` in a hosted container, else None."""
    if switch_on():
        return DESKTOP
    return CLOUD if managed_runtime() else None


def desktop_version_reply() -> Optional[str]:
    """What ``/version`` and ``hermes --version`` print in Desktop's single-thread mode; None elsewhere."""
    if not switch_on():
        return None
    state = desktop_version.read_state()
    if state is None:
        return DESKTOP_VERSION_UNKNOWN
    return f"{desktop_version.version_line(state)}\n更新：{desktop_version.update_sentence(state)}"


def cloud_version_reply() -> Optional[str]:
    """What IM ``/version`` says in a hosted container; None elsewhere."""
    if not managed_runtime():
        return None
    try:
        from hermes_cli import __release_date__ as release
    except ImportError:
        release = None
    return CLOUD_VERSION.format(release=release) if isinstance(release, str) and release else CLOUD_VERSION_NO_RELEASE


def version_reply() -> Optional[str]:
    return desktop_version_reply() or cloud_version_reply()


def apex_voice_text(part: str, text: str) -> str:
    """The live voice ``part`` (a :data:`VOICE_RENAMES` key) with APEX's name in Desktop's single-thread mode;
    ``text`` elsewhere, and wherever upstream reworded a line this table renames."""
    if not switch_on():
        return text
    renames = VOICE_RENAMES.get(part, ())
    if any(text.count(old) != 1 for old, _ in renames):
        logger.error("apex-overlay: the voice %s's Hermes lines moved; it keeps upstream's name", part)
        return text
    renamed = text
    for old, new in renames:
        renamed = renamed.replace(old, new)
    if _UPSTREAM_NAME.search(renamed):
        logger.error("apex-overlay: the voice %s names Hermes in a line with no rename; it keeps upstream's name", part)
        return text
    return renamed


def apex_live_persona(persona: str) -> str:
    """The realtime voice persona with APEX's name in Desktop's single-thread mode; ``persona`` elsewhere."""
    return apex_voice_text("persona", persona)


def _install_identity(module: Any) -> bool:
    current = getattr(module, "DEFAULT_AGENT_IDENTITY", None)
    if isinstance(current, str) and current.startswith(APEX_IDENTITY):
        return True
    if not isinstance(current, str) or current.count(UPSTREAM_IDENTITY) != 1:
        logger.error("apex-overlay: %s.DEFAULT_AGENT_IDENTITY no longer names Hermes Agent once; it stays", _IDENTITY_MODULE)
        return False
    module.DEFAULT_AGENT_IDENTITY = current.replace(UPSTREAM_IDENTITY, APEX_IDENTITY)
    return True


def _install_version_command(module: Any) -> bool:
    executors = getattr(module, "EXECUTORS", None)
    upstream: Optional[Callable] = executors.get("version") if isinstance(executors, dict) else None
    reply_type = getattr(module, "CommandReply", None)
    if not callable(upstream) or reply_type is None:
        logger.error("apex-overlay: %s has no version executor; /version keeps the engine's banner", _SLASH_MODULE)
        return False
    if getattr(upstream, _MARK, False):
        return True

    def version(ctx: Any) -> Any:
        text = version_reply()
        return reply_type(text) if text else upstream(ctx)

    setattr(version, _MARK, True)
    executors["version"] = version
    return True


def apply() -> bool:
    """Patch the identity, the cloud help line and IM ``/version``, only on an APEX surface.

    Both switches are settled before the engine starts, so off an APEX surface nothing is patched.
    """
    where = surface()
    if where is None:
        return True
    # Never imported here: plugin discovery may run while these modules are still importing.
    ok = post_import.when_imported(_IDENTITY_MODULE, _install_identity)
    if where == CLOUD:
        ok = post_import.when_imported(_IDENTITY_MODULE, desktop_version.install_help_guidance) and ok
    return post_import.when_imported(_SLASH_MODULE, _install_version_command) and ok
