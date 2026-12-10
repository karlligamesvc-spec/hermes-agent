"""Shared helpers for the apex_overlay seam tests.

The plugin-register tests execute the bundled apex-overlay plugin's
``register()``. That hook applies EVERY seam — so a per-file test that mocked
only its own seam's ``apply`` would let the *other* seams monkey-patch the
process for real, contaminating later test files when the whole directory runs
in one interpreter (the ``pytest tests/apex_overlay`` gate). This helper stubs
all seam ``apply()``s and reports which ones register() invoked.
"""

from __future__ import annotations

import importlib.util
from pathlib import Path
from unittest.mock import patch

_SEAM_MODULES = (
    "doubao_tts",
    "provider_filter",
    # hc-512 picker sentinel⇄real id dedupe.
    "model_catalog_dedupe",
    "managed_model_catalog",
    # hc-592 model-picker collapse: a main provider that names no saved custom
    # endpoint keeps the platform catalog probe-eligible (read side)…
    "picker_probe_widening",
    # …and a custom-family switch must not erase model.base_url (write side).
    "custom_base_url_guard",
    # hc-598 one endpoint, one row — no anonymous "Custom endpoint" alias.
    "custom_row_dedupe",
    "models_dev_fast",
    "gateway_bootstrap",
    "feishu_supervisor",
    # hc-401 seams (ported cloud build-time patches).
    "web_tools_extract",
    "stt_no_lazy_install",
    "first_turn_ack",
    "cn_im_messages",
    # hc-976 runtime session banners stripped on CN IM channels.
    "cn_im_banners",
    # hc-539 IM ↔ local coding-agent passthrough.
    "im_passthrough",
    # hc-991 first-use creator answers in each new Desktop session's prompt.
    "user_profile_prompt",
    # hc-1016 the account's memory ledger: prompt section + apex_memory tool.
    "memory_ledger",
    # hc-1097 a ledger change reaches every open session on its next turn.
    "memory_ledger_live",
    # hc-1122 ChatCut: the entry for the Scheduler's proxy, a prompt section and the upload/save tools (switch on).
    "chatcut",
    # hc-1015 how APEX talks in single-thread mode.
    "single_thread_prompt",
    # hc-1082 each assistant's own name and the apex_rename tool (several assistants on).
    "assistant_name",
    # hc-1088 relay between assistants: hand-over turn, 交回摘要 and the roster (relay on).
    "handoff",
    # hc-1071 ask first, next-step buttons and an offer after a finished piece (single-thread mode).
    "proactive_prompt",
    # hc-1036 evidence levels and delivery honesty in every Desktop session.
    "honesty_prompt",
    # hc-1131 product mode's chat delivers files as cards, not local paths in the reply.
    "result_delivery_prompt",
    # hc-1032 relay stream byte deadline, keepalive and call id.
    "relay_stream_liveness",
    # hc-1034 one simple command per read-only check; stop and explain after a refusal.
    "approval_rules_prompt",
    # hc-1095 the APEX version and update state, from Desktop's mirror (single-thread mode).
    "desktop_version",
    # hc-1065 native vision for the relay's Flash tier; direct, reasoning-free answers.
    "vision_answer",
    # hc-1103 APEX identity, cloud help line and /version on APEX surfaces.
    "apex_identity",
    # hc-1116 upstream wording (first-contact /help, Hermes in notices) on APEX surfaces.
    "upstream_copy",
    # hc-1166 one engine hosting every assistant: account credentials and maintenance per assistant.
    "hosted_profiles",
    # hc-1169 cron fires get the account's credentials when a process serves several profiles.
    "cron_account_env",
    # hc-1171 the IM 入口's apps belong to the profile the process was started for (several profiles).
    "im_launch_profile",
    # hc-1174 the Feishu SDK's websocket address is logged without its credentials.
    "lark_log_redaction",
    # hc-1183 a Desktop chat says where a scheduled job's result goes.
    "cron_result_prompt",
    # hc-1183 a cron update that leaves the job delivering nowhere says so, as create does.
    "cron_update_notice",
    # hc-1186 a job made in a Desktop chat posts its result back into that chat.
    "cron_desktop_delivery",
    # hc-1192 session titles in the interface language; a remote custom route titles at turn start.
    "session_title",
    # hc-1179 the Desktop browser window: a persistent profile + off-by-default hide-automation arg.
    "browser_window",
    # hc-1179 hand a browser sign-in / human check to the user (Desktop product mode).
    "browser_login_prompt",
    # hc-1207 a folder handed over in Desktop is granted to that one session (folder.attach).
    "folder_grants",
    # hc-1219 the jianying_draft tool: the finished cut as a 剪映 draft (switch on, 剪映 installed).
    "jianying_draft",
    # hc-1275 the assistant's own plugin / skill / MCP installs need the user's approval.
    "install_approval",
    # hc-1275 an essential skill listed in skills.disabled (hermes-agent on Desktop) is not listed either.
    "essential_skill_opt_out",
    # hc-1318 a bundled IM platform's own toolsets (feishu_doc, feishu_drive) default on for it only.
    "bundled_im_plugins",
    # hc-1321 jobs from APEX's automation templates see their previous report; blank optional = default.
    "apex_blueprint_fill",
    # hc-1329 the user's own Douyin account: three read tools (switch on, account open to it).
    "douyin_read",
    # hc-1329 the Douyin login folder: file tools refuse it, the terminal asks first.
    "douyin_guard",
    # hc-1347 the APEX weekly credit wall's reset time reaches the error card.
    "credit_reset_time",
    # hc-1346 a turn no one is watching (cron) makes no paid generation and publishes nothing (switch on).
    "unattended_gate",
)


def _recording_apply(called: set, name: str):
    """A stand-in ``apply`` that records which seam the plugin called."""
    def apply(*_args, **_kwargs):
        called.add(name)
        return True
    return apply


def run_plugin_register_with_stubbed_seams(module_alias: str) -> set[str]:
    """Execute the apex-overlay plugin's register() with every seam stubbed.

    Returns the set of seam module names whose ``apply()`` register() called.
    ``module_alias`` keeps each caller's synthetic plugin-module name unique.
    """
    import apex_overlay

    plugin_init = (
        Path(__file__).resolve().parents[2]
        / "plugins" / "apex-overlay" / "__init__.py"
    )
    assert plugin_init.exists(), "apex-overlay plugin __init__.py missing"

    spec = importlib.util.spec_from_file_location(module_alias, plugin_init)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    assert hasattr(mod, "register"), "plugin must expose register(ctx)"

    called: set[str] = set()
    patches = []
    for name in _SEAM_MODULES:
        seam_mod = __import__(f"apex_overlay.{name}", fromlist=[name])
        patches.append(
            patch.object(
                seam_mod, "apply",
                _recording_apply(called, name),
            )
        )
    try:
        for p in patches:
            p.start()
        mod.register(ctx=None)
    finally:
        for p in patches:
            p.stop()
    return called
