"""hc-1309: chat on the user's own key, platform tools on the account — on every platform tool plugin.

A signed-in Desktop that switched Settings › 模型 to the user's own key keeps the account for the platform tools
(video, voice-over, social data, drafts): they go on through APEX's tools gateway with the account's key and go
on counting against the week. Only chat moves to the vendor. The account's key reaches the tools from the spawn
env (``apps/desktop/electron/apex-platform-tools.ts``, built from the stored credential, never from config.yaml),
and failing that from config.yaml's relay entry, which switching the model leaves in place.

The state below is what the engine leaves after the switch (tests/apex_overlay/test_own_key_presets.py drives
it): ``model:`` on DeepSeek, the user's key in ``.env`` and in the process environment (``PUT /api/env`` sets
both), the relay's ``custom_providers`` entry untouched.

What is pinned, for every ``plugins/apexnodes-*`` plugin that talks to the gateway (same glob as
test_desktop_platform_tool_credentials.py):

1. With the Desktop's spawn env, each resolves the account's key and APEX's gateway, never the user's key.
2. Without the spawn env, the config fallback reads the relay entry: still the account's key, never the model's.
3. Signed out on the user's own key (no relay entry, no spawn env), nothing resolves: the user's vendor key is
   never sent to APEX's gateway.
"""

from __future__ import annotations

import sys

import pytest

from tests.plugins.test_desktop_platform_tool_credentials import (
    _ENV_TO_CLEAR,
    DESKTOP_API_HOST,
    DESKTOP_INJECTED,
    PLATFORM_TOOL_PLUGINS,
    _gateway_module,
    _load_plugin,
)

ACCOUNT_KEY = DESKTOP_INJECTED["TOOLS_GATEWAY_KEY"]
USER_KEY = "sk-users-own-deepseek-key-0001"
RELAY = "https://apex-nodes.com/relay/v1"

OWN_KEY_MODEL = (
    "model:\n  provider: deepseek\n  default: deepseek-flash\n  base_url: https://api.deepseek.com\n"
    "  api_mode: chat_completions\n"
)
RELAY_ENTRY = f"custom_providers:\n  - name: Apex-nodes.com\n    base_url: {RELAY}\n    api_key: {ACCOUNT_KEY}\n"


@pytest.fixture(autouse=True)
def bare_home(tmp_path, monkeypatch):
    """An isolated HERMES_HOME and none of the platform env (as test_desktop_platform_tool_credentials.py)."""
    home = tmp_path / ".hermes"
    home.mkdir()
    monkeypatch.setenv("HERMES_HOME", str(home))
    for name in _ENV_TO_CLEAR:
        monkeypatch.delenv(name, raising=False)
    return home


@pytest.fixture()
def spawn_env(monkeypatch):
    """Exactly what the Desktop's spawn injects for a signed-in account."""
    for name, value in DESKTOP_INJECTED.items():
        monkeypatch.setenv(name, value)


@pytest.fixture()
def own_key_home(bare_home, monkeypatch):
    """The home and environment a signed-in Desktop has after switching chat to DeepSeek."""
    home = bare_home
    (home / "config.yaml").write_text(OWN_KEY_MODEL + RELAY_ENTRY, encoding="utf-8")
    (home / ".env").write_text(f"DEEPSEEK_API_KEY={USER_KEY}\nDEEPSEEK_BASE_URL=https://api.deepseek.com\n",
                               encoding="utf-8")
    monkeypatch.setenv("DEEPSEEK_API_KEY", USER_KEY)
    monkeypatch.setenv("DEEPSEEK_BASE_URL", "https://api.deepseek.com")
    return home


def _resolved(plugin_name: str):
    module = _load_plugin(plugin_name)
    try:
        gateway = _gateway_module()
        return gateway.use_gateway(), gateway.gateway_base(), gateway.resolve_agent_api_key(), module._agent_api_key()
    finally:
        sys.modules.pop(module.__name__, None)


@pytest.mark.parametrize("plugin_name", PLATFORM_TOOL_PLUGINS)
def test_with_the_spawn_env_every_tool_uses_the_account(plugin_name, own_key_home, spawn_env):
    gateway = _gateway_module()

    use, base, (key, source), legacy_key = _resolved(plugin_name)

    assert (use, base, key, source) == (True, DESKTOP_API_HOST, ACCOUNT_KEY, gateway.SOURCE_ENV)
    assert legacy_key == ACCOUNT_KEY


@pytest.mark.parametrize("plugin_name", PLATFORM_TOOL_PLUGINS)
def test_without_the_spawn_env_the_relay_entry_still_names_the_account(plugin_name, own_key_home):
    gateway = _gateway_module()

    use, base, (key, source), _legacy = _resolved(plugin_name)

    assert (use, base, key, source) == (True, gateway.GATEWAY_PUBLIC_BASE, ACCOUNT_KEY, gateway.SOURCE_CONFIG)
    assert USER_KEY not in key


def test_signed_out_on_the_users_own_key_nothing_resolves(bare_home, monkeypatch):
    (bare_home / "config.yaml").write_text(OWN_KEY_MODEL, encoding="utf-8")
    monkeypatch.setenv("DEEPSEEK_API_KEY", USER_KEY)
    gateway = _gateway_module()

    use, base, resolved, legacy_key = _resolved(PLATFORM_TOOL_PLUGINS[0])

    assert (use, base, resolved) == (False, None, ("", gateway.SOURCE_NONE))
    assert USER_KEY not in legacy_key
