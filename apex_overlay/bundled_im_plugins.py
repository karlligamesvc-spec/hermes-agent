"""ApexNodes hc-1318: Feishu, Weixin and QQ Bot stay bundled in the fork.

hermes-agent v0.23.6 moved these three IM adapters out of core into NousResearch/hermes-official-plugins
(``plugin-catalog/<name>.yaml`` pins the commit). A profile that uses one gets it by ``git clone`` at agent or
gateway start, and a migrated profile has the ``feishu_doc`` / ``feishu_drive`` toolsets rewritten to the
Feishu platform only (``hermes_cli.left_core_migration``).

The fork keeps them in its own tree instead: ``plugins/platforms/<name>`` is the official plugin at the
commit :data:`VENDORED` names, with that repository's MIT notice beside it (``LICENSE``) and its tests in
``tests/plugins/platforms/<name>``. The fork's changes to those copies are marked ``ApexNodes``:

- ``core_ships_feishu`` / ``core_ships_qqbot`` (``register.py``) and ``core_ships_weixin`` (``adapter.py``):
  the bundled copy is not a core-shipped twin to stand down for (``_is_this_copy``);
- ``weixin/adapter.py``: an expired session is reported as retrying until a poll succeeds;
- ``feishu/adapter.py``: the batch maps and their helpers take ``TextBatchKey``, the key type v1.0.4 gave
  the base class's own batch maps (hc-1400; annotations only, the 2.0.0 copy said ``str``);
- ``feishu/tools.py``: a bundled platform loads lazily, and the loader registers its ``provides_tools`` at
  discovery from that module, so the Feishu doc and drive tools exist in every process, as before v0.23.6;
- ``tests/plugins/platforms/<name>/conftest.py`` is the fork's own (the tests import the bundled package).

A platform that is a package of this core has not left core here. :func:`core_bundles` is the test, the
one ``hermes_cli.default_plugins._core_still_ships`` makes for a catalog entry; the in-place hook in
``hermes_cli.left_core_migration.rows.feature_in_use`` answers False for such a row, so nothing is cloned,
no toolset scope is rewritten and no "moved out of core" notice is given. The hook is in place because the
migration runs before plugin discovery, ahead of any apex-overlay seam. The rows themselves stay: their env
lists still keep those credentials out of child processes (``terminal_backends.local_env_policy``), name
the profile channels (``hermes_cli.profile_channels``) and keep ``hermes_cli.catalog_platforms`` from
installing another copy.

Core declared ``feishu_doc`` and ``feishu_drive`` in ``tools/toolsets.py`` until v0.23.6; a plugin tool added to
a core toolset took the toolset's scope, on for Feishu only. As plugin toolsets, one tool registered without
``default_platforms`` (the APEX Feishu doc and bitable writers) turns the whole toolset on for every platform.
:func:`apply` keeps core's scope for the toolsets of a platform that is still bundled here
(:func:`keep_core_toolset_scope`); a platform's saved ``platform_toolsets`` list still turns them on wherever it
names them.

Re-vendoring: when an upstream sync moves a catalog pin, copy that plugin from the new commit, re-apply the
``ApexNodes`` changes and update :data:`VENDORED`; ``tests/apex_overlay/test_bundled_im_plugins.py`` fails
until it matches the catalog. A sync that does not re-vendor keeps the entry's ``sha``, ``version`` and
``image`` at :data:`VENDORED`'s pin instead: the catalog describes the copy this tree ships, never a newer one.
"""

from __future__ import annotations

import functools

# platform -> (hermes-official-plugins commit, plugin version) of the copy in plugins/platforms/<platform>.
VENDORED: dict[str, tuple[str, str]] = {
    "feishu": ("e4bebe24b33aabd1680aec8409b6d79699b3a8d0", "2.0.0"),
    "weixin": ("d491bd91ef74d7e8791b1dda7d9600ca1a26add5", "2.0.0"),
    "qqbot": ("e4bebe24b33aabd1680aec8409b6d79699b3a8d0", "2.0.0"),
}


def core_bundles(platform: str) -> bool:
    """*platform* is a package of this core's bundled platform plugins (``plugins/platforms/<platform>``)."""
    if not platform:
        return False
    from hermes_cli.plugins import get_bundled_plugins_dir
    return (get_bundled_plugins_dir() / "platforms" / platform / "__init__.py").is_file()


def keep_core_toolset_scope(scoped: dict[str, frozenset[str]]) -> dict[str, frozenset[str]]:
    """*scoped* (toolset -> the platforms it defaults on for, ``get_plugin_toolset_default_platforms``) with each
    bundled platform's own toolsets on for that platform: a left-core row that core carried on its own platform
    only (``own_platform_only``) and whose platform is still bundled here keeps that platform in the scope,
    alongside the platforms its tools named. A tool that named none no longer turns the toolset on everywhere."""
    from hermes_cli.left_core_migration.rows import LEFT_CORE
    kept = dict(scoped)
    for feature in LEFT_CORE:
        if feature.own_platform_only and core_bundles(feature.platform):
            for toolset in feature.toolsets:
                kept[toolset] = scoped.get(toolset, frozenset()) | {feature.platform}
    return kept


def apply() -> bool:
    """Wrap ``hermes_cli.plugins.get_plugin_toolset_default_platforms`` with :func:`keep_core_toolset_scope`.
    Its callers look it up on the module when they call it. Idempotent."""
    from hermes_cli import plugins
    current = plugins.get_plugin_toolset_default_platforms
    if getattr(current, "_apex_keeps_core_toolset_scope", False):
        return True

    @functools.wraps(current)
    def get_plugin_toolset_default_platforms() -> dict[str, frozenset[str]]:
        return keep_core_toolset_scope(current())

    get_plugin_toolset_default_platforms._apex_keeps_core_toolset_scope = True
    plugins.get_plugin_toolset_default_platforms = get_plugin_toolset_default_platforms
    return True
