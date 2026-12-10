"""APEX Desktop's subagent step limit survives v1.0.0's config migration 57 (hc-1344).

Step 57 deletes a ``delegation.max_iterations`` still equal to 250, upstream's old default. 250
is also APEX Desktop's own product value (hc-837), so without the seam every existing Desktop
install would lose its cap on the first boot of a v1 engine
(``apex_overlay/desktop_child_budget.py``). These tests run the real ``migrate_config`` over the
seed block the Desktop actually writes, read out of ``apps/desktop/electron/apex-managed.ts``.
"""

from __future__ import annotations

import os
import re
from pathlib import Path
from unittest.mock import patch

import hermes_yaml as yaml
import pytest

from apex_overlay.desktop_child_budget import DESKTOP_BUDGET_MARKER, keeps_child_budget

APEX_MANAGED_TS = Path(__file__).resolve().parents[2] / "apps/desktop/electron/apex-managed.ts"


def _js_string(literal: str) -> str:
    return re.sub(r"\\(.)", lambda m: "\n" if m.group(1) == "n" else m.group(1), literal)


def _desktop_seed_block() -> str:
    """SEED_PRODUCT_DEFAULTS_BLOCK as the Desktop writes it: the concatenated string literals."""
    source = APEX_MANAGED_TS.read_text(encoding="utf-8")
    start = source.index("const SEED_PRODUCT_DEFAULTS_BLOCK =\n") + len("const SEED_PRODUCT_DEFAULTS_BLOCK =\n")
    parts = []
    for line in source[start:].splitlines():
        found = re.fullmatch(r"\s*(['\"])(.*)\1(\s*\+)?", line)
        assert found, f"unexpected line in SEED_PRODUCT_DEFAULTS_BLOCK: {line!r}"
        parts.append(_js_string(found.group(2)))
        if not found.group(3):
            return "".join(parts)
    raise AssertionError("SEED_PRODUCT_DEFAULTS_BLOCK has no last line")


def _migrate(home: Path, text: str) -> dict:
    from hermes_cli.config import migrate_config

    home.mkdir()
    (home / "config.yaml").write_text(text, encoding="utf-8")
    with patch.dict(os.environ, {"HERMES_HOME": str(home)}, clear=False):
        results = migrate_config(interactive=False, quiet=True)
    assert results.get("failed_step") is None, results
    return yaml.safe_load((home / "config.yaml").read_text(encoding="utf-8"))


def test_the_seed_block_carries_the_cap_and_the_marker_this_seam_reads():
    seed = yaml.safe_load(_desktop_seed_block())
    assert seed["delegation"]["max_iterations"] == 250
    assert keeps_child_budget(seed)
    key = re.search(r"const APEX_BUDGET_DEFAULTS_VERSION_KEY = '([^']+)'", APEX_MANAGED_TS.read_text(encoding="utf-8"))
    assert key and key.group(1) == DESKTOP_BUDGET_MARKER


@pytest.mark.parametrize("stamp", [56, None], ids=["existing-install-upgrading-to-v1", "fresh-unstamped-seed"])
def test_a_desktop_home_keeps_its_250_through_the_v1_migration(tmp_path, stamp):
    from hermes_cli.config_version_stamp import read_config_version_stamp

    stamped = "" if stamp is None else f"_config_version: {stamp}\n"
    migrated = _migrate(tmp_path / "desktop", stamped + _desktop_seed_block())

    assert migrated["delegation"]["max_iterations"] == 250
    with patch.dict(os.environ, {"HERMES_HOME": str(tmp_path / "desktop")}, clear=False):
        current, latest = read_config_version_stamp()
    assert latest >= 57 and current == latest  # step 57 was due and the file is past it


def test_without_the_desktop_marker_upstreams_step_still_clears_the_old_default(tmp_path):
    """Landing check for the test above: the same seed, minus the marker, loses its 250."""
    seed = _desktop_seed_block()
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
