"""ApexNodes hc-911: CI lanes that build or exercise upstream's Desktop stay off the APEX baseline.

apps/desktop stays on the APEX baseline (Mac arm64 releases plus a Windows x64 NSIS build at
fixed versions, built by its own npm pipeline). Two upstream lanes assume upstream's Desktop
instead, and #390's first fork CI run failed on both:

- nix flake check built the Desktop renderer through nix/desktop.nix, whose native-deps staging
  has no Nix path in APEX's apps/desktop ("cannot cross-compile native modules").
- the Windows bundle SDK lane ran upstream's MSIX signing tests, which APEX does not carry
  ("No test files found").

Both gates lapse once upstream's Desktop files are ported. The Windows-only Python lane also
runs on the fork's standard 4-vCPU pool, where upstream's 16 workers timed 15 files out.
"""

from __future__ import annotations

import re
from pathlib import Path

import hermes_yaml as yaml

REPO = Path(__file__).resolve().parents[2]
CHECKS_NIX = REPO / "nix/checks.nix"
MSIX_TOOLING = "apps/desktop/scripts/windows-bundle-tools.mjs"
# tests-os.yml's per-file timeout: Windows, then macOS, then the default; every branch numeric.
_FILE_TIMEOUT_EXPR = re.compile(
    r"\$\{\{ matrix\.marker == 'windows' && '([0-9]+)' \|\| matrix\.marker == 'macos' && '([0-9]+)' \|\| '([0-9]+)' \}\}")


def _nix_skips() -> list[str]:
    text = CHECKS_NIX.read_text(encoding="utf-8")
    block = re.search(r"apexDesktopBaselineSkips = lib\.optionals \(!builtins\.pathExists "
                      r"\.\./apps/desktop/product-identity\.cjs\) \[(?P<names>[^\]]*)\];", text)
    assert block, "nix/checks.nix lost the product-identity-gated apexDesktopBaselineSkips list"
    return re.findall(r'"([a-z0-9-]+)"', block["names"])


def _nix_checks() -> dict[str, str]:
    """Top-level check name -> its body, from the `checks = builtins.removeAttrs { ... }` set."""
    text = CHECKS_NIX.read_text(encoding="utf-8")
    # Application binds tighter than `//`: the parentheses must hold the WHOLE merged set, or
    # removeAttrs takes only its first half and the Linux half gets applied to the list (#390's
    # second CI round: "attempt to call something which is not a function but a set").
    opening, closing = "checks = builtins.removeAttrs ({\n", "}) apexDesktopBaselineSkips;\n"
    assert text.count(opening) == 1 and text.count(closing) == 1, "removeAttrs must wrap the checks set in ( )"
    body = text[text.index(opening): text.index(closing)]
    joins = re.findall(r"(?m)^ {6}\} // ", text)
    assert joins and len(re.findall(r"(?m)^ {6}\} // ", body)) == len(joins), "a `} //` join sits outside removeAttrs"
    starts = list(re.finditer(r"(?m)^ {8}([a-z][a-z0-9-]*) =", text))
    return {m[1]: text[m.end(): nxt.start() if nxt else len(text)]
            for m, nxt in zip(starts, [*starts[1:], None])}


def test_every_nix_check_that_builds_the_desktop_package_is_gated():
    checks = _nix_checks()
    skips = _nix_skips()
    assert set(skips) <= set(checks), f"skip list names unknown checks: {set(skips) - set(checks)}"
    builds_desktop = sorted(name for name, body in checks.items() if "${self'.packages.desktop}" in body)
    assert builds_desktop == sorted(skips), (
        f"checks that build the Desktop package {builds_desktop} must equal the gated list {sorted(skips)}")


def test_the_windows_bundle_sdk_lane_only_runs_against_the_msix_tooling():
    doc = yaml.safe_load((REPO / ".github/workflows/windows-bundle-sdk.yml").read_text(encoding="utf-8"))
    steps = doc["jobs"]["windows-bundle-tools"]["steps"]
    probe = next(i for i, s in enumerate(steps) if s.get("id") == "suite")
    assert MSIX_TOOLING in steps[probe]["run"]
    assert steps[probe - 1]["uses"].startswith("actions/checkout@"), "probe must run right after checkout"
    ungated = [s.get("name") or s.get("uses") for s in steps[probe + 1:]
               if s.get("if") != "steps.suite.outputs.present == 'true'"]
    assert ungated == [], f"steps that run without the MSIX tooling: {ungated}"


def test_windows_only_python_lane_fits_the_standard_runner():
    doc = yaml.safe_load((REPO / ".github/workflows/tests-os.yml").read_text(encoding="utf-8"))
    job = next(j for j in doc["jobs"].values() if "matrix" in (j.get("strategy") or {}))
    entry = next(e for e in job["strategy"]["matrix"]["include"] if e.get("marker") == "windows")
    assert entry["runner"] == "windows-latest"
    assert int(entry.get("timeout", 30)) >= 60
    workers = next(s["env"]["HERMES_TEST_WORKERS"] for s in job["steps"] if "HERMES_TEST_WORKERS" in (s.get("env") or {}))
    pinned = re.search(r"marker == 'windows' && '([0-9]+)'", workers)
    assert pinned and pinned[1] == "2", workers
    env = next(s["env"] for s in job["steps"] if "HERMES_TEST_FILE_TIMEOUT" in (s.get("env") or {}))
    # scripts/run_tests_parallel.py float()s it: every branch must be a number, never ''.
    timeouts = _FILE_TIMEOUT_EXPR.fullmatch(env["HERMES_TEST_FILE_TIMEOUT"])
    assert timeouts and timeouts[1] == "900", env["HERMES_TEST_FILE_TIMEOUT"]


def test_macos_lane_file_timeout_outlasts_the_slowest_property_file():
    # hc-1318: the macOS lane restores no test_durations.json, so the runner's 3x-last-duration headroom never
    # applies there. v0.23.6's tests/hermes_cli/test_plugin_identity_property.py passed in 150 s and 248 s on the
    # 3-core runner, then was killed at the flat 300 s with 16 of 18 cases passed (run 47402327212).
    doc = yaml.safe_load((REPO / ".github/workflows/tests-os.yml").read_text(encoding="utf-8"))
    job = next(j for j in doc["jobs"].values() if "matrix" in (j.get("strategy") or {}))
    assert [e.get("marker") for e in job["strategy"]["matrix"]["include"]].count("macos") == 2
    env = next(s["env"] for s in job["steps"] if "HERMES_TEST_FILE_TIMEOUT" in (s.get("env") or {}))
    timeouts = _FILE_TIMEOUT_EXPR.fullmatch(env["HERMES_TEST_FILE_TIMEOUT"])
    assert timeouts and int(timeouts[2]) >= 600, env["HERMES_TEST_FILE_TIMEOUT"]


AGENT_NIX = REPO / "nix/hermes-agent.nix"
AGENT_REFERENCES = REPO / "nix/tests/agent-references.py"
WEBAPP_RECIPE = "apps/desktop/scripts/build-webapp.mjs"


def test_the_nix_agent_carries_the_webapp_only_with_a_webapp_recipe():
    """hc-1203: v0.23.0's agent package lists the Webapp among its frontends, and #600's first nix flake
    check built it from the APEX Desktop renderer and failed (ERR_AMBIGUOUS_MODULE_SYNTAX in
    apps/desktop/vite.config.ts), taking hermes-agent and every check that installs it along. The frontend
    comes back on its own once a Webapp recipe is ported (the image's Webapp stage is gated the same way:
    tests/apex_overlay/test_dockerfile_sources.py)."""
    text = AGENT_NIX.read_text(encoding="utf-8")
    gated = re.search(r"// lib\.optionalAttrs \(builtins\.pathExists \.\./(?P<path>[\w./-]+)\) \{\s*"
                      r"webapp = toString hermesWebapp;\s*\}", text)
    assert gated, "nix/hermes-agent.nix lost the gate on its webapp frontend"
    assert gated["path"] == WEBAPP_RECIPE
    assert text.count("webapp = toString hermesWebapp;") == 1, "the webapp frontend is listed outside the gate"
    # The installed-agent check must accept an agent without that frontend instead of indexing it.
    references = AGENT_REFERENCES.read_text(encoding="utf-8")
    assert 'if name == "webapp" and name not in inputs["frontends"]:' in references
