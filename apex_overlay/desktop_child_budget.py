"""APEX Desktop keeps its per-subagent step limit through v1.0.0's config migration 57 (hc-1344).

Upstream v1.0.0 (#164764) leaves subagents uncapped by default. Its migration step 57 deletes a
``delegation.max_iterations`` that still equals the old default, 250, and keeps any other value as
the user's own choice. APEX Desktop seeds exactly 250 as its product value (hc-837,
``APEX_PRODUCT_DEFAULTS`` in ``apps/desktop/electron/apex-managed.ts``). So on the first boot of a
v1 engine the step would take the cap away from every existing Desktop install. The Electron
guard only adds it back the next time it runs: two seconds later for the watched root config, at
the next launch for a named profile. A runaway subagent spends relay credit in between.

A config carrying the Desktop's budget marker (``_apex_budget_defaults_version``, written by the
seed and by every guard pass) got its 250 from APEX, not from upstream's old default, so the step
leaves it. Every other config (cloud, plain CLI) gets upstream's step unchanged.

Hooked in place in ``hermes_cli/config_migrations.py`` (``_spare_desktop_child_budget``, the wrapper
around step 57), because migrations run at boot, before plugin discovery could apply a seam.
"""

from __future__ import annotations

from typing import Any

#: The key apps/desktop/electron/apex-managed.ts (``APEX_BUDGET_DEFAULTS_VERSION_KEY``) writes into
#: every Desktop home's config.yaml.
DESKTOP_BUDGET_MARKER = "_apex_budget_defaults_version"


def keeps_child_budget(config: Any) -> bool:
    """*config* (a whole raw config.yaml mapping) holds APEX Desktop's own subagent step limit."""
    return isinstance(config, dict) and config.get(DESKTOP_BUDGET_MARKER) is not None
