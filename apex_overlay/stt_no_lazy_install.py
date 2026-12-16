"""hc-401 (was patch_native_agent_stt.py / hc-254) — disable faster-whisper
lazy-install on the *managed* runtime, as a zero-in-place overlay seam.

What this replaces
==================
``_try_lazy_install_stt()`` (defined in ``speech/transcription/local.py``) lazy-installs
``faster_whisper`` on first use (via ``pm.ensure_import("stt-whisper")``). Both of its
callers, ``speech/transcription/transcriber.py:_transcribe_local`` and
``speech/transcription/lease.py:warm_stt_provider``, look it up in
``speech.transcription.transcriber``, so that is where this seam wraps it. On a
768MB-budgeted managed container that download + CPU inference is exactly the
kind of work that OOM-kills the gateway (hc-205/hc-212). Managed/hosted agents
must transcribe through the platform media pipeline (the ASR Scheduler picks,
Volcengine or Bailian, via the internal ``/media/transcribe`` endpoint) only, never by self-installing a local
transcriber. The original cloud fix neutered the function in-place at image
build time (an early ``return False``).

Desktop vs. managed — why this seam is *gated*
==============================================
The original cloud patch unconditionally forced ``return False``. That is
correct for the cloud image but would silently change **desktop** STT behavior
if applied verbatim in the fork (desktop legitimately lazy-installs
faster-whisper for local transcription). So this seam gates on the managed
runtime signal: ``_try_lazy_install_stt`` returns ``False`` *only when*
``HERMES_MANAGED_RUNTIME`` is truthy (``1/true/yes/on``); otherwise it delegates
to the original upstream implementation. The cloud image sets
``HERMES_MANAGED_RUNTIME=1``; desktop images (built from this same fork) don't,
so desktop keeps upstream lazy-install behavior unchanged.

Why the image's lazy-install policy does not cover it (the real guarantee)
==========================================================================
pm decides lazy installs (``pm.install.lazy_installs_allowed``): it refuses while
``HERMES_DISABLE_LAZY_INSTALLS`` is set, and otherwise follows
``security.allow_lazy_installs`` (default true). Since upstream 72df5aa60e
(2026-09) the image no longer sets that variable: it installs opt-in
dependencies into PM generations on the data volume, and the cloud profile does
not turn ``allow_lazy_installs`` off. So on a managed container nothing but this
seam stops faster-whisper from installing (into the volume) and OOM-killing the
gateway: it forces ``_try_lazy_install_stt`` to return ``False`` outright on
managed runtimes, before pm is consulted at all. Gating on
``HERMES_MANAGED_RUNTIME`` keeps the intent explicit (managed-only) and keeps
desktop STT behavior at the upstream default at the seam level.

The passive twin: ``_local_stt_installable``
==========================================
Since upstream v1.0.4 (#159425) an *action* (transcription, warm-up) whose
provider resolution answered ``"none"`` runs Local Whisper anyway when
``transcriber._local_stt_installable()`` says the install is allowed
(``transcriber._action_provider``), and only then reaches
``_try_lazy_install_stt``. On a managed runtime that install never happens,
so the seam answers that question "no" too: the action provider stays what
resolution said, as before v1.0.4, instead of picking Local Whisper and
failing with a hint to set it up in Voice settings. Off a managed runtime it
delegates unchanged.

The wrappers are idempotent (``_MARK`` sentinel on the installed function) and
fail-safe — it never raises into the host, and if the managed-env check itself
misfires it errs toward *delegating* to upstream (the safe, behavior-preserving
default). ``apply()`` returns False only if a target symbol is missing (the
seam-test turns that into a loud CI failure).
"""

from __future__ import annotations

import functools
import logging
import os

logger = logging.getLogger(__name__)

_TARGET_MODULE = "speech.transcription.transcriber"
_TARGET_FN = "_try_lazy_install_stt"
_TARGET_INSTALLABLE_FN = "_local_stt_installable"

# Truthy spellings for the managed-runtime env flag. Mirrors apex_overlay.region
# / the shell detector's truthy set so behavior is consistent across the overlay.
_TRUE_ENV = {"1", "true", "yes", "on"}

_APPLIED = False
_MARK = "_apex_overlay_stt_no_lazy_install"


def _is_managed_runtime() -> bool:
    """True when this process is a managed/hosted container (HERMES_MANAGED_RUNTIME).

    Read fresh per call and fully defensive: any error resolves to False, i.e.
    "not managed" → delegate to upstream lazy-install (the desktop-preserving
    default). The cloud image sets this to ``1``.
    """
    try:
        return (os.environ.get("HERMES_MANAGED_RUNTIME", "") or "").strip().lower() in _TRUE_ENV
    except Exception:
        return False


def _wrap_try_lazy_install_stt(orig, what: str = "faster-whisper lazy-install"):
    """Return a wrapper that forces False on managed runtimes, else delegates.

    On a managed container the faster-whisper download/build must never run
    (OOM risk); returning False makes the local STT provider report unavailable
    so the agent falls back to the platform ASR pipeline. Everywhere else the
    original upstream implementation is called unchanged. ``_local_stt_installable``
    (may an action install it here?) gets the same wrapper.
    """

    @functools.wraps(orig)
    def wrapper(*args, **kwargs):
        try:
            if _is_managed_runtime():
                logger.debug(
                    "apex_overlay: refusing %s on managed runtime (hc-401/hc-254); "
                    "platform ASR is the sanctioned path.", what,
                )
                return False
        except Exception:
            # Never let the gate itself break the host — fall through to upstream.
            pass
        return orig(*args, **kwargs)

    setattr(wrapper, _MARK, True)
    return wrapper


#: (attribute of ``speech.transcription.transcriber``, what the managed answer refuses).
_TARGETS = (
    (_TARGET_FN, "faster-whisper lazy-install"),
    (_TARGET_INSTALLABLE_FN, "Local Whisper as an action's provider (its install is refused)"),
)


def apply() -> bool:
    """Install the managed-runtime STT lazy-install guard. Idempotent, fail-safe.

    Returns True when installed (or already present), False if a target symbol
    is missing (seam-test → hard CI failure). Never raises into plugin discovery.
    """
    global _APPLIED
    if _APPLIED:
        return True

    import importlib

    try:
        mod = importlib.import_module(_TARGET_MODULE)
    except ImportError as exc:
        logger.error("apex_overlay: could not import %s — managed-runtime STT lazy-install guard is "
                     "NOT active. (%s)", _TARGET_MODULE, exc)
        return False
    ok = True
    for attr, what in _TARGETS:
        orig = getattr(mod, attr, None)
        if orig is None:
            logger.error(
                "apex_overlay: could not patch %s.%s — managed-runtime STT lazy-install "
                "guard is NOT fully active. A managed container may OOM lazy-installing "
                "faster-whisper. Upstream may have renamed/moved it.",
                _TARGET_MODULE, attr,
            )
            ok = False
        elif not getattr(orig, _MARK, False):
            setattr(mod, attr, _wrap_try_lazy_install_stt(orig, what))
    if not ok:
        return False

    _APPLIED = True
    logger.debug("apex_overlay: managed-runtime STT lazy-install guard seam applied")
    return True
