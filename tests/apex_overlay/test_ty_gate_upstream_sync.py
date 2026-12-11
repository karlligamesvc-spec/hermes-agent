"""ApexNodes hc-1344: an upstream-sync PR's blocking ty gate judges what is new against BOTH bases.

v1.0.0 made the ty new-error gate in lint.yml blocking. On a PR that merges an upstream release,
every type error the release brings in is new against the fork base, so the gate would block the
sync on upstream's own code. The hc-911 rule the code-health ratchet already follows
(tests/apex_overlay/test_upstream_sync_baseline.py) now applies to ty: an error blocks only if it
is also new against the merged release. Fake ty (tests/ci/lint_baseline/helpers.py), real git
histories: the verdict depends on what git sees.
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from pathlib import Path
from types import SimpleNamespace

import pytest

from scripts.ci import lint_baseline
from tests.ci.lint_baseline.helpers import _git, _init_repo, _make_fake_tools

REPO = Path(__file__).resolve().parents[2]
_EXCUSED = "As on the merged upstream release (sync baseline, not blocking)"


def _commit(repo: Path, files: Mapping[str, str]) -> str:
    for rel, text in files.items():
        (repo / rel).parent.mkdir(parents=True, exist_ok=True)
        (repo / rel).write_text(text, encoding="utf-8")
    _git(repo, "add", "--all")
    _git(repo, "commit", "-q", "-m", "step")
    return _git(repo, "rev-parse", "HEAD")


@pytest.fixture
def h(tmp_path):
    """root -> fork base F (its own pre-existing error) and upstream release U (a new error),
    plus a sync merge M of U into F."""
    repo, _ = _init_repo(tmp_path)
    _git(repo, "checkout", "-q", "-b", "upstream")
    upstream = _commit(repo, {"pkg/up.py": "UP = 1  # PLANTED_TY\n"})
    _git(repo, "checkout", "-q", "main")
    fork = _commit(repo, {"pkg/fork.py": "FORK = 1  # PLANTED_TY\n"})
    _git(repo, "merge", "-q", "--no-ff", "--no-edit", "upstream")
    ruff_bin, ty_bin = _make_fake_tools(tmp_path)
    return SimpleNamespace(repo=repo, fork=fork, upstream=upstream, ruff=ruff_bin, ty=ty_bin, tmp=tmp_path)


def _diff(h, name: str, *extra: str) -> tuple[int, str]:
    out = h.tmp / name
    rc = lint_baseline.main([
        "--repo", str(h.repo), "--ruff-bin", h.ruff, "--ty-bin", h.ty,
        "diff", "--base-sha", h.fork, "--baseline-dir", str(h.tmp / "no-cache"),
        "--out-dir", str(out), "--ty-gate", *extra,
    ])
    return rc, (out / "summary.md").read_text(encoding="utf-8-sig")


def _gate(h, *extra: str) -> int:
    return lint_baseline.main([
        "--repo", str(h.repo), "--ty-bin", h.ty, "ty-gate", "--base", h.fork, "--head", "HEAD", *extra,
    ])


def _blocking_block(summary: str) -> str:
    """The summary's blocking section alone (it ends where the next bold section starts)."""
    m = re.search(r"\*\*❌ Blocking ty regressions \((\d+)\):\*\*.*?(?=\n\*\*|\Z)", summary, re.DOTALL)
    return m.group(0) if m else ""


def test_upstream_errors_block_against_the_fork_base_alone(h):
    rc, summary = _diff(h, "plain")
    assert rc == 1
    blocking = _blocking_block(summary)
    assert "Blocking ty regressions (1)" in blocking and "pkg/up.py" in blocking
    assert _gate(h) == 1


def test_errors_merged_as_published_do_not_block_a_sync(h):
    rc, summary = _diff(h, "sync", "--upstream-base", h.upstream)
    assert rc == 0
    assert _blocking_block(summary) == ""
    excused = summary[summary.index(_EXCUSED):]
    assert "pkg/up.py" in excused and "pkg/fork.py" not in excused
    assert _gate(h, "--upstream-base", h.upstream) == 0


def test_errors_new_against_both_bases_still_block_a_sync(h):
    _commit(h.repo, {"pkg/mod.py": "NEW = 1  # PLANTED_TY\ndef ok() -> int:\n    return 1\n"})
    rc, summary = _diff(h, "both", "--upstream-base", h.upstream)
    assert rc == 1
    blocking = _blocking_block(summary)
    assert "Blocking ty regressions (1)" in blocking and "pkg/mod.py" in blocking
    assert "pkg/up.py" not in blocking and "pkg/up.py" in summary[summary.index(_EXCUSED):]
    assert _gate(h, "--upstream-base", h.upstream) == 1


def test_an_upstream_base_that_cannot_be_read_fails_closed(h):
    missing = "0" * 40
    rc, summary = _diff(h, "missing", "--upstream-base", missing)
    assert rc == 2 and "Lint report unavailable" in summary
    assert _gate(h, "--upstream-base", missing) == 2


def test_the_ci_ty_gate_gets_the_release_the_sync_detector_prints():
    """lint.yml cannot run here; pin that the blocking ty step reads the same step output the
    health ratchet does (scripts/ci/upstream_sync_baseline.py, empty on an ordinary PR)."""
    text = (REPO / ".github/workflows/lint.yml").read_text(encoding="utf-8")
    detector = text.index("      - name: Find the upstream release a sync PR merges\n")
    start = text.index("      - name: Run ruff + ty diff gate\n")
    step = text[start:text.index("\n      - name:", start + 1)]
    assert detector < start
    assert "UPSTREAM: ${{ steps.upstream.outputs.commit }}" in step
    assert re.search(r'^\s+--ty-gate \$\{UPSTREAM:\+--upstream-base "\$UPSTREAM"\}$', step, re.MULTILINE)
