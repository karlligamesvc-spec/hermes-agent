"""hc-1309: Desktop's one thread runs on the model its assistant is set to.

In Desktop's single-thread product mode (hc-1014) each assistant has one conversation: the session titled
:data:`MAIN_THREAD_TITLE` (``MAIN_THREAD_TITLE`` in ``apps/desktop/src/store/main-thread.ts``; a test reads
both). Which model it talks to is the assistant's setting, not the conversation's: an APEX account chooses in
Settings › 模型 between 「APEX 模型（自动）」 and its own key (hc-1309), and that choice is written to the
profile's ``config.yaml``.

Upstream restores a resumed chat's OWN route instead: ``tui_gateway.agent_factory._stored_session_runtime_overrides``
reads the row's model, provider and base_url back and pins the session to them, and the per-turn config sync
(``model_switch._sync_agent_model_with_config``) leaves a pinned session alone. For the one thread that pin
is wrong. After switching to their own key, a user's APEX thread would go back to the relay on the next launch,
and every other assistant's thread would stay on the relay altogether, still drawing on the weekly credit the
switch was meant to stop using. Switching back would strand them on the user's key the same way.

Upstream already has the rule this thread needs. A canonical Bot Chat "follows the member profile's config"
(``_row_follows_profile``): resume does not pin it, so the per-turn sync adopts whatever the profile is set to
now. An explicit pick made inside such a chat (``config.set model … --session``, which the 「换更强的再答一次」
retry uses) records the profile model it diverged from (``composer_override_profile``) and survives resumes
until the profile's model changes. This seam makes the one thread such a row: ``_row_follows_profile`` also
answers True for it while the single-thread switch is on (``APEX_SINGLE_THREAD_ACTIVE=1``, see
``single_thread_prompt``) and developer mode is off (``result_delivery_prompt.developer_mode``).

What does not change: every other session (a Bot Chat already follows; any other chat keeps its own route), the
one thread in developer mode or with the switch off, cloud containers (they never set the switch), and the IM
gateway, which reads ``config.yaml`` per message anyway. The title is the thread's identity key (the Desktop
finds the thread by it); compression carries it to the new segment, and a numbered ``APEX 主线 #2`` that a
title collision could produce counts as the same thread.

The patch lands on ``tui_gateway.server``'s namespace only: every function split out of ``server.py``
(``agent_factory`` and ``methods_session`` included) is re-created against that namespace by
``tui_gateway.method_ctx.bind_module`` and looks ``_row_follows_profile`` up there at call time; the split
modules' own copies are never called (they lack server's globals). It is installed with
``post_import.when_imported`` once ``tui_gateway.server`` has finished importing, so plugin discovery never
imports it and ``bind_module`` never re-publishes the wrapper against server's globals.
"""

from __future__ import annotations

import logging
import re
from types import ModuleType
from typing import Any, Mapping

from apex_overlay import post_import
from apex_overlay.result_delivery_prompt import developer_mode
from apex_overlay.single_thread_prompt import switch_on

logger = logging.getLogger(__name__)

_MODULE = "tui_gateway.server"
_MARK = "_apex_main_thread_model"

MAIN_THREAD_TITLE = "APEX 主线"

_MAIN_THREAD_RE = re.compile(rf"{re.escape(MAIN_THREAD_TITLE)}(?: #\d+)?")


def is_main_thread_row(row: Mapping[str, Any] | None) -> bool:
    """Is this stored row (a segment of) an assistant's one thread?"""
    return bool(row) and bool(_MAIN_THREAD_RE.fullmatch(str(row.get("title") or "").strip()))


def follows_assistant(row: Mapping[str, Any] | None) -> bool:
    """Product mode's one thread follows its assistant's model setting; nothing else is decided here."""
    return switch_on() and not developer_mode() and is_main_thread_row(row)


def _wrap(original):
    def row_follows_profile(row):
        return original(row) or follows_assistant(row)

    row_follows_profile.__doc__ = original.__doc__
    setattr(row_follows_profile, _MARK, True)
    return row_follows_profile


def _install(module: ModuleType) -> bool:
    original = getattr(module, "_row_follows_profile", None)
    if original is None:
        return False
    if not getattr(original, _MARK, False):
        module._row_follows_profile = _wrap(original)
    return True


def apply() -> bool:
    return post_import.when_imported(_MODULE, _install)
