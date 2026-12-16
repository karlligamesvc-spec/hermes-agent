"""ApexNodes hc-1413: the fork's trusted-tier gate entry point (scripts/ci/apex_catalog_trusted_tier.py).

Upstream's gate is unchanged; on a fork the changed entries come from the catalog tree (no 3,000-file
cap) and an entry byte-identical to the upstream commit the head contains is not gated again.
"""

from __future__ import annotations

import base64
import hashlib
import sys
from pathlib import Path

import pytest
from ruamel.yaml import YAML

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "scripts" / "ci"))

import apex_catalog_trusted_tier as fork_gate
import catalog_trusted_tier_approval as gate

OFFICIAL = "name: {n}\nrepo: https://github.com/o/{n}\nsha: '1'\ntier: official\n"
COMMUNITY = "name: {n}\nrepo: https://github.com/o/{n}\nsha: '1'\n"
APPROVER = {"id": next(iter(gate.APPROVERS))}  # one of the named upstream approvers


def _blob(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()  # a stand-in blob id


class GitHub:
    """A canned API: catalog trees for the fork (merge base ``mb``, head ``h``) and its upstream
    (``up``, the upstream commit the head contains); one open PR on ``h``."""

    def __init__(self, base: dict[str, str], head: dict[str, str], upstream: dict[str, str] | None,
                 changed_files: int = 4563, reviews: list[dict] | None = None, fork: bool = True,
                 compare_status: int = 200, truncated: bool = False):
        self.files = {"mb": base, "h": head, "up": upstream or {}}
        self.pr = {"number": 7, "state": "open", "base": {"sha": "b", "ref": "main", "repo": {"full_name": "o/r"}},
                   "head": {"sha": "h", "ref": "topic", "repo": {"owner": {"login": "o"}}},
                   "changed_files": changed_files}
        self.reviews, self.fork, self.compare_status, self.truncated = reviews or [], fork, compare_status, truncated
        self.posted: list[dict] = []
        self.paths: list[str] = []

    def fetch(self, method, path, body):
        self.paths.append(path)
        if method == "POST":
            self.posted.append(body)
            return 201, {}
        route, _, query = path.partition("?")
        if route == "/repos/o/r":
            return 200, {"source": {"full_name": "up/r", "default_branch": "main"}} if self.fork else {}
        if route == "/repos/up/r/compare/main...o:h":
            return (200, {"merge_base_commit": {"sha": "up"}}) if self.compare_status == 200 else (self.compare_status, None)
        if route == "/repos/o/r/compare/b...h":
            return 200, {"merge_base_commit": {"sha": "mb"}}
        for owner in ("o/r", "up/r"):
            for ref in ("mb", "h", "up"):
                if route == f"/repos/{owner}/git/trees/{ref}":
                    return 200, {"tree": [{"path": "plugin-catalog", "type": "tree", "sha": f"cat-{ref}"}]}
                if route == f"/repos/{owner}/git/trees/cat-{ref}":
                    return 200, {"truncated": self.truncated, "tree": [
                        {"path": p.split("/", 1)[1], "type": "blob", "sha": _blob(t)} for p, t in self.files[ref].items()]}
        if "/contents/" in route:
            text = self.files[query.split("ref=")[1]].get(route.split("/contents/")[1])
            if text is None:
                return 404, None
            return 200, {"encoding": "base64", "content": base64.b64encode(text.encode()).decode()}
        if route == "/repos/o/r/commits/h/pulls":
            return 200, [self.pr] if "page=1" in query else []
        if route == "/search/issues":
            return 200, {"items": [{"number": 7}]}
        if route == "/repos/o/r/pulls/7":
            return 200, self.pr
        if route == "/repos/o/r/pulls":  # other PRs from the same branch share the head
            return 200, [self.pr] if "page=1" in query else []
        if route == "/repos/o/r/pulls/7/files":  # upstream's file list: GitHub stops at 3,000
            if "page=1" not in query:
                return 200, []
            return 200, [{"filename": p, "status": "added"} for p in self.files["h"]]
        if route == "/repos/o/r/pulls/7/reviews":
            return 200, self.reviews if "page=1" in query else []
        raise AssertionError(f"unexpected {method} {path}")


@pytest.fixture(autouse=True)
def _installed(monkeypatch):
    monkeypatch.setenv("GITHUB_REPOSITORY", "o/r")
    monkeypatch.setattr(gate, "gated_entries", gate.gated_entries)
    monkeypatch.delattr(gate, "upstream_gated_entries", raising=False)
    fork_gate.install()


def _run(api: GitHub) -> tuple[str, str]:
    assert gate.main(["--sha", "h", "--base", "main", "--relay-title", "Relay PR 7"], fetch=api.fetch) == 0
    final = api.posted[-1]
    return final["state"], final["description"]


SYNC_BASE = {"plugin-catalog/a.yaml": COMMUNITY.format(n="a")}
SYNC_HEAD = {**SYNC_BASE, "plugin-catalog/proof.yaml": OFFICIAL.format(n="proof"),
             "plugin-catalog/b.yaml": COMMUNITY.format(n="b")}


def test_an_upstream_sync_larger_than_the_file_cap_passes_when_every_grant_is_upstreams():
    api = GitHub(SYNC_BASE, SYNC_HEAD, upstream=dict(SYNC_HEAD), changed_files=4563)
    assert _run(api) == ("success", "No catalog entry moves onto a trusted tier, default: true or reviewed scan findings")
    assert not any(p.startswith("/repos/o/r/pulls/7/files") for p in api.paths)  # the capped list is never read


def test_upstreams_own_gate_fails_the_same_sync_closed():
    """What the fork entry point replaces: upstream's finder gates the truncated list and the grant."""
    api = GitHub(SYNC_BASE, SYNC_HEAD, upstream=dict(SYNC_HEAD), changed_files=4563)
    gate.gated_entries = gate.upstream_gated_entries
    state, description = _run(api)
    assert state == "failure" and description.startswith("2 trusted-tier change(s)")


@pytest.mark.parametrize("fork_text", [
    OFFICIAL.format(n="proof") + "default: true\n",  # the fork changes an upstream-granted entry
    OFFICIAL.format(n="proof").replace("sha: '1'", "sha: '2'").replace("o/proof", "x/proof"),
])
def test_a_trust_grant_that_differs_from_upstream_is_judged_as_upstream_judges_it(fork_text):
    head = {**SYNC_HEAD, "plugin-catalog/proof.yaml": fork_text}
    state, description = _run(GitHub(SYNC_BASE, head, upstream=dict(SYNC_HEAD)))
    assert state == "failure" and description.startswith("1 trusted-tier change(s) need approval")


def test_a_fork_only_official_entry_is_gated_and_a_named_approval_still_greens_it():
    head = {**SYNC_BASE, "plugin-catalog/ours.yaml": OFFICIAL.format(n="ours")}
    assert _run(GitHub(SYNC_BASE, head, upstream=dict(SYNC_BASE)))[0] == "failure"
    approved = [{"user": APPROVER, "state": "APPROVED", "commit_id": "h"}]
    assert _run(GitHub(SYNC_BASE, head, upstream=dict(SYNC_BASE), reviews=approved))[0] == "success"


def test_an_unchanged_or_community_entry_is_never_read():
    api = GitHub(SYNC_BASE, {**SYNC_BASE, "plugin-catalog/b.yaml": COMMUNITY.format(n="b")}, upstream={})
    assert _run(api)[0] == "success"
    assert [p for p in api.paths if "/contents/" in p] == [
        "/repos/o/r/contents/plugin-catalog/b.yaml?ref=h", "/repos/o/r/contents/plugin-catalog/b.yaml?ref=mb"]


def test_an_upstream_lookup_failure_exempts_nothing():
    state, description = _run(GitHub(SYNC_BASE, SYNC_HEAD, upstream=dict(SYNC_HEAD), compare_status=422))
    assert state == "failure" and description.startswith("1 trusted-tier change(s)")


def test_a_truncated_catalog_tree_leaves_the_head_pending():
    api = GitHub(SYNC_BASE, SYNC_HEAD, upstream=dict(SYNC_HEAD), truncated=True)
    with pytest.raises(RuntimeError, match="truncated"):
        gate.main(["--sha", "h", "--base", "main", "--relay-title", "Relay PR 7"], fetch=api.fetch)
    assert [p["state"] for p in api.posted] == ["pending"]


def test_on_a_repository_that_is_not_a_fork_upstreams_gate_runs_unchanged():
    state, description = _run(GitHub(SYNC_BASE, SYNC_HEAD, upstream=None, fork=False, changed_files=4563))
    assert state == "failure" and description.startswith("2 trusted-tier change(s)")


def test_the_workflow_runs_the_fork_entry_point_from_the_default_branch():
    flow = YAML(typ="safe").load((REPO / ".github/workflows/plugin-catalog-trusted-tier.yml").read_text(encoding="utf-8"))
    steps = flow["jobs"]["decide"]["steps"]
    checkout = next(s for s in steps if str(s.get("uses", "")).startswith("actions/checkout@"))
    assert checkout["with"]["ref"] == "${{ github.event.repository.default_branch }}"
    assert "scripts/ci/apex_catalog_trusted_tier.py" in checkout["with"]["sparse-checkout"].split()
    assert "scripts/ci/catalog_trusted_tier_approval.py" in checkout["with"]["sparse-checkout"].split()
    runs = [s["run"] for s in steps if "run" in s]
    assert any(r.startswith("python3 -I scripts/ci/apex_catalog_trusted_tier.py ") for r in runs)
    assert not any("python3 -I scripts/ci/catalog_trusted_tier_approval.py" in r for r in runs)
