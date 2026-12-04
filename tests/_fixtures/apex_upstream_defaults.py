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
    from tools import write_approval

    monkeypatch.setattr(write_approval, "background_review_skill_autowrite_enabled", lambda: True)


UPSTREAM_DEFAULT_SUITES = {
    "tests/hermes_cli/test_config_secret_refs.py": _secret_refs_on,
    "tests/hermes_cli/test_set_config_value.py": _secret_refs_on,
    "tests/hermes_cli/test_web_server.py": _secret_refs_on,
    "tests/e2e/core/upgrade/test_config_roundtrip_properties.py": _secret_refs_on,
    "tests/tools/test_skill_background_review_scan.py": _background_review_autowrite_on,
}


def upstream_default_for(path: Path):
    """The patch that restores the upstream default for the suite at ``path``, or None."""
    try:
        rel = Path(path).resolve().relative_to(REPO).as_posix()
    except ValueError:
        return None
    return UPSTREAM_DEFAULT_SUITES.get(rel)


@pytest.fixture(autouse=True)
def _apex_upstream_defaults(request, monkeypatch):
    if restore := upstream_default_for(request.node.path):
        restore(monkeypatch)
    yield
