"""ApexNodes hc-1318: bootstrap for the official Weixin plugin tests (hermes-official-plugins
``weixin/tests`` at the catalog pin, see ``apex_overlay/bundled_im_plugins.py``), run against the copy the
fork bundles at ``plugins/platforms/weixin``.

The tests import the plugin as ``weixin_plugin``. Here that name is the bundled package itself, with each
submodule aliased under it, so a test and ``patch("weixin_plugin.<module>.<name>")`` reach one module and one
adapter class, and the platform entry registered below comes from it. Core's plugin discovery imports its own
copy (``hermes_plugins.<slug>.*``, as in production): a test that runs discovery patches the module its registry
entry names. The fixtures follow the official conftest; its
plugin-root collection guard is not needed, as these tests live outside the plugin directory.
"""

from __future__ import annotations

import importlib
import os
import pkgutil
import sys

import pytest

PACKAGE = "weixin_plugin"
BUNDLED = "plugins.platforms.weixin"


def _alias_bundled_package() -> None:
    package = importlib.import_module(BUNDLED)
    sys.modules.setdefault(PACKAGE, package)
    for info in pkgutil.walk_packages(package.__path__, prefix=f"{BUNDLED}."):
        sys.modules.setdefault(PACKAGE + info.name[len(BUNDLED):], importlib.import_module(info.name))


def _ensure_platform_registered() -> None:
    from gateway.platform_registry import PlatformEntry, platform_registry

    module = importlib.import_module(f"{PACKAGE}.adapter")
    if module.core_ships_weixin() or platform_registry.is_registered(module.PLATFORM_NAME):
        return
    platform_registry.register(PlatformEntry(source="plugin", **module.platform_kwargs()))


_alias_bundled_package()
_ensure_platform_registered()


def pytest_collection_modifyitems(config, items):
    """Tests that pin the plugin's own registry entry do not apply on a core with a second, built-in Weixin."""
    if not importlib.import_module(f"{PACKAGE}.adapter").core_ships_weixin():
        return
    skip = pytest.mark.skip(reason="this Hermes core ships another Weixin; the plugin is inert")
    for item in items:
        if item.get_closest_marker("plugin_registry"):
            item.add_marker(skip)


def pytest_configure(config):
    config.addinivalue_line("markers", "plugin_registry: needs the plugin's own registry entry (core without Weixin)")


_ENV_PREFIXES = ("WEIXIN_",)


@pytest.fixture(autouse=True)
def _isolated_hermes_home(tmp_path, monkeypatch):
    """Every test gets its own HERMES_HOME and no inherited Weixin env (``setenv`` only: patching
    ``get_hermes_home`` leaks into modules first imported during the test)."""
    home = tmp_path / ".hermes-home"
    home.mkdir()
    monkeypatch.setenv("HERMES_HOME", str(home))
    for name in [n for n in os.environ if n.startswith(_ENV_PREFIXES)]:
        monkeypatch.delenv(name, raising=False)
    yield home
