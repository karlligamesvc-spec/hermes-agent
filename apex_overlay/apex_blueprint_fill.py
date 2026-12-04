"""hc-1321 jobs made from APEX's automation templates see their previous report; a blank optional field
means its default.

APEX's templates (``plugins/apexnodes-automation-blueprints``, keyed
``apexnodes-automation-blueprints:<key>``) compare each run with the one before: videos posted since the
last check, price and stock against the last record, this week against last week's suggestions.
Upstream's ``AutomationBlueprint`` has no ``context_from`` field, so a job filled from a template never
sees its own earlier output. For an APEX template tagged ``continuity`` this seam adds
``context_from=["self"]`` (what the cronjob tool's ``continuity=true`` stores) to the job spec
``fill_blueprint`` returns; the scheduler then puts the job's latest non-silent report in front of each
run's prompt.

The same wrapper reads a blank field of an APEX template (empty or only spaces) the way the form means
it. An optional field gets its default: upstream's ``fill_blueprint`` leaves a blank optional slot out
and then fails formatting the prompt that uses it, so clearing 「账号定位或风格」 would refuse the whole
form. A required field filled with spaces counts as missing, so the form names the field instead of
storing a job with nothing to watch.

Patch points, armed with ``post_import.when_imported`` (plugin discovery never imports them):

* ``cron.blueprint_catalog.fill_blueprint``. Both create paths import it when they run: Desktop's
  ``POST /api/cron/blueprints/instantiate`` and ``/blueprint <key> field=value``. Listing the templates
  runs plugin discovery first, so the patch is in place before an APEX template can be picked.
* ``hermes_cli.blueprint_cmd.build_blueprint_seed``. ``/blueprint <key>`` without values asks the agent
  to create the job with the cronjob tool; for these templates the request also asks for
  ``continuity=true``.

Upstream's templates and other plugins' templates are left exactly as they were.
"""

from __future__ import annotations

import functools
import logging
from types import ModuleType
from typing import Any

from apex_overlay import post_import

logger = logging.getLogger(__name__)

# The plugin that registers APEX's templates (its plugin.yaml name) and the tag it puts on a template
# whose runs compare with the previous report.
TEMPLATES_PLUGIN = "apexnodes-automation-blueprints"
CONTINUITY_TAG = "continuity"

_CATALOG_MODULE = "cron.blueprint_catalog"
_COMMAND_MODULE = "hermes_cli.blueprint_cmd"
_MARK = "_apex_blueprint_fill"
SEED_CONTINUITY_LINE = (
    "Also pass continuity=true in that create call, so each run sees the previous run's report."
)


def _is_apex_template(blueprint: Any) -> bool:
    return getattr(blueprint, "plugin", "") == TEMPLATES_PLUGIN


def _keeps_previous_report(blueprint: Any) -> bool:
    return _is_apex_template(blueprint) and CONTINUITY_TAG in (getattr(blueprint, "tags", ()) or ())


def _blank(value: Any) -> bool:
    return value is None or (isinstance(value, str) and not value.strip())


def _with_defaults(blueprint: Any, values: Any) -> Any:
    """``values`` with a blank optional field set to its default and a blank required field to ``""``
    (which upstream reports as missing)."""
    if not isinstance(values, dict):
        return values
    filled = dict(values)
    for slot in blueprint.slots:
        if slot.name not in filled or not _blank(filled[slot.name]):
            continue
        if not slot.optional:
            filled[slot.name] = ""
        elif not _blank(slot.default):
            filled[slot.name] = slot.default
    return filled


def _install_fill(module: ModuleType) -> bool:
    fill = getattr(module, "fill_blueprint", None)
    if fill is None:
        logger.error("apex-overlay: cron.blueprint_catalog has no fill_blueprint to patch")
        return False
    if getattr(fill, _MARK, False):
        return True

    @functools.wraps(fill)
    def fill_apex_template(blueprint, values, *args, **kwargs):
        if not _is_apex_template(blueprint):
            return fill(blueprint, values, *args, **kwargs)
        spec = fill(blueprint, _with_defaults(blueprint, values), *args, **kwargs)
        if _keeps_previous_report(blueprint):
            spec["context_from"] = ["self"]
        return spec

    setattr(fill_apex_template, _MARK, True)
    module.fill_blueprint = fill_apex_template
    return True


def _install_seed(module: ModuleType) -> bool:
    seed = getattr(module, "build_blueprint_seed", None)
    if seed is None:
        logger.error("apex-overlay: hermes_cli.blueprint_cmd has no build_blueprint_seed to patch")
        return False
    if getattr(seed, _MARK, False):
        return True

    @functools.wraps(seed)
    def seed_with_continuity(blueprint):
        text = seed(blueprint)
        return f"{text}\n{SEED_CONTINUITY_LINE}" if _keeps_previous_report(blueprint) else text

    setattr(seed_with_continuity, _MARK, True)
    module.build_blueprint_seed = seed_with_continuity
    return True


def apply() -> bool:
    fill = post_import.when_imported(_CATALOG_MODULE, _install_fill)
    seed = post_import.when_imported(_COMMAND_MODULE, _install_seed)
    return fill and seed
