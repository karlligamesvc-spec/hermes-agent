"""ApexNodes hc-1344: a catalog plugin marked ``default`` installs on its own only when APEX lists it.

Upstream installs every official/verified catalog entry marked ``default`` without being asked: at boot
(``hermes_cli.boot_bootstrap``), after ``hermes update``, from the detached pass ``serve`` and the gateway
start launch, from ``hermes_cli.default_plugins ensure`` (Docker stage2, upstream's Desktop, ``profile
create``) and, for a platform whose credentials a profile has, at gateway start
(``hermes_cli.catalog_platforms``). The live catalog decides the list, so a default added upstream reaches
every APEX Desktop and cloud container with no fork change: Hermes Mobile's connector (#165323, a default
from 0.23.6) and, on this core, the Google model provider (``default: ">=1.0.0"``). Each is a git clone
from GitHub plus a dependency generation, which in China mostly fails and is retried at every start; APEX's
mobile direction is its own H5 / Android app, not Hermes Mobile.

APEX installs none of them unless :data:`ALLOWED` names it. Every one of those paths picks its entries
through ``hermes_cli.default_plugins._filter_defaults``, which asks :func:`allows` in place: the detached
installer and boot run before plugin discovery, so a seam applied there would not be in force yet. A user
can still install any catalog plugin by hand (``hermes plugins install <name>``). The IM platforms APEX
serves are bundled in this tree (:mod:`apex_overlay.bundled_im_plugins`), not catalog installs.

To let a catalog default install by itself, add its name here with the reason, and
``tests/apex_overlay/test_default_plugin_allowlist.py``'s expected set with it.
"""

from __future__ import annotations

# Catalog defaults APEX installs by itself: none.
ALLOWED: frozenset[str] = frozenset()


def allows(name: str) -> bool:
    """The catalog default *name* may install without being asked."""
    return name in ALLOWED
