"""hc-1344: no catalog plugin installs by itself unless APEX lists it (apex_overlay/default_plugin_allowlist.py).

Run against the catalog this tree ships (plugin-catalog/*.yaml). On this core upstream installs Hermes
Mobile's connector and the Google model provider in every home; Weixin and QQ Bot are catalog defaults too,
but stand down because the fork bundles them (apex_overlay/bundled_im_plugins.py). Each test first proves
upstream's choice is there to remove, then that APEX's is empty.
"""

from __future__ import annotations

from pathlib import Path

import pytest

from apex_overlay import default_plugin_allowlist
from hermes_cli import default_plugins, plugin_catalog
from hermes_cli.left_core_migration import migrate as lcm_migrate

UPSTREAM_PICKS_HERE = {"google", "hermes-mobile-app-connector"}


@pytest.fixture
def shipped_catalog(monkeypatch):
    """The live and cached catalog reads answer with the in-tree catalog: no network."""
    entries = plugin_catalog.load_catalog()
    monkeypatch.setattr(plugin_catalog, "load_catalog_live", lambda: entries)
    monkeypatch.setattr(plugin_catalog, "load_catalog_cached", lambda *args, **kwargs: entries)
    return entries


@pytest.fixture
def installs(monkeypatch):
    monkeypatch.delenv("HERMES_DISABLE_LAZY_INSTALLS", raising=False)  # the suite turns fetching off
    calls: list[str] = []

    def install_into(home, consent=None):
        def install(name, discard=None):
            calls.append(name)
            (home / "plugins" / name).mkdir(parents=True, exist_ok=True)
            return {"ok": True}
        return install
    monkeypatch.setattr(lcm_migrate, "_install_into", install_into)
    return calls


def _upstream(monkeypatch):
    monkeypatch.setattr(default_plugin_allowlist, "allows", lambda name: True)


def test_apex_lists_no_catalog_default():
    assert default_plugin_allowlist.ALLOWED == frozenset()


@pytest.mark.parametrize("pick", ["default_entries", "_cached_default_entries"])
def test_no_catalog_default_is_picked(shipped_catalog, monkeypatch, pick):
    """The live read (boot, update, ensure, gateway start) and the cached read (startup fast paths)."""
    def picked():
        return {entry.name for entry in getattr(default_plugins, pick)()}

    with monkeypatch.context() as upstream:
        _upstream(upstream)
        assert picked() == UPSTREAM_PICKS_HERE
    assert picked() == set()


def test_a_home_gets_no_catalog_default_installed(tmp_path, shipped_catalog, installs, monkeypatch):
    home = tmp_path / "home"
    home.mkdir()

    assert default_plugins.install_defaults(home) == {"installed": [], "owed": []}
    assert installs == []
    assert not (home / "plugins").exists()

    other = tmp_path / "other"
    other.mkdir()
    _upstream(monkeypatch)
    assert sorted(default_plugins.install_defaults(other)["installed"]) == sorted(UPSTREAM_PICKS_HERE)


def test_a_listed_default_installs(tmp_path, shipped_catalog, installs, monkeypatch):
    monkeypatch.setattr(default_plugin_allowlist, "ALLOWED", frozenset({"google"}))
    home = tmp_path / "home"
    home.mkdir()

    assert default_plugins.install_defaults(home)["installed"] == ["google"]
    assert installs == ["google"]


def test_the_hook_sits_where_every_installer_picks_its_defaults():
    """The detached installer and boot run before plugin discovery, so the check is an in-place hook in
    _filter_defaults, not a seam applied at discovery: a fresh interpreter that never loads a plugin
    still filters."""
    import subprocess
    import sys

    repo = Path(__file__).resolve().parents[2]
    code = (
        "from hermes_cli import default_plugins, plugin_catalog\n"
        "print(sorted(e.name for e in default_plugins._filter_defaults(plugin_catalog.load_catalog())))\n"
    )
    out = subprocess.run([sys.executable, "-c", code], cwd=repo, capture_output=True, text=True, timeout=120,
                         check=True)
    assert out.stdout.strip() == "[]", out.stderr[-2000:]
