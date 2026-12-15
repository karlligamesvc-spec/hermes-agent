"""ApexNodes hc-1400: installed plugins are not updated unattended unless the user turns it on.

Upstream v1.0.4 (3250cf5eae) turned ``plugins.auto_apply`` on for every install that never chose: the
gateway's daily plugin check then applies catalog re-pins and pulls tracked Git plugins on its own, through
the same scan/consent pipeline as ``hermes plugins update``. In APEX that gateway runs inside every Desktop
engine and every cloud container, so a plugin the user once installed would be fetched from GitHub and
replaced with new code each day, without anyone asking (in China the fetch mostly fails and is retried
daily). The plugins APEX ships (apex-overlay, apexnodes-*) are part of the engine tree and never move this way.

The fork keeps the unset value off. Everything else stays upstream's: the daily check still runs and reports
what it found (``plugins.auto_update_check_hours``), ``hermes plugins update`` applies an update now, and
``hermes plugins auto-update on`` (or the dashboard's switch) writes ``plugins.auto_apply: true``, which wins.

Read in place by ``hermes_cli.config_defaults`` (the merged default) and
``hermes_cli.plugins_cadence.auto_apply_enabled`` (an unset or unreadable-as-a-word value), each tolerating
a tree without this package.
"""

from __future__ import annotations

#: Upstream v1.0.4's ``plugins.auto_apply`` when config.yaml does not set it.
UPSTREAM_AUTO_APPLY = True
#: The fork's: off, so no plugin changes under the user without being asked.
AUTO_APPLY = False
