"""hc-1309: Desktop's own-key presets reach each vendor's documented address through the real engine.

Settings › 模型 (``apps/desktop/src/app/settings/product-model-settings.tsx``) switches an APEX account to its
own key with two engine calls per assistant: ``PUT /api/env`` for the key and the plan's address (the preset's
``keyEnv`` / ``baseUrlEnv``), then ``POST /api/model/set`` for the main model. It switches back with
``POST /api/model/set`` on the managed relay, named as ``GET /api/model/options`` lists the provider on the relay's
address. The presets are ``apps/desktop/src/lib/own-key-presets.json``.

This drives exactly those HTTP calls against the engine's own web app, starting from the ``config.yaml`` a
signed-in Desktop has (the relay as a named custom provider, its key inline), and then asks the engine's
runtime resolver where chat would go. The expected addresses are written out below from the vendors' own
docs (read 2026-11-29), not taken from the presets, so a wrong preset goes red here. Only the network is a
stand-in: model listings are unreachable, as they are for a key the test cannot own.

What is pinned:

1. Each preset resolves to its vendor's address and wire, with the key the user typed, from the
   relay's ``config.yaml``; the relay's key never rides along to a vendor.
2. The key stays in ``.env``: ``config.yaml`` never holds it.
3. While chat is on a vendor, the engine still lists the relay's provider with the relay's address (the page
   finds it by address, whatever the entry is named), and switching back to it reaches the relay with the
   account's key again.
4. The preset table names providers and env variables the engine has, so a rename upstream goes red here.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
PRESETS = json.loads((REPO / "apps/desktop/src/lib/own-key-presets.json").read_text(encoding="utf-8"))
RELAY = "https://apex-nodes.com/relay/v1"
RELAY_KEY = "sk-relay-account-key-0001"

# What each vendor documents for this kind of key (help.aliyun.com token-plan; cloud.tencent.com 1823/130060;
# kimi.com/code/docs; docs.bigmodel.cn coding-plan; mimo.mi.com tokenplan; api-docs.deepseek.com; and
# platform.minimax.cn m-plan/other-tools, read 2026-12-04, for hc-1326).
VENDORS = {
    "aliyun-token-plan": ("https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1", "chat_completions"),
    "tencent-token-plan": ("https://tokenhub.tencentmaas.com/plan/anthropic", "anthropic_messages"),
    "kimi-code": ("https://api.kimi.com/coding", "anthropic_messages"),
    "glm-coding-plan": ("https://open.bigmodel.cn/api/coding/paas/v4", "chat_completions"),
    "mimo-token-plan": ("https://token-plan-cn.xiaomimimo.com/v1", "chat_completions"),
    "minimax-m-plan": ("https://api.minimax.cn/anthropic", "anthropic_messages"),
    "deepseek": ("https://api.deepseek.com", "chat_completions"),
}

# Keys shaped the way each vendor issues them.
KEYS = {
    "aliyun-token-plan": "sk-sp-own-test-0001",
    "tencent-token-plan": "sk-tp-own-test-0001",
    "kimi-code": "sk-kimi-own-test-0001",
    "glm-coding-plan": "own-test.glm0001",
    "mimo-token-plan": "tp-own-test-0001",
    "minimax-m-plan": "sk-cp-own-test-0001",
    "deepseek": "sk-own-test-deepseek-0001",
}

SIGNED_IN_CONFIG = f"""model:
  provider: custom
  base_url: {RELAY}
  default: apex-flash
  api_key: {RELAY_KEY}
custom_providers:
  - name: Apex-nodes.com
    base_url: {RELAY}
    api_key: {RELAY_KEY}
    model: apex-flash
"""


@pytest.fixture()
def engine(monkeypatch):
    """The engine's web app on a signed-in Desktop's config.yaml; listings unreachable; env writes undone."""
    from starlette.testclient import TestClient

    from hermes_cli import models
    from hermes_cli.web_server import _SESSION_HEADER_NAME, _SESSION_TOKEN, app
    from hermes_constants import get_hermes_home

    home = get_hermes_home()
    home.mkdir(parents=True, exist_ok=True)
    (home / "config.yaml").write_text(SIGNED_IN_CONFIG, encoding="utf-8")
    (home / ".env").write_text("", encoding="utf-8")
    # PUT /api/env also sets the process environment; register every name so the test leaves none behind.
    for preset in PRESETS:
        monkeypatch.delenv(preset["keyEnv"], raising=False)
        monkeypatch.delenv(preset["baseUrlEnv"], raising=False)
    monkeypatch.setattr(models, "fetch_api_models", lambda *_a, **_k: None)
    monkeypatch.setattr("hermes_cli.model_cost_guard.expensive_model_warning", lambda *_a, **_k: None)

    client = TestClient(app)
    client.headers[_SESSION_HEADER_NAME] = _SESSION_TOKEN
    return client, home


def _runtime():
    from hermes_cli.runtime_provider import resolve_runtime_provider

    runtime = resolve_runtime_provider()
    return runtime["provider"], runtime["api_mode"], str(runtime["base_url"]).rstrip("/"), runtime["api_key"]


def _switch_to_own_key(client, preset: dict, key: str) -> dict:
    """What product-model-settings.tsx sends for one assistant (lib/own-key.ts switchToOwnKey)."""
    for name, value in ((preset["keyEnv"], key), (preset["baseUrlEnv"], preset["baseUrl"])):
        response = client.put("/api/env", json={"key": name, "value": value})
        assert response.status_code == 200, response.text
    response = client.post(
        "/api/model/set", json={"scope": "main", "provider": preset["provider"], "model": preset["models"][0]})
    assert response.status_code == 200, response.text
    assert response.json()["ok"] is True, response.json()
    return response.json()


def _relay_slug(client) -> str:
    """What the page looks up before switching back (lib/own-key.ts relayProvider): the row on the relay's address."""
    response = client.get("/api/model/options", params={"explicit_only": "1"})
    assert response.status_code == 200, response.text
    providers = response.json()["providers"]
    on_relay = [row for row in providers if str(row.get("api_url") or "").rstrip("/").lower() == RELAY.lower()]
    assert len(on_relay) == 1, [(row.get("slug"), row.get("api_url")) for row in providers]
    return on_relay[0]["slug"]


def test_the_presets_are_the_documented_vendors():
    assert [preset["id"] for preset in PRESETS] == list(VENDORS)


@pytest.mark.parametrize("preset", PRESETS, ids=[preset["id"] for preset in PRESETS])
def test_a_preset_reaches_its_vendors_address_with_the_users_key(engine, preset):
    client, home = engine
    key = KEYS[preset["id"]]

    result = _switch_to_own_key(client, preset, key)

    address, wire = VENDORS[preset["id"]]
    assert result["provider"] == preset["provider"]
    assert _runtime() == (preset["provider"], wire, address, key)
    on_disk = (home / "config.yaml").read_text(encoding="utf-8")
    model_block = on_disk.split("custom_providers:")[0]
    assert key not in on_disk
    assert RELAY_KEY not in model_block


@pytest.mark.parametrize("preset", PRESETS, ids=[preset["id"] for preset in PRESETS])
def test_switching_back_reaches_the_relay_with_the_accounts_key(engine, preset):
    client, home = engine
    _switch_to_own_key(client, preset, KEYS[preset["id"]])

    slug = _relay_slug(client)
    response = client.post("/api/model/set", json={"scope": "main", "provider": slug, "model": "apex-flash"})

    assert response.status_code == 200 and response.json()["ok"] is True, response.text
    provider, wire, address, key = _runtime()
    assert (wire, address, key) == ("chat_completions", RELAY, RELAY_KEY)
    assert provider in {"custom", slug}
    # The user's key stays saved for the next switch, and only in .env.
    assert KEYS[preset["id"]] in (home / ".env").read_text(encoding="utf-8")


def test_switching_back_finds_a_relay_entry_named_otherwise(engine):
    # OneClickSetup named its relay entry APEX; the engine names the provider after the entry, so the shipped
    # name is not on this machine and switching back has to go by the relay's address.
    client, home = engine
    (home / "config.yaml").write_text(SIGNED_IN_CONFIG.replace("name: Apex-nodes.com", "name: APEX"), encoding="utf-8")
    deepseek = next(preset for preset in PRESETS if preset["id"] == "deepseek")
    _switch_to_own_key(client, deepseek, KEYS["deepseek"])

    shipped = client.post(
        "/api/model/set", json={"scope": "main", "provider": "custom:apex-nodes.com", "model": "apex-flash"})
    assert shipped.status_code == 400, shipped.text

    slug = _relay_slug(client)
    assert slug == "custom:apex"
    response = client.post("/api/model/set", json={"scope": "main", "provider": slug, "model": "apex-flash"})
    assert response.status_code == 200 and response.json()["ok"] is True, response.text
    assert _runtime()[1:] == ("chat_completions", RELAY, RELAY_KEY)


def test_the_engine_knows_every_presets_provider_and_variables():
    from hermes_cli.auth import PROVIDER_REGISTRY

    for preset in PRESETS:
        provider = PROVIDER_REGISTRY.get(preset["provider"])
        assert provider is not None, preset["provider"]
        assert provider.auth_type == "api_key"
        assert provider.api_key_env_vars[0] == preset["keyEnv"], preset["id"]


def test_the_minimax_preset_gets_minimaxs_own_handling(engine):
    """hc-1326: M Plan keys live on api.minimax.cn, not on the minimax-cn provider's default host. The address
    the preset resolves to must still get MiniMax's handling: Bearer auth, the betas MiniMax rejects dropped,
    and its own thinking blocks sent back on every turn."""
    from unittest.mock import patch

    from agent.anthropic_adapter import build_anthropic_client
    from agent.anthropic_thinking_policy import anthropic_thinking_route

    client, _home = engine
    preset = next(preset for preset in PRESETS if preset["id"] == "minimax-m-plan")
    _switch_to_own_key(client, preset, KEYS["minimax-m-plan"])
    _provider, _wire, address, key = _runtime()

    with patch("agent.anthropic_adapter._anthropic_sdk") as sdk:
        build_anthropic_client(key, base_url=address)

    kwargs = sdk.Anthropic.call_args[1]
    assert kwargs.get("auth_token") == key and not kwargs.get("api_key")
    assert "fine-grained-tool-streaming" not in kwargs.get("default_headers", {}).get("anthropic-beta", "")
    assert anthropic_thinking_route(address, preset["models"][0]) == "minimax"
