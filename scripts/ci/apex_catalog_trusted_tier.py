#!/usr/bin/env python3
"""ApexNodes hc-1413: the fork's entry point for the plugin-catalog trusted-tier gate.

The gate itself is upstream's ``catalog_trusted_tier_approval.py``, unchanged. Two things in it do
not fit a fork, so this file replaces how the gated entries are found and runs upstream's ``main``:

- Upstream lists a PR's changed files with the pull-request files endpoint, which stops at 3,000
  files, and gates a truncated list as a whole. Every upstream sync is far larger than that. Here the
  changed entries come from the ``plugin-catalog`` tree at the merge base and at the head (one
  tree read each, no file cap), so only entries that really changed are judged.
- Only the named upstream maintainers may grant a trusted tier, and they never review fork PRs. An
  entry whose content at the head is byte-identical (same blob) to the upstream commit the head
  already contains was granted upstream, so it is not gated again. Any other trust grant (a fork
  edit, or an entry that differs from upstream) is judged exactly as upstream judges it.

On a repository that is not a fork there is no upstream to compare with, and upstream's gate runs
unchanged. Like upstream's script, this reads the PR only through the API and runs from the default
branch.
"""

from __future__ import annotations

import sys
import urllib.parse
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))  # run with -I: the script dir is not on sys.path

import catalog_trusted_tier_approval as gate

CATALOG = "plugin-catalog"
# Upstream's own entry finder, kept here before install() replaces it: a repository that is not a
# fork still runs it unchanged.
upstream_gated_entries = gate.gated_entries


def _catalog_blobs(fetch: gate.Fetch, repo: str, commit: str) -> dict[str, str]:
    """``plugin-catalog/<file>`` -> blob sha at ``commit`` (entry files only)."""
    root = gate._get(fetch, f"/repos/{repo}/git/trees/{commit}")
    folder = next((item for item in root["tree"] if item["path"] == CATALOG and item["type"] == "tree"), None)
    if folder is None:
        return {}
    tree = gate._get(fetch, f"/repos/{repo}/git/trees/{folder['sha']}")
    if tree.get("truncated"):
        raise RuntimeError(f"the {CATALOG} tree at {commit} is truncated")
    blobs = {f"{CATALOG}/{item['path']}": item["sha"] for item in tree["tree"] if item["type"] == "blob"}
    return {path: sha for path, sha in blobs.items() if gate._is_entry(path)}


def _upstream_blobs(fetch: gate.Fetch, repo: str, head: str) -> tuple[str, dict[str, str]] | None:
    """(upstream commit, its catalog blobs) for the newest upstream commit the head contains.
    None when the repository is not a fork; no blobs when the lookup fails (nothing is exempt)."""
    source = (gate._get(fetch, f"/repos/{repo}").get("source") or {})
    upstream, branch = source.get("full_name"), source.get("default_branch")
    if not upstream or not branch:
        return None
    owner = repo.split("/")[0]
    try:
        spec = urllib.parse.quote(f"{branch}...{owner}:{head}", safe=".:")
        merged = gate._get(fetch, f"/repos/{upstream}/compare/{spec}")["merge_base_commit"]["sha"]
        return merged, _catalog_blobs(fetch, upstream, merged)
    except (OSError, RuntimeError, KeyError, TypeError) as exc:
        print(f"upstream catalog lookup failed, nothing is exempt: {exc}")
        return "none", {}


def fork_gated_entries(fetch: gate.Fetch, repo: str, pr: dict) -> list[str]:
    """``path: grant`` for each entry the PR grants trust to that upstream did not already grant."""
    head = pr["head"]["sha"]
    upstream = _upstream_blobs(fetch, repo, head)
    if upstream is None:
        return upstream_gated_entries(fetch, repo, pr)
    base = gate._get(fetch, f"/repos/{repo}/compare/{pr['base']['sha']}...{head}")["merge_base_commit"]["sha"]
    before, after = _catalog_blobs(fetch, repo, base), _catalog_blobs(fetch, repo, head)
    changed = sorted(path for path, sha in after.items() if before.get(path) != sha)
    upstream_commit, published = upstream
    judged = [path for path in changed if published.get(path) != after[path]]
    print(f"{head}: {len(changed)} catalog entries changed, {len(changed) - len(judged)} "
          f"byte-identical to upstream {upstream_commit}")
    if len(judged) > gate.MAX_ENTRIES_READ:
        return [f"{len(judged)} catalog entries changed (over {gate.MAX_ENTRIES_READ} are not read)"]
    gated = []
    for path in judged:
        new = gate._entry(fetch, repo, path, head)
        grant = None if new is None else gate._grant(gate._entry(fetch, repo, path, base), new)
        if grant:
            gated.append(f"{path}: {grant}")
    return gated


def install() -> None:
    """Point upstream's verdict at the fork's entry finder (upstream's stays in this module)."""
    # A deliberate monkeypatch: verdict() looks gated_entries up in its module at call time. The two
    # functions have the same signature; ty types a module function attribute as that one function's
    # own literal type, so any other function is reported as not assignable.
    gate.gated_entries = fork_gated_entries  # ty: ignore[invalid-assignment]


if __name__ == "__main__":
    install()
    sys.exit(gate.main())
