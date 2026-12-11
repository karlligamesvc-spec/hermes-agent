"""APEX Desktop's clarify questions wait ten minutes for an answer (hc-1344).

v0.23.6 cut the engine default from an hour to 90 seconds. The Desktop seeds
``agent.clarify_timeout: 600`` (``apps/desktop/electron/apex-managed.ts``). These tests run v1's
real migration over that seed and ask the bridge the Desktop's clarify requests go through
(``tui_gateway.server._clarify_timeout_seconds``), so a renamed engine key or a migration that
rewrites the value turns them red.
"""

from __future__ import annotations

import os
from pathlib import Path
from unittest.mock import patch

import pytest

from tests._fixtures.apex_desktop_seed import desktop_seed_block

SEED_LINE = "  clarify_timeout: 600\n"


def _bridge_wait(home: Path, text: str) -> float | None:
    from hermes_cli.config import migrate_config
    from tui_gateway.server import _clarify_timeout_seconds

    home.mkdir()
    (home / "config.yaml").write_text(text, encoding="utf-8")
    with patch.dict(os.environ, {"HERMES_HOME": str(home)}, clear=False):
        assert migrate_config(interactive=False, quiet=True).get("failed_step") is None
        return _clarify_timeout_seconds()


@pytest.mark.parametrize("stamp", [56, None], ids=["existing-install-upgrading-to-v1", "fresh-unstamped-seed"])
def test_the_desktop_bridge_waits_ten_minutes_on_the_desktop_seed(tmp_path, stamp):
    stamped = "" if stamp is None else f"_config_version: {stamp}\n"
    assert _bridge_wait(tmp_path / "desktop", stamped + desktop_seed_block()) == 600


def test_without_the_seed_line_the_bridge_falls_back_to_upstreams_90_seconds(tmp_path):
    """Landing check for the test above: the 600 comes from the seed, not from a default."""
    seed = desktop_seed_block()
    assert seed.count(SEED_LINE) == 1
    assert _bridge_wait(tmp_path / "plain", "_config_version: 56\n" + seed.replace(SEED_LINE, "")) == 90
