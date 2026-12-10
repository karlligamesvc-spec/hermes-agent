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


@pytest.fixture(autouse=True)
def _apex_upstream_defaults(request, monkeypatch):
    undo = None
    if restore := upstream_default_for(request.node.path):
        undo = restore(monkeypatch)  # a restore made outside the test's monkeypatch returns its undo
    yield
    if undo is not None:
        undo()
