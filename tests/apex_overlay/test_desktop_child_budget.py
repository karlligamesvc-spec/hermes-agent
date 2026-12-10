"""APEX Desktop's subagent step limit survives v1.0.0's config migration 57 (hc-1344).

Step 57 deletes a ``delegation.max_iterations`` still equal to 250, upstream's old default. 250
is also APEX Desktop's own product value (hc-837), so without the seam every existing Desktop
install would lose its cap on the first boot of a v1 engine
(``apex_overlay/desktop_child_budget.py``). These tests run the real ``migrate_config`` over the
seed block the Desktop actually writes (``tests/_fixtures/apex_desktop_seed.py``).
"""

from __future__ import annotations

import os
import re
from pathlib import Path
from unittest.mock import patch

import hermes_yaml as yaml
import pytest

from apex_overlay.desktop_child_budget import DESKTOP_BUDGET_MARKER, keeps_child_budget
from tests._fixtures.apex_desktop_seed import APEX_MANAGED_TS, desktop_seed_block


def _migrate(home: Path, text: str) -> dict:
    from hermes_cli.config import migrate_config

    home.mkdir()
    (home / "config.yaml").write_text(text, encoding="utf-8")
    with patch.dict(os.environ, {"HERMES_HOME": str(home)}, clear=False):
        results = migrate_config(interactive=False, quiet=True)
    assert results.get("failed_step") is None, results
    return yaml.safe_load((home / "config.yaml").read_text(encoding="utf-8"))


def test_the_seed_block_carries_the_cap_and_the_marker_this_seam_reads():
    seed = yaml.safe_load(desktop_seed_block())
    assert seed["delegation"]["max_iterations"] == 250
    assert keeps_child_budget(seed)
    key = re.search(r"const APEX_BUDGET_DEFAULTS_VERSION_KEY = '([^']+)'", APEX_MANAGED_TS.read_text(encoding="utf-8"))
    assert key and key.group(1) == DESKTOP_BUDGET_MARKER


@pytest.mark.parametrize("stamp", [56, None], ids=["existing-install-upgrading-to-v1", "fresh-unstamped-seed"])
def test_a_desktop_home_keeps_its_250_through_the_v1_migration(tmp_path, stamp):
    from hermes_cli.config_version_stamp import read_config_version_stamp

    stamped = "" if stamp is None else f"_config_version: {stamp}\n"
    migrated = _migrate(tmp_path / "desktop", stamped + desktop_seed_block())

    assert migrated["delegation"]["max_iterations"] == 250
    with patch.dict(os.environ, {"HERMES_HOME": str(tmp_path / "desktop")}, clear=False):
        current, latest = read_config_version_stamp()
    assert latest >= 57 and current == latest  # step 57 was due and the file is past it


def test_without_the_desktop_marker_upstreams_step_still_clears_the_old_default(tmp_path):
    """Landing check for the test above: the same seed, minus the marker, loses its 250."""
    seed = desktop_seed_block()
    assert f"\n{DESKTOP_BUDGET_MARKER}: 2\n" in seed
    migrated = _migrate(tmp_path / "plain", "_config_version: 56\n" + seed.replace(f"{DESKTOP_BUDGET_MARKER}: 2\n", ""))
    assert "max_iterations" not in migrated["delegation"]


@pytest.mark.parametrize(("config", "keeps"), [
    ({DESKTOP_BUDGET_MARKER: 2, "delegation": {"max_iterations": 250}}, True),
    ({"delegation": {"max_iterations": 250}}, False),
    ({DESKTOP_BUDGET_MARKER: None}, False),
    ([], False),
])
def test_keeps_child_budget_reads_only_the_desktop_marker(config, keeps):
    assert keeps_child_budget(config) is keeps
