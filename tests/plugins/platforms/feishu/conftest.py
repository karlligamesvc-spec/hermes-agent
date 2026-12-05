"""ApexNodes hc-1318: bootstrap for the official Feishu plugin tests (hermes-official-plugins
``feishu/tests`` at the catalog pin, see ``apex_overlay/bundled_im_plugins.py``), run against the copy the
fork bundles at ``plugins/platforms/feishu``.

The tests import the plugin as ``feishu_plugin``. Here that name is the bundled package itself, with each
submodule aliased under it, so a test and ``patch("feishu_plugin.<module>.<name>")`` reach one module and one
adapter class, and the platform entry registered below comes from it. Core's plugin discovery imports its own
copy (``hermes_plugins.<slug>.*``, as in production): a test that runs discovery patches the module its registry
entry names. The fixtures follow the official conftest; its
plugin-root collection guard is not needed, as these tests live outside the plugin directory.
"""

from __future__ import annotations

import importlib
import importlib.util
import os
import pkgutil
import sys
from pathlib import Path

import pytest

PACKAGE = "feishu_plugin"
BUNDLED = "plugins.platforms.feishu"

# Shared test helpers (``feishu_helpers``, ``approval_helpers``, ``dead_profile_home``) import by module name.
sys.path.insert(0, str(Path(__file__).resolve().parent))


def _alias_bundled_package() -> None:
    package = importlib.import_module(BUNDLED)
    sys.modules.setdefault(PACKAGE, package)
    for info in pkgutil.walk_packages(package.__path__, prefix=f"{BUNDLED}."):
        sys.modules.setdefault(PACKAGE + info.name[len(BUNDLED):], importlib.import_module(info.name))


def _ensure_platform_registered() -> None:
    from gateway.platform_registry import PlatformEntry, platform_registry

    module = importlib.import_module(f"{PACKAGE}.register")
    if module.core_ships_feishu() or platform_registry.is_registered("feishu"):
        return
    platform_registry.register(PlatformEntry(source="plugin", **module.platform_kwargs()))


_alias_bundled_package()
_ensure_platform_registered()


def pytest_collection_modifyitems(config, items):
    """Tests that pin the plugin's own registry entry do not apply on a core with a second, built-in Feishu."""
    if not importlib.import_module(f"{PACKAGE}.register").core_ships_feishu():
        return
    skip = pytest.mark.skip(reason="this Hermes core ships another Feishu; the plugin is inert")
    for item in items:
        if item.get_closest_marker("plugin_registry"):
            item.add_marker(skip)


def pytest_configure(config):
    config.addinivalue_line("markers", "plugin_registry: needs the plugin's own registry entry (core without Feishu)")


@pytest.fixture(scope="session", autouse=True)
def _bind_lark_sdk_globals_when_installed():
    """Bind the adapter's lark SDK globals once per session: it defers ``import lark_oapi`` to first use, and
    many tests inject a mock client and call send paths that read those globals.

    Without the SDK (the fork's CI does not install the [feishu] extra), a test module puts stand-ins under
    ``lark_oapi`` and binds its own; ``find_spec`` raises on such a module (no ``__spec__``), so only a real
    SDK is bound here (hc-1318)."""
    present = sys.modules.get("lark_oapi")
    if present is not None:
        installed = getattr(present, "__spec__", None) is not None
    else:
        installed = importlib.util.find_spec("lark_oapi") is not None
    if installed:
        importlib.import_module(f"{PACKAGE}.adapter")._load_lark_oapi()
    yield


_ENV_PREFIXES = ("FEISHU_",)


@pytest.fixture(autouse=True)
def _isolated_hermes_home(tmp_path, monkeypatch):
    """Every test gets its own HERMES_HOME and no inherited Feishu env (``setenv`` only: patching
    ``get_hermes_home`` leaks into modules first imported during the test)."""
    home = tmp_path / ".hermes-home"
    home.mkdir()
    monkeypatch.setenv("HERMES_HOME", str(home))
    for name in [n for n in os.environ if n.startswith(_ENV_PREFIXES)]:
        monkeypatch.delenv(name, raising=False)
    yield home
