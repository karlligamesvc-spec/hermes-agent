"""ApexNodes hc-1318: Feishu, Weixin and QQ Bot stay bundled in the fork (``apex_overlay/bundled_im_plugins.py``).

v0.23.6 moved the three adapters to NousResearch/hermes-official-plugins. The fork keeps the official copies in
``plugins/platforms/<name>``, so a profile that uses one keeps it with no download, no rewritten toolset scope and
no "moved out of core" notice. These tests pin what makes that hold: the copies match the catalog pins, the
left-core migration leaves a bundled platform alone, the copies load as core's own bundled platforms, and the
Feishu toolsets keep core's Feishu-only default.
"""

from __future__ import annotations

import logging
from pathlib import Path

import hermes_yaml as yaml
import pytest

from apex_overlay import bundled_im_plugins
from apex_overlay.bundled_im_plugins import VENDORED, core_bundles, keep_core_toolset_scope

REPO = Path(__file__).resolve().parents[2]
BUNDLED = ("feishu", "weixin", "qqbot")
FEISHU_CLIENT_TOOLS = {"feishu_doc_read", "feishu_drive_list_comments", "feishu_drive_list_comment_replies",
                       "feishu_drive_reply_comment", "feishu_drive_add_comment"}
# What makes core (v0.23.5) run each adapter: its enable env pair in the profile's .env.
IM_ENV = {
    "feishu": {"FEISHU_APP_ID": "cli_probe", "FEISHU_APP_SECRET": "probe-secret"},
    "weixin": {"WEIXIN_ACCOUNT_ID": "probe-account", "WEIXIN_TOKEN": "probe-token"},
    "qqbot": {"QQ_APP_ID": "10001", "QQ_CLIENT_SECRET": "probe-secret"},
}


def _row(platform: str):
    from hermes_cli.left_core_migration.rows import LEFT_CORE
    return next(feature for feature in LEFT_CORE if feature.platform == platform)


def _home(tmp_path: Path, env: dict[str, str]) -> Path:
    home = tmp_path / "home"
    home.mkdir()
    (home / ".env").write_text("".join(f"{key}={value}\n" for key, value in env.items()), encoding="utf-8")
    return home


# ── the copies are the catalog's pins ────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("platform", BUNDLED)
def test_each_copy_is_the_commit_and_version_the_catalog_pins(platform):
    catalog = yaml.safe_load((REPO / "plugin-catalog" / f"{platform}.yaml").read_text(encoding="utf-8"))
    manifest = yaml.safe_load((REPO / "plugins" / "platforms" / platform / "plugin.yaml").read_text(encoding="utf-8"))

    assert (catalog["sha"], str(catalog["version"])) == VENDORED[platform]
    assert str(manifest["version"]) == VENDORED[platform][1]


def test_only_the_three_vendored_platforms_are_bundled():
    assert set(VENDORED) == set(BUNDLED)
    assert all(core_bundles(platform) for platform in BUNDLED)
    # WeCom and DingTalk stay retired (hc-1300); an empty platform is no package.
    assert not any(core_bundles(platform) for platform in ("wecom", "wecom_callback", "dingtalk", ""))


# ── the left-core migration leaves a bundled platform alone ──────────────────────────────────────────────


@pytest.mark.parametrize("platform", BUNDLED)
def test_a_profile_running_a_bundled_platform_does_not_use_a_left_core_row(tmp_path, monkeypatch, platform):
    from hermes_cli.left_core_migration.rows import feature_in_use
    home = _home(tmp_path, IM_ENV[platform])

    assert feature_in_use(_row(platform), home) is False
    # The home does run the platform: only the bundled copy keeps the row out of use.
    monkeypatch.setattr(bundled_im_plugins, "core_bundles", lambda _platform: False)
    assert feature_in_use(_row(platform), home) is True


def test_a_retired_platform_row_still_reads_its_settings(tmp_path):
    from hermes_cli.left_core_migration.rows import feature_in_use
    home = _home(tmp_path, {"WECOM_BOT_ID": "probe-bot", "WECOM_SECRET": "probe-secret"})

    assert feature_in_use(_row("wecom"), home) is True


def test_startup_migration_installs_nothing_and_says_nothing_for_the_bundled_platforms(tmp_path, monkeypatch):
    from hermes_cli.left_core_migration.migrate import _pending
    home = _home(tmp_path, {key: value for env in IM_ENV.values() for key, value in env.items()})
    said: list[str] = []

    assert _pending(home, say=said.append) == []
    assert said == []

    # Without the bundled copies the same home, which predates the move, owes all three a download at start.
    monkeypatch.setattr(bundled_im_plugins, "core_bundles", lambda _platform: False)
    assert {feature.plugin for feature in _pending(home, say=said.append)} == set(BUNDLED)


@pytest.mark.parametrize("platform", BUNDLED)
def test_the_catalog_never_installs_its_copy_of_a_bundled_platform(platform):
    from hermes_cli.default_plugins import _core_still_ships
    from hermes_cli.plugin_catalog import load_catalog
    entry = next(entry for entry in load_catalog() if entry.name == platform)

    assert _core_still_ships(entry) is True


# ── the copies load as core's own bundled platforms ──────────────────────────────────────────────────────


def test_a_bundled_copy_does_not_stand_down_for_itself():
    from plugins.platforms.feishu.register import core_ships_feishu
    from plugins.platforms.qqbot.register import core_ships_qqbot
    from plugins.platforms.weixin.adapter import core_ships_weixin

    assert (core_ships_feishu(), core_ships_qqbot(), core_ships_weixin()) == (False, False, False)


@pytest.fixture
def clean_registry():
    """Drop the tools and platform registrations one discovery pass leaves behind."""
    import sys

    from gateway.platform_registry import platform_registry
    from tools.registry import registry
    before_tools = set(registry._tools)
    before_scoped = {scope: set(tools) for scope, tools in registry._scoped_tools.items()}
    before_platforms = {platform for platform in BUNDLED if platform_registry.is_registered(platform)}
    before_modules = set(sys.modules)
    yield
    for name in set(registry._tools) - before_tools:
        registry._tools.pop(name, None)
    for scope, tools in list(registry._scoped_tools.items()):
        for name in set(tools) - before_scoped.get(scope, set()):
            tools.pop(name, None)
    for platform in set(BUNDLED) - before_platforms:
        platform_registry.unregister(platform)
    for name in set(sys.modules) - before_modules:
        if name.startswith("hermes_plugins."):
            sys.modules.pop(name, None)


def test_discovery_defers_the_adapters_and_registers_the_feishu_tools(clean_registry, caplog, monkeypatch):
    import sys

    from hermes_cli.plugins import PluginManager
    from tools.toolsets import resolve_toolset

    # A fresh load of each bundled package, so the module check below sees what this discovery imports.
    for name in [name for name in sys.modules if name.startswith("hermes_plugins.platforms__")]:
        monkeypatch.delitem(sys.modules, name)
    with caplog.at_level(logging.WARNING):
        manager = PluginManager()
        manager.discover_and_load()

    for platform in BUNDLED:
        loaded = manager._plugins.get(f"platforms/{platform}")
        assert loaded is not None and loaded.error is None, platform
        assert loaded.deferred is True, platform
    # feishu/tools.py: the client tools exist without the adapter, as core's tools did before v0.23.6 ...
    assert FEISHU_CLIENT_TOOLS <= set(manager._plugins["platforms/feishu"].tools_registered)
    assert not [r for r in caplog.records if "provides_tools" in r.getMessage()]
    # ... and loading the package for them leaves its adapter unimported (tests/gateway/test_cold_platform_activation.py).
    assert "hermes_plugins.platforms__feishu.feishu_doc_tool" in sys.modules
    assert [name for name in sys.modules if name.startswith("hermes_plugins.platforms__") and name.endswith(".adapter")] == []
    # ... so the cloud's saved ``hermes-feishu`` still resolves to core's tools plus the Feishu ones.
    hermes_feishu = set(resolve_toolset("hermes-feishu"))
    assert {"feishu_doc_read", "feishu_drive_reply_comment"} <= hermes_feishu
    assert set(resolve_toolset("hermes-weixin")) <= hermes_feishu


def test_the_feishu_tools_name_the_adapters_platform():
    # lark_client.py holds the name as a literal so that importing the tools does not import the adapter.
    from plugins.platforms.feishu import adapter, lark_client

    assert lark_client.PLATFORM_NAME == adapter.PLATFORM_NAME


# ── the Feishu toolsets keep core's Feishu-only default ─────────────────────────────────────────────────


def test_keep_core_toolset_scope_puts_feishu_back_into_its_own_toolsets():
    assert keep_core_toolset_scope({}) == {"feishu_doc": {"feishu"}, "feishu_drive": {"feishu"}}
    scoped = {"feishu_doc": frozenset({"api_server"}), "other": frozenset({"cli"})}
    assert keep_core_toolset_scope(scoped) == {
        "feishu_doc": {"api_server", "feishu"}, "feishu_drive": {"feishu"}, "other": {"cli"}}


@pytest.fixture
def feishu_doc_tools(monkeypatch):
    """The process's plugin tools are one Feishu-scoped reader and one writer that named no platform (the APEX
    Feishu doc writer's registration), both in ``feishu_doc``."""
    import types

    from hermes_cli import plugins
    from tools.registry import registry
    names = {"apex_probe_feishu_doc_read": ("feishu",), "apex_probe_feishu_doc_write": ()}
    for name, platforms in names.items():
        registry.register(name=name, toolset="feishu_doc", schema={"name": name, "parameters": {}},
                          handler=lambda _args, **_kw: "", default_platforms=platforms)
    manager = types.SimpleNamespace(_plugin_tool_names=set(names), _discovered=True)
    monkeypatch.setattr(plugins, "get_plugin_manager", lambda: manager)
    monkeypatch.setattr(plugins, "_background_discovery_thread", None)
    # apply() replaces the module attribute; this puts the original back afterwards.
    monkeypatch.setattr(plugins, "get_plugin_toolset_default_platforms", plugins.get_plugin_toolset_default_platforms)
    yield
    for name in names:
        registry._tools.pop(name, None)


def _on(platform: str, saved: list[str]) -> bool:
    from tools.toolsets import _enabled_plugin_toolsets
    return "feishu_doc" in _enabled_plugin_toolsets({}, platform, saved, {"feishu_doc"})


def test_a_writer_that_names_no_platform_no_longer_turns_feishu_doc_on_everywhere(feishu_doc_tools):
    # Upstream's rule: the unscoped writer puts feishu_doc on WeChat, QQ and cron chats.
    assert _on("weixin", ["hermes-weixin"]) is True

    assert bundled_im_plugins.apply() is True
    assert bundled_im_plugins.apply() is True  # idempotent: wrapped once

    assert {platform: _on(platform, [f"hermes-{platform}"]) for platform in ("weixin", "qqbot", "cron", "cli")} == {
        "weixin": False, "qqbot": False, "cron": False, "cli": False}
    assert _on("feishu", ["hermes-feishu"]) is True
    # The cloud profile names feishu_doc for its API server (app/services/hermes_profile.py): that still holds.
    assert _on("api_server", ["web", "file", "feishu_doc"]) is True
    # A saved hermes-feishu off Feishu does not: the composite names no plugin toolset, as upstream once its
    # plugin loads (its tests/hermes_cli/test_left_core_feishu.py case runs without it and is skipped here).
    assert _on("slack", ["web", "hermes-feishu"]) is False


# ── a webhook route to a bundled platform: core's own, never "moved out of core" ──────────────────────────


@pytest.mark.parametrize("platform", BUNDLED)
def test_a_webhook_route_to_a_bundled_platform_uses_its_home_channel_and_names_no_install(platform, tmp_path, monkeypatch):
    """Upstream refuses a home-channel route to a moved platform with ``run `hermes plugins install …``` (its
    tests/gateway/test_webhook_profile_egress.py cases are skipped here). The platform resolves in this tree."""
    from gateway.config import GatewayConfig, HomeChannel, Platform, PlatformConfig
    from gateway.platforms.webhook_delivery import snapshot_destination
    from persistence.core.errors import AuthorityRefusal
    from tests.gateway.test_webhook_profile_egress import _Runner, _webhook

    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    config = GatewayConfig()
    adapter = _webhook(_Runner({}, {}, config))
    with pytest.raises(AuthorityRefusal) as refused:
        snapshot_destination(adapter, {"deliver": platform, "deliver_extra": {}})
    assert refused.value.detail is None, refused.value.detail

    member = Platform(platform)
    config.platforms[member] = PlatformConfig(enabled=True, home_channel=HomeChannel(platform=member, chat_id="HOME-1", name="Home"))
    assert snapshot_destination(adapter, {"deliver": platform, "deliver_extra": {}})["deliver_extra"]["chat_id"] == "HOME-1"
