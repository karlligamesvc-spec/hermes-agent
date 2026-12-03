#!/usr/bin/env python3
"""List the catalog entry files a plugin-catalog PR adds or changes, for the pinned-source gate.

Runs on the ``pull_request`` merge commit: HEAD diffed against its first parent is exactly what
the PR would land. Anything else is refused rather than silently diffing a single commit.

Admission PRs must be data-only: the gate's own enforcement code (the workflow, the validator,
the composite actions, the built hermes) resolves from the PR checkout, so an entry PR that also
touches tooling could neuter the gate vetting it. Contributor email maps are data the gate never
executes; README/policy/CI PRs with no entry change skip this check.

Writes ``files`` (newline-separated entry paths, empty when none) to ``$GITHUB_OUTPUT``.
Exit 0 = listed, 1 = not a merge commit or a non-data path in an entry PR, other = git failed.
"""

from __future__ import annotations

import argparse
import os
import re
import subprocess
import sys

_REMOVED_LIST = re.compile(r"/removed\.yaml$")
_DATA_PATHS = re.compile(r"^(plugin-catalog|contributors/emails)/")


_GIT_SECONDS = 900


def _git_lines(*args: str) -> list[str]:
    # git quotes unusual path bytes itself (core.quotePath), so its output is ASCII.
    out = subprocess.run(["git", *args], stdout=subprocess.PIPE, encoding="utf-8", check=True,
                         timeout=_GIT_SECONDS).stdout
    return out.rstrip("\n").split("\n") if out.strip("\n") else []


def changed_entries() -> list[str]:
    # Added + modified + renamed + typechanged entry files only; deletions and removed.yaml have
    # nothing to clone. A rename or file->symlink change that slipped past this list would skip
    # the supply-chain gate.
    changed = _git_lines("diff", "--name-only", "--diff-filter=AMRT", "HEAD^1", "HEAD",
                         "--", "plugin-catalog/*.yaml", "plugin-catalog/*.yml")
    return [path for path in changed if not _REMOVED_LIST.search(path)]


def non_data_paths() -> list[str]:
    return [path for path in _git_lines("diff", "--name-only", "HEAD^1", "HEAD")
            if not _DATA_PATHS.search(path)]


def upstream_sync_release() -> str:
    """ApexNodes hc-911: the upstream release an upstream-sync PR merges, "" on any other PR.

    Such a PR lands the release's catalog as published (admitted upstream) and necessarily touches
    tooling too, so only entries that differ from the release are its own and the data-only rule
    cannot apply. The detector runs from the base branch when the base has it, so a PR cannot
    rewrite its own verdict (scripts/ci/upstream_sync_baseline.py).
    """
    detector = subprocess.run(["git", "show", "HEAD^1:scripts/ci/upstream_sync_baseline.py"],
                              stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, encoding="utf-8",
                              check=False, timeout=_GIT_SECONDS)
    source = detector.stdout if detector.returncode == 0 else None
    if source is None:
        local = os.path.join(os.path.dirname(os.path.abspath(__file__)), "upstream_sync_baseline.py")
        if not os.path.isfile(local):
            return ""
        with open(local, encoding="utf-8-sig") as handle:
            source = handle.read()
    found = subprocess.run([sys.executable, "-", "--base", "HEAD^1", "--head", "HEAD", "--fetch"],
                           input=source, stdout=subprocess.PIPE, encoding="utf-8", check=True,
                           timeout=_GIT_SECONDS).stdout
    return next((line[len("commit="):] for line in found.splitlines() if line.startswith("commit=")), "")


def main(argv: list[str] | None = None) -> int:
    argparse.ArgumentParser(description="List the catalog entries a PR changes.").parse_args(argv)
    merge = subprocess.run(["git", "rev-parse", "-q", "--verify", "HEAD^2"],
                           stdout=subprocess.DEVNULL, check=False, timeout=_GIT_SECONDS)
    if merge.returncode != 0:
        print("::error::expected the pull_request merge commit as HEAD")
        return 1
    try:
        changed = changed_entries()
        upstream = upstream_sync_release()
        if upstream:
            own = set(_git_lines("diff", "--name-only", "--diff-filter=AMRT", upstream, "HEAD",
                                 "--", "plugin-catalog/*.yaml", "plugin-catalog/*.yml"))
            changed = [path for path in changed if path in own]
            print(f"upstream sync PR: validating only the entries that differ from {upstream}")
        outside = non_data_paths() if changed and not upstream else []
    except subprocess.CalledProcessError as exc:
        return exc.returncode
    if outside:
        print("::error::catalog entry PRs may only touch plugin-catalog/** and "
              "contributors/emails/**, found:")
        # Filenames are PR-controlled; a newline in one could smuggle a workflow command into
        # the log.
        print(" ".join(outside))
        return 1

    listed = "\n".join(changed)
    print("Changed catalog entries:")
    print(listed or "<none>", flush=True)
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8", newline="\n") as output:
        output.write(f"files<<__EOF__\n{listed}\n__EOF__\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
