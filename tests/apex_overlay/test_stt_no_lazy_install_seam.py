"""Seam-test + behavior test for apex_overlay.stt_no_lazy_install (hc-401 SEAM B).

Pins ``speech.transcription.transcriber._try_lazy_install_stt`` so an upstream rename
turns a silently-disarmed guard (a managed container OOM-ing on faster-whisper
lazy-install) into a loud CI failure.

Behavior proven:
* with ``HERMES_MANAGED_RUNTIME`` set truthy, the wrapped function returns False
  WITHOUT calling upstream (no install attempt);
* without it, the wrapper delegates to the original implementation unchanged
  (desktop keeps upstream lazy-install behavior).

Run via ``scripts/run_tests_parallel.py`` (per-file fresh interpreter).
"""

from __future__ import annotations

import inspect

import pytest

from apex_overlay import stt_no_lazy_install


# ---------------------------------------------------------------------------
# Seam assertion — pin the patched symbol
# ---------------------------------------------------------------------------

def test_seam_target_try_lazy_install_stt_exists():
    from speech.transcription import transcriber as tt

    fn = getattr(tt, stt_no_lazy_install._TARGET_FN, None)
    assert fn is not None, (
        "speech.transcription.transcriber._try_lazy_install_stt is gone — the managed-"
        "runtime STT guard can no longer neuter the lazy-install. Update "
        "apex_overlay.stt_no_lazy_install._TARGET_FN and the wrapper."
    )
    # Upstream is a zero-arg function; the wrapper forwards (*args, **kwargs) so a
    # future added kwarg wouldn't break it, but the current contract is zero-arg.
    assert callable(fn)
    assert len(inspect.signature(fn).parameters) == 0


def test_apply_wraps_and_is_idempotent():
    from speech.transcription import transcriber as tt

    stt_no_lazy_install._APPLIED = False
    assert stt_no_lazy_install.apply() is True
    assert getattr(tt._try_lazy_install_stt, stt_no_lazy_install._MARK, False)

    # Idempotent: second apply is a no-op (no double-wrap).
    ref = tt._try_lazy_install_stt
    assert stt_no_lazy_install.apply() is True
    assert tt._try_lazy_install_stt is ref


# ---------------------------------------------------------------------------
# Behavior — managed → False without calling upstream; else delegate
# ---------------------------------------------------------------------------

def test_managed_runtime_returns_false_without_calling_upstream(monkeypatch):
    """HERMES_MANAGED_RUNTIME=1 → wrapper returns False and never calls upstream."""
    from speech.transcription import transcriber as tt

    calls = {"n": 0}

    def _orig():
        calls["n"] += 1
        return True  # pretend the install would succeed

    wrapped = stt_no_lazy_install._wrap_try_lazy_install_stt(_orig)

    monkeypatch.setenv("HERMES_MANAGED_RUNTIME", "1")
    assert wrapped() is False
    assert calls["n"] == 0, "managed runtime must NOT reach upstream lazy-install"

    # other truthy spellings
    for val in ("true", "YES", "on"):
        calls["n"] = 0
        monkeypatch.setenv("HERMES_MANAGED_RUNTIME", val)
        assert wrapped() is False
        assert calls["n"] == 0


def test_non_managed_delegates_to_upstream(monkeypatch):
    """Without the managed flag, the wrapper delegates to upstream unchanged."""
    calls = {"n": 0}

    def _orig():
        calls["n"] += 1
        return "delegated-sentinel"

    wrapped = stt_no_lazy_install._wrap_try_lazy_install_stt(_orig)

    monkeypatch.delenv("HERMES_MANAGED_RUNTIME", raising=False)
    assert wrapped() == "delegated-sentinel"
    assert calls["n"] == 1

    # explicit falsey value also delegates
    monkeypatch.setenv("HERMES_MANAGED_RUNTIME", "0")
    calls["n"] = 0
    assert wrapped() == "delegated-sentinel"
    assert calls["n"] == 1


def test_is_managed_runtime_helper(monkeypatch):
    monkeypatch.setenv("HERMES_MANAGED_RUNTIME", "1")
    assert stt_no_lazy_install._is_managed_runtime() is True
    monkeypatch.setenv("HERMES_MANAGED_RUNTIME", "off")
    assert stt_no_lazy_install._is_managed_runtime() is False
    monkeypatch.delenv("HERMES_MANAGED_RUNTIME", raising=False)
    assert stt_no_lazy_install._is_managed_runtime() is False


def test_end_to_end_installed_on_module(monkeypatch):
    """After apply(), the module-level function honors the managed gate."""
    from speech.transcription import transcriber as tt

    stt_no_lazy_install._APPLIED = False
    stt_no_lazy_install.apply()

    monkeypatch.setenv("HERMES_MANAGED_RUNTIME", "1")
    # Managed → False, and pm (where v0.23.6 installs) is never asked. Upstream catches whatever the
    # install raises, so the call is recorded rather than made to raise.
    import pm

    asked = []
    monkeypatch.setattr(pm, "ensure_import", lambda *a, **k: asked.append(a))
    assert tt._try_lazy_install_stt() is False
    assert asked == []


@pytest.mark.parametrize("path", ["transcribe", "warm"])
def test_neither_upstream_action_path_installs_faster_whisper_on_a_managed_runtime(monkeypatch, path):
    """v0.23.6 has two callers of the install (``transcriber._transcribe_local`` and ``lease.warm_stt_provider``),
    and both look the function up in ``speech.transcription.transcriber``, where the seam wraps it. The install
    itself is ``pm.ensure_import("stt-whisper")``; it is recorded, then refused, so no path goes on to load a model."""
    import pm
    from speech.transcription import lease
    from speech.transcription import transcriber as tt

    asked: list[tuple] = []

    def _record(*args, **_kwargs):
        asked.append(args)
        raise RuntimeError("recorded, not installed")  # upstream logs it and reports not installed

    monkeypatch.setattr(pm, "ensure_import", _record)
    monkeypatch.setattr(tt, "_HAS_FASTER_WHISPER", False)
    monkeypatch.setattr(tt, "_try_lazy_install_stt", tt._try_lazy_install_stt)  # undone after the test
    monkeypatch.setattr(stt_no_lazy_install, "_APPLIED", False)
    assert stt_no_lazy_install.apply() is True

    def run():
        if path == "transcribe":
            return tt._transcribe_local("/no/such.wav", "base")["error"]
        return lease.warm_stt_provider({}, provider="local")["error"]

    monkeypatch.setenv("HERMES_MANAGED_RUNTIME", "1")
    assert run() == "faster-whisper not installed"
    assert asked == []

    # The same path off a managed runtime does reach pm: the recorder sits where upstream installs.
    monkeypatch.delenv("HERMES_MANAGED_RUNTIME")
    assert run() == "faster-whisper not installed"
    assert asked == [("stt-whisper",)]


def test_plugin_register_applies_seam():
    from tests.apex_overlay.conftest import run_plugin_register_with_stubbed_seams

    called = run_plugin_register_with_stubbed_seams("_stt_plugin_under_test")
    assert "stt_no_lazy_install" in called, (
        "plugin.register() must call stt_no_lazy_install.apply()"
    )
