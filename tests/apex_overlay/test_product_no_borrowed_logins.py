"""APEX product mode never borrows the Claude Code or Codex CLI login: the engine with the Desktop's own seed.

The engine default ``auth.adopt_external_logins: true`` reads the user's Claude Code login (the macOS Keychain
item "Claude Code-credentials" and ``~/.claude/.credentials.json``) whenever it needs an Anthropic credential
and has none of its own. On an APEX Desktop that happened every time the chat page asked for the model list:
``model.options`` → ``list_authenticated_providers`` → ``_overlay_has_creds`` → ``read_claude_code_credentials``.
A user on 「使用自己的密钥」 could then pick the Anthropic row, and the engine would call api.anthropic.com
with that subscription token and rotate it.

APEX Desktop now writes ``auth.adopt_external_logins: false`` as a product default (``APEX_PRODUCT_DEFAULTS`` and
``SEED_PRODUCT_DEFAULTS_BLOCK`` in apps/desktop/electron/apex-managed.ts; apex-no-borrowed-logins.test.ts covers
the seed and the boot-time fill). These tests take that seed block from the TypeScript source, give it to the
engine as config.yaml, and count the calls that reach the two stores:

* the Keychain reader (``_read_claude_code_credentials_from_keychain``), replaced by a counting fake;
* the credentials file, counted where it is opened (``_load_json_if_exists`` on that path).

Each entry a Desktop reaches runs twice. With the seed as written, both counts stay 0. With the same seed minus
its two ``auth`` lines (what every install had before), both counts are at least 1: that arm proves the fakes sit
on the path, so the 0 is not an accident of the test set-up. The Codex CLI take-over has the same two arms.
"""

from __future__ import annotations

import json
import os
import re
import time
from pathlib import Path

import pytest

import hermes_yaml as yaml
from agent import anthropic_credentials as ac
from agent import credential_sources

_ROOT = Path(__file__).resolve().parents[2]
_MANAGED_TS = _ROOT / "apps" / "desktop" / "electron" / "apex-managed.ts"
_KEY_LINES = "auth:\n  adopt_external_logins: false\n"
# seedDefaultModelConfig's own-key model block: the mode in which a user can open the full model picker.
_OWN_KEY_MODEL = "model:\n  default: deepseek-v4-flash\n  provider: deepseek\n  disabled_providers:\n    - copilot\n"
_LITERAL = re.compile(r"""^\s+(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)")(?: \+)?$""")


def _desktop_seed_block() -> str:
    """``SEED_PRODUCT_DEFAULTS_BLOCK`` as the Desktop writes it: the constant's string literals, joined."""
    source = _MANAGED_TS.read_text(encoding="utf-8")
    start = source.index("const SEED_PRODUCT_DEFAULTS_BLOCK =\n")
    lines = source[start:source.index("\n\n", start)].splitlines()[1:]
    parts = []
    for line in lines:
        match = _LITERAL.match(line)
        assert match, f"not a string literal line in SEED_PRODUCT_DEFAULTS_BLOCK: {line!r}"
        parts.append((match.group(1) if match.group(1) is not None else match.group(2)).replace("\\n", "\n"))
    return "".join(parts)


def _seed_before_this_key() -> str:
    """The same block without the key: what a Desktop seeded until now, and the engine default at work."""
    seed = _desktop_seed_block()
    assert seed.count(_KEY_LINES) == 1
    return seed.replace(_KEY_LINES, "")


@pytest.fixture
def stores(tmp_path, monkeypatch):
    """A Claude Code login that is valid for six more hours, in a folder of its own, with both readers counted."""
    claude_dir = tmp_path / "claude"
    claude_dir.mkdir()
    cred_file = claude_dir / ".credentials.json"
    cred_file.write_text(json.dumps({"claudeAiOauth": {
        "accessToken": "sk-ant-oat01-borrowed", "refreshToken": "sk-ant-ort01-borrowed",
        "expiresAt": int((time.time() + 6 * 3600) * 1000), "scopes": ["user:inference"]}}), encoding="utf-8")
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(claude_dir))
    for name in ("ANTHROPIC_API_KEY", "ANTHROPIC_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(credential_sources, "_notice_logged", False, raising=False)
    (Path(os.environ["HERMES_HOME"]) / ".env").write_text("", encoding="utf-8")

    calls = {"keychain": 0, "file": 0}

    def keychain_reader():  # finds no Keychain item (returns None); the file above is the login
        calls["keychain"] += 1

    real_load = ac._load_json_if_exists

    def counting_load(path, what):
        if Path(path) == cred_file:
            calls["file"] += 1
        return real_load(path, what)

    monkeypatch.setattr(ac, "_read_claude_code_credentials_from_keychain", keychain_reader)
    monkeypatch.setattr(ac, "_load_json_if_exists", counting_load)
    return calls


def _write_config(seed_block: str) -> None:
    (Path(os.environ["HERMES_HOME"]) / "config.yaml").write_text(_OWN_KEY_MODEL + seed_block, encoding="utf-8")


def _model_list(explicit_only: bool) -> bool:
    """``model.options`` / ``GET /api/model/options``: is there an Anthropic row to pick?"""
    from hermes_cli.inventory import build_model_options_payload, load_picker_context
    rows = build_model_options_payload(load_picker_context(), explicit_only=explicit_only)["providers"]
    return any(row["slug"] == "anthropic" for row in rows)


def _provider_card() -> bool:
    """``GET /api/providers/oauth``: does the "claude-code" card say connected?"""
    from hermes_cli.web_server_oauth import _claude_code_only_status
    return bool(_claude_code_only_status()["logged_in"])


def _turn_token() -> bool:
    """A chat turn, a 401 retry, an auxiliary task or the usage line on the anthropic provider."""
    return ac.resolve_anthropic_token() == "sk-ant-oat01-borrowed"


_ENTRIES = {
    "model list": lambda: _model_list(False),
    "model list, explicit rows only": lambda: _model_list(True),
    "provider card": _provider_card,
    "turn token": _turn_token,
}


def test_the_desktop_seed_turns_the_engine_switch_off():
    """The block the Desktop writes parses to the boolean the engine checks, and the engine reads it as off."""
    seed = _desktop_seed_block()
    assert yaml.safe_load(seed)["auth"] == {"adopt_external_logins": False}
    assert yaml.safe_load(seed)["agent"]["max_turns"] == 500  # the whole block came through, not one line

    _write_config(seed)
    assert credential_sources.adopt_external_logins_enabled() is False
    _write_config(_seed_before_this_key())
    assert credential_sources.adopt_external_logins_enabled() is True


@pytest.mark.parametrize("entry", _ENTRIES)
def test_with_the_desktop_seed_nothing_reads_the_claude_code_login(stores, entry):
    _write_config(_desktop_seed_block())

    assert _ENTRIES[entry]() is False  # no Anthropic row, no connected card, no token
    assert stores == {"keychain": 0, "file": 0}


@pytest.mark.parametrize("entry", _ENTRIES)
def test_without_the_key_the_same_entry_reads_both_stores(stores, entry):
    """The control: the engine default borrows the login, through the very readers the test counts."""
    _write_config(_seed_before_this_key())

    assert _ENTRIES[entry]() is True
    assert stores["keychain"] >= 1 and stores["file"] >= 1


def test_the_codex_cli_login_is_taken_over_only_without_the_key(monkeypatch):
    """The other borrowed login: when Hermes' own Codex refresh fails, the engine default imports
    ``~/.codex/auth.json``. With the Desktop seed the import is never called."""
    from hermes_cli import auth
    from hermes_cli.auth_codex import _recover_codex_tokens_from_cli

    imports = []

    def import_codex_cli_tokens():  # finds no Codex CLI login (returns None)
        imports.append(1)

    monkeypatch.setattr(auth, "_import_codex_cli_tokens", import_codex_cli_tokens)
    monkeypatch.setattr(credential_sources, "_notice_logged", False, raising=False)

    _write_config(_desktop_seed_block())
    assert _recover_codex_tokens_from_cli("relogin_required") is None
    assert imports == []

    _write_config(_seed_before_this_key())
    assert _recover_codex_tokens_from_cli("relogin_required") is None
    assert imports == [1]
