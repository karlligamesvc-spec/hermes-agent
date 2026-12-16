"""ApexNodes hc-1317: upstream suites that test an upstream default the fork changed run with it.

Each fork default below keeps the upstream code wired but decides differently. The suites listed
for it test the upstream behaviour itself, so they run with the upstream default; every other
test sees the fork's. tests/apex_overlay/test_upstream_defaults_gate.py pins each fork default,
the fork behaviour it protects, and fails on a stale suite entry.

* Secret references (upstream #77471): ``hermes config set`` and the dashboard's model writers
  save a typed key to ``.env`` and keep ``${VAR}`` in config.yaml, one variable per endpoint URL.
  Off in the fork (``hermes_cli.config_secret_refs.APEX_SECRET_REFS``): under the hc-903 fence two
  named identities on one URL keep separate keys, and a shared variable would rotate both
  (tests/hermes_cli/test_web_model_mutations.py).
* Background-review skill writes (hc-376): staged for approval even with ``skills.write_approval``
  off, unless ``skills.background_review_autowrite`` is on. Upstream applies them directly and scans
  them; the fork scans them when the staged write is approved.
* Read-only scripts (hc-1034, hc-1223): ``execute_code`` runs a probe script (imports, prints,
  ``shutil.which``; ``tools.approval_probe``) or one that only reads files and computes
  (``tools.approval_readonly``) without asking. Upstream asks for every script, so in a detached
  fork (background review, plugin fork, side question) it denies one; the fork runs it there too,
  still asking no one, and denies any other script.
* Feishu, Weixin and QQ Bot stay bundled (hc-1318, ``apex_overlay/bundled_im_plugins.py``). v0.23.6 moved
  them out of core: for a home that used one, upstream's left-core migration installs the official plugin,
  scopes the Feishu toolsets and says so. The fork's switch is ``bundled_im_plugins.core_bundles``. A test
  whose premise is the platform's absence from the tree itself (a ``Platform`` name that does not resolve, a
  process without the platform's tools) has no switch to turn: :data:`BUNDLED_PLATFORM_SKIPS` skips it while
  the bundled copy exists, and it runs again once the fork stops bundling that platform.
* Catalog defaults (hc-1344, ``apex_overlay/default_plugin_allowlist.py``): a catalog plugin marked ``default``
  installs by itself only when APEX lists it, and the list is empty. Upstream's default-plugin suites build
  their own default entries and test how they are picked, installed, recorded and retried; they run with
  every default allowed.
* Voice chat mode (hc-1400, ``hermes_cli.config_defaults_voice.APEX_VOICE_CHAT_MODE``): new configs stay on
  ``chained``. Upstream's step 58 defaults them to ``auto``, which starts a paid live voice engine whenever a
  vendor credential resolves; its migration suite tests that default and the notice that announces it.
* The Qwen realtime row (hc-906, ``speech.voice.live_engines.QWEN_REALTIME_MODE``): the fork adds a voice engine
  to upstream's engine table. Upstream's engine-table suite checks the table row by row, so it runs with
  upstream's rows only.
* Plugin auto-update (hc-1400, ``apex_overlay/plugin_auto_update.py``): an unset ``plugins.auto_apply`` is off.
  Upstream v1.0.4 turned it on, so the gateway's daily plugin check pulls and installs new plugin code nobody
  asked for; upstream's auto-update suites test that default.
* Prepared compaction (hc-1400, ``apex_overlay/compaction_prepare_ahead.py``): an unset
  ``compression.prepare_ahead`` is off. Upstream v1.0.4 writes the next compaction summary ahead, a model call
  on the user's credit that is often never used; its prepared-compaction suites test the default reading.
* /goal (hc-1400, ``apex_overlay/goal_defaults.py``): the budget stays 20 turns
  (``session_rules.automation.DEFAULT_MAX_TURNS``; upstream v1.0.4: 250), and a goal waiting on the user holds
  until ``/goal resume`` instead of re-checking its blocker with judge calls and resuming itself. Upstream's
  goal suites run with whichever of the two they test. A test that reads the budget in a gateway it starts as
  a subprocess cannot be switched from here: :data:`GOAL_BUDGET_SUBPROCESS_SKIPS` skips it while the fork
  keeps 20.

Registered from pyproject.toml ``addopts`` (``-p tests._fixtures.apex_upstream_defaults``) so
upstream test files stay byte-identical.
"""

from __future__ import annotations

from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]


def _secret_refs_on(monkeypatch):
    from hermes_cli import config_secret_refs

    monkeypatch.setattr(config_secret_refs, "APEX_SECRET_REFS", True)


def _background_review_autowrite_on(monkeypatch):
    from approval import write_approval

    monkeypatch.setattr(write_approval, "background_review_skill_autowrite_enabled", lambda: True)


def _readonly_scripts_ask(monkeypatch):
    from approval import gate

    monkeypatch.setattr(gate, "is_probe_script", lambda code: False)
    monkeypatch.setattr(gate, "is_readonly_script", lambda code: False)


def _im_platforms_left_core(monkeypatch):
    from apex_overlay import bundled_im_plugins

    monkeypatch.setattr(bundled_im_plugins, "core_bundles", lambda platform: False)


def _catalog_defaults_install(monkeypatch):
    # Not through the test's own monkeypatch: the ensure suite calls monkeypatch.undo() mid-test and expects
    # its defaults again after it. No test patches the allowlist, so its own undo at the end restores it.
    from apex_overlay import default_plugin_allowlist

    own = pytest.MonkeyPatch()
    own.setattr(default_plugin_allowlist, "allows", lambda name: True)
    return own.undo


def _voice_chat_mode_auto(monkeypatch):
    from hermes_cli import config_defaults_voice

    monkeypatch.setitem(config_defaults_voice.VOICE_DEFAULTS, "voice_chat_mode",
                        config_defaults_voice.UPSTREAM_VOICE_CHAT_MODE)


def _upstream_live_engines_only(monkeypatch):
    from speech.voice import live_engines

    monkeypatch.delitem(live_engines.LIVE_ENGINES, live_engines.QWEN_REALTIME_MODE)


def _plugins_auto_apply_on(monkeypatch):
    from apex_overlay import plugin_auto_update
    from hermes_cli.config_defaults import DEFAULT_CONFIG

    monkeypatch.setattr(plugin_auto_update, "AUTO_APPLY", plugin_auto_update.UPSTREAM_AUTO_APPLY)
    monkeypatch.setitem(DEFAULT_CONFIG["plugins"], "auto_apply", plugin_auto_update.UPSTREAM_AUTO_APPLY)


def _prepare_ahead_on(monkeypatch):
    from apex_overlay import compaction_prepare_ahead
    from hermes_cli.config_defaults import DEFAULT_CONFIG

    upstream = compaction_prepare_ahead.UPSTREAM_PREPARE_AHEAD
    monkeypatch.setattr(compaction_prepare_ahead, "PREPARE_AHEAD", upstream)
    monkeypatch.setitem(DEFAULT_CONFIG["compression"], "prepare_ahead", upstream)


#: Every module that binds ``session_rules.automation.DEFAULT_MAX_TURNS`` when it loads (the gate test scans the tree).
GOAL_BUDGET_READERS = ("session_rules.automation", "hermes_cli.goals.manager", "hermes_cli.goals",
                       "hermes_cli.goals.kanban_loop", "hermes_cli.cli_loops_mixin", "gateway.run_goals",
                       "tui_gateway.prompt_turn", "tui_gateway.methods_tools")


def _goal_budget_upstream(monkeypatch):
    import importlib

    from hermes_cli.config_defaults import DEFAULT_CONFIG
    from session_rules import automation

    upstream = automation.UPSTREAM_DEFAULT_MAX_TURNS
    for name in GOAL_BUDGET_READERS:  # each imported first: one loaded mid-test would keep upstream's past it
        monkeypatch.setattr(importlib.import_module(name), "DEFAULT_MAX_TURNS", upstream)
    init = importlib.import_module("hermes_cli.goals.manager").GoalManager.__init__
    monkeypatch.setattr(init, "__kwdefaults__", {**init.__kwdefaults__, "default_max_turns": upstream})
    monkeypatch.setitem(DEFAULT_CONFIG["goals"], "max_turns", upstream)


def _goal_blocker_rechecks_on(monkeypatch):
    from apex_overlay import goal_defaults

    monkeypatch.setattr(goal_defaults, "BLOCKER_RECHECKS", goal_defaults.UPSTREAM_BLOCKER_RECHECKS)


UPSTREAM_DEFAULT_SUITES = {
    "tests/hermes_cli/test_config_secret_refs.py": _secret_refs_on,
    "tests/hermes_cli/test_set_config_value.py": _secret_refs_on,
    "tests/hermes_cli/test_web_server.py": _secret_refs_on,
    "tests/e2e/core/upgrade/test_config_roundtrip_properties.py": _secret_refs_on,
    "tests/tools/test_skill_background_review_scan.py": _background_review_autowrite_on,
    "tests/approval/test_approval_detached_fork.py": _readonly_scripts_ask,
    "tests/hermes_cli/test_left_core_feishu.py": _im_platforms_left_core,
    "tests/hermes_cli/test_left_core_qqbot.py": _im_platforms_left_core,
    "tests/hermes_cli/test_left_core_weixin.py": _im_platforms_left_core,
    "tests/hermes_cli/test_boot_bootstrap_default_recheck.py": _catalog_defaults_install,
    "tests/hermes_cli/test_default_plugin_install_backoff.py": _catalog_defaults_install,
    "tests/hermes_cli/test_default_plugins.py": _catalog_defaults_install,
    "tests/hermes_cli/test_default_plugins_ensure.py": _catalog_defaults_install,
    "tests/hermes_cli/test_default_plugins_timeout.py": _catalog_defaults_install,
    "tests/hermes_cli/test_config_migration_58_voice_chat_mode.py": _voice_chat_mode_auto,
    "tests/speech/test_live_engines.py": _upstream_live_engines_only,
    "tests/hermes_cli/test_plugins_cadence.py": _plugins_auto_apply_on,
    "tests/hermes_cli/test_plugins_auto_update.py": _plugins_auto_apply_on,
    "tests/hermes_cli/test_plugin_auto_update_safety.py": _plugins_auto_apply_on,
    "tests/hermes_cli/test_dashboard_plugins_update_all.py": _plugins_auto_apply_on,
    "tests/agent/test_prepared_compaction.py": _prepare_ahead_on,
    "tests/hermes_cli/test_shared_metrics_prepared_compaction.py": _prepare_ahead_on,
    "tests/hermes_cli/test_relay_shared_metrics_runtime.py": _prepare_ahead_on,
    "tests/hermes_cli/test_gateway_automation.py": _goal_budget_upstream,
    "tests/gateway/test_session_viewer_automation.py": _goal_budget_upstream,
    "tests/hermes_cli/test_goals.py": _goal_blocker_rechecks_on,
    "tests/hermes_cli/test_cli_goal_interrupt.py": _goal_blocker_rechecks_on,
    "tests/tui_gateway/test_session_control.py": _goal_blocker_rechecks_on,
}

_MOVED_PLATFORM_ROUTE = (
    "expects the refusal to name `hermes plugins install` for a platform that moved out of core; here the platform "
    "resolves, so a route with no home channel is refused as not found (tests/apex_overlay/test_bundled_im_plugins.py)")
# test id -> (the bundled platform its premise removes, what the fork does instead)
BUNDLED_PLATFORM_SKIPS: dict[str, tuple[str, str]] = {
    "tests/hermes_cli/test_left_core_feishu.py::test_a_platform_keeps_exactly_the_feishu_toolsets_it_selected": (
        "feishu", "runs with no Feishu tools in its process; here they are registered with their Feishu-only default, "
        "so a saved hermes-feishu off Feishu does not turn them on, as upstream's do once its plugin loads "
        "(tests/apex_overlay/test_bundled_im_plugins.py)"),
    **{f"tests/gateway/test_webhook_profile_egress.py::{test}[{platform}]": (platform, _MOVED_PLATFORM_ROUTE)
       for test in ("test_home_lookup_for_a_moved_platform_names_the_install_and_stays_retryable",
                    "test_moved_platform_refusal_keeps_the_whole_install_command_for_a_longest_profile_name")
       for platform in ("weixin", "qqbot", "feishu")},
}
# test id -> what it reads the /goal budget through, in a process this plugin does not run in
GOAL_BUDGET_SUBPROCESS_SKIPS: dict[str, str] = {
    "tests/gateway/test_session_authoring_commands.py::test_local_goal_kickoff_is_judged_and_continued_by_the_gateway": (
        "expects upstream's 250-turn budget in the status of a gateway daemon it starts as a subprocess"),
}


def goal_budget_kept() -> bool:
    """The fork still keeps the 20-turn /goal budget (``session_rules.automation``, standard library only)."""
    from session_rules import automation

    return automation.DEFAULT_MAX_TURNS != automation.UPSTREAM_DEFAULT_MAX_TURNS


def upstream_default_for(path: Path):
    """The patch that restores the upstream default for the suite at ``path``, or None."""
    try:
        rel = Path(path).resolve().relative_to(REPO).as_posix()
    except ValueError:
        return None
    return UPSTREAM_DEFAULT_SUITES.get(rel)


def bundled(platform: str) -> bool:
    """The fork still bundles *platform*: ``bundled_im_plugins.core_bundles``, read without importing the tree."""
    return (REPO / "plugins" / "platforms" / platform / "__init__.py").is_file()


def pytest_collection_modifyitems(config, items):
    for item in items:
        entry = BUNDLED_PLATFORM_SKIPS.get(item.nodeid)
        if entry and bundled(entry[0]):
            item.add_marker(pytest.mark.skip(reason=f"ApexNodes hc-1318: the fork bundles {entry[0]}; the test {entry[1]}"))
        reads = GOAL_BUDGET_SUBPROCESS_SKIPS.get(item.nodeid)
        if reads and goal_budget_kept():
            item.add_marker(pytest.mark.skip(reason=(
                f"ApexNodes hc-1400: the fork keeps a 20-turn /goal budget; the test {reads} "
                "(tests/apex_overlay/test_upstream_defaults_gate.py pins the fork's)")))


@pytest.fixture(autouse=True)
def _apex_upstream_defaults(request, monkeypatch):
    undo = None
    if restore := upstream_default_for(request.node.path):
        undo = restore(monkeypatch)  # a restore made outside the test's monkeypatch returns its undo
    yield
    if undo is not None:
        undo()
