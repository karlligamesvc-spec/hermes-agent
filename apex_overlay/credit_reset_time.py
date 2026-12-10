"""hc-1347 the APEX weekly credit wall says when it lifts, on the error card.

The APEX relay refuses a used-up week with a 402 whose error object carries ``code:
weekly_credit_exhausted`` and ``resets_at`` (ISO-8601 in UTC: the next Monday 00:00 Beijing). The
engine already reads that field (``extract_api_error_context`` → ``reset_at``), but a 402 is a
billing verdict and two things drop it on the way to Desktop's card, traced on fork main ded15f7da3
with the relay's real body (failure_resets_at None, no resets_at in the descriptor):

* the non-retryable billing path (``nonretryable_client_error_result``) returns
  ``_billing_failure_result`` before ``_stamp_limit_reset`` runs, so the turn result has no
  ``failure_resets_at``;
* ``build_error_surface_from_result`` puts ``resets_at`` on a billing descriptor only for a Nous
  usage window, never on a plain billing one.

Two patches, display only:

* the non-retryable result, on the relay's weekly code only, gets ``failure_resets_at`` (epoch
  seconds) from the error body when that moment is still ahead. The chat text is left alone:
  upstream's "Limit resets at HH:mm" line is English and in the engine's own clock, and the relay's
  sentence already says Monday 00:00 Beijing;
* a billing descriptor carries the result's ``failure_resets_at`` as ``resets_at``, as every other
  limit's descriptor does, so the card shows it in the reader's own time.

What else reads ``failure_resets_at`` on such a result (hard rule 12, checked): the bot loop guard
holds a bot-to-bot conversation until the reset (a human message still releases it) instead of
indefinitely; a subagent stopped by the wall is ``AUTO_AT`` resumable, which acts only with
``delegation.auto_resume`` (opt-in, off by default, no Desktop switch); the chat rewording reads it
only for a usage window. Nothing is sent at the reset.

Patch points: ``agent.turn_api_error.nonretryable_client_error_result`` (the binding the retry loop
calls; ``agent.turn_recovery``'s own name is re-pointed for direct callers) and
``agent.error_surface.build_error_surface_from_result`` (callers import it at call time). Armed with
``post_import.when_imported``, so plugin discovery imports neither. Upstream files stay untouched.
"""

from __future__ import annotations

import functools
import logging
import sys
import time
from types import ModuleType
from typing import Any

from apex_overlay import post_import

logger = logging.getLogger(__name__)

# The relay's refusal code for a used-up week (apex-nodes `apexnodes_billing.weekly_credit.EXHAUSTED_CODE`).
WEEKLY_CREDIT_CODE = "weekly_credit_exhausted"
_RESULT_NAME = "nonretryable_client_error_result"
_SURFACE_NAME = "build_error_surface_from_result"
_MARK = "_apex_credit_reset_time"


def weekly_credit_resets_at(api_error: Any) -> float | None:
    """Epoch seconds when the APEX week turns over, from a refusal's body; None for any other error,
    or a moment already past."""
    from agent.agent_runtime_helpers import extract_api_error_context
    from agent.credential_pool_timestamps import _parse_absolute_timestamp

    context = extract_api_error_context(api_error)
    if context.get("reason") != WEEKLY_CREDIT_CODE:
        return None
    resets_at = _parse_absolute_timestamp(context.get("reset_at"))
    return resets_at if resets_at is not None and resets_at > time.time() else None


def _with_reset(result_fn):
    @functools.wraps(result_fn)
    def result_with_reset(agent: Any, api_error: Exception, *args: Any, **kwargs: Any) -> Any:
        result = result_fn(agent, api_error, *args, **kwargs)
        if not isinstance(result, dict) or result.get("failure_reason") != "billing" or result.get("failure_resets_at"):
            return result
        try:
            resets_at = weekly_credit_resets_at(api_error)
        except Exception:  # advisory only: never break the error path it rides on
            logger.debug("apex-overlay: weekly credit reset unreadable", exc_info=True)
            return result
        if resets_at is not None:
            result["failure_resets_at"] = resets_at
        return result

    setattr(result_with_reset, _MARK, True)
    return result_with_reset


def _install_result(module: ModuleType) -> bool:
    original = getattr(module, _RESULT_NAME, None)
    if not callable(original):
        logger.error("apex-overlay: %s has no %s to patch", module.__name__, _RESULT_NAME)
        return False
    if getattr(original, _MARK, False):
        return True
    patched = _with_reset(original)
    setattr(module, _RESULT_NAME, patched)
    recovery = sys.modules.get("agent.turn_recovery")
    if recovery is not None and getattr(recovery, _RESULT_NAME, None) is original:
        setattr(recovery, _RESULT_NAME, patched)
    return True


def _install_surface(module: ModuleType) -> bool:
    original = getattr(module, _SURFACE_NAME, None)
    if not callable(original):
        logger.error("apex-overlay: agent.error_surface has no %s to patch", _SURFACE_NAME)
        return False
    if getattr(original, _MARK, False):
        return True

    @functools.wraps(original)
    def surface_with_reset(result: Any, *args: Any, **kwargs: Any) -> Any:
        surface = original(result, *args, **kwargs)
        if not isinstance(surface, dict) or surface.get("layer") != "billing" or "resets_at" in surface:
            return surface
        resets_at = result.get("failure_resets_at") if isinstance(result, dict) else None
        if isinstance(resets_at, (int, float)) and not isinstance(resets_at, bool) and resets_at > 0:
            surface["resets_at"] = float(resets_at)
        return surface

    setattr(surface_with_reset, _MARK, True)
    setattr(module, _SURFACE_NAME, surface_with_reset)
    return True


def apply() -> bool:
    result = post_import.when_imported("agent.turn_api_error", _install_result)
    surface = post_import.when_imported("agent.error_surface", _install_surface)
    return result and surface
