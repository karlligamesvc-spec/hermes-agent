"""Guard the hc-911 Desktop-baseline skip list (tests/_fixtures/apex_desktop_baseline.py).

The list may only hold upstream tests that need upstream Desktop files this tree does not
carry. Each entry must point at a real test, and every path it cites must still be absent:
a ported path means the upstream test can run again, so the entry has to go.
"""

from __future__ import annotations

import re
import subprocess
import sys
import tomllib
from pathlib import Path
from types import SimpleNamespace

import pytest

from tests._fixtures import apex_desktop_baseline as baseline

REPO = Path(__file__).resolve().parents[2]


def _entries():
    yield from baseline.SKIPS.items()
    yield from baseline.IGNORED_MODULES.items()


def test_every_entry_names_an_existing_upstream_test():
    for nodeid, _paths in _entries():
        module, _, test = nodeid.partition("::")
        source = REPO / module
        assert source.is_file(), f"{module} no longer exists; drop the entry"
        if test:
            name = re.sub(r"\[.*\]$", "", test)
            assert re.search(rf"^\s*(async )?def {re.escape(name)}\(", source.read_text(encoding="utf-8"), re.MULTILINE), (
                f"{nodeid} no longer exists; drop the entry")


def test_every_parametrized_entry_is_a_test_id_pytest_collects():
    """hc-1203: the name check above passes a parametrized id that no longer exists. v0.23.0 swapped
    ``[...host-backend-attach.ts]`` for ``[...local-gateway.ts]``: the old entry kept passing while the
    new case ran unskipped and failed. Only collection knows the exact ids."""
    entries = [nodeid for nodeid in [*baseline.SKIPS, *baseline.FORK_RUNNER_SKIPS, *baseline.FORK_MACOS_RUNNER_SKIPS]
               if "[" in nodeid]
    modules = sorted({nodeid.partition("::")[0] for nodeid in entries})
    result = subprocess.run(
        [sys.executable, "-m", "pytest", "--collect-only", "-q", "-p", "no:cacheprovider", *modules],
        cwd=REPO, capture_output=True, text=True, timeout=600, check=False,
    )
    collected = set(result.stdout.splitlines())
    assert any(nodeid in collected for nodeid in entries), result.stdout[-2000:] + result.stderr[-2000:]
    stale = [nodeid for nodeid in entries if nodeid not in collected]
    assert stale == [], f"no longer collected; drop or rename the entry: {stale}"


def test_every_cited_upstream_desktop_path_is_still_absent():
    for nodeid, paths in _entries():
        assert paths and all(p.startswith("apps/desktop/") for p in paths), nodeid
        present = [p for p in paths if (REPO / p).exists()]
        assert not present, f"{nodeid}: {present} now exist, so the upstream test runs again; drop the entry"


def test_fork_runner_skips_name_real_tests_and_their_follow_up():
    for nodeid, reason in (baseline.FORK_RUNNER_SKIPS | baseline.FORK_MACOS_RUNNER_SKIPS).items():
        module, _, test = nodeid.partition("::")
        name = re.sub(r"\[.*\]$", "", test.rsplit("::", 1)[-1])  # hc-1203: a parametrized id names its function
        source = (REPO / module).read_text(encoding="utf-8")
        assert re.search(rf"^\s*(async )?def {re.escape(name)}\(", source, re.MULTILINE), nodeid  # hc-1317: async tests too
        assert "follow-up" in reason, f"{nodeid}: a fork-runner skip must name the follow-up that removes it"


def test_fork_runner_skips_apply_only_in_the_fork_s_github_actions(monkeypatch):
    class Item:
        def __init__(self, nodeid):
            self.nodeid, self.markers = nodeid, []

        def add_marker(self, marker):
            self.markers.append(marker)

    name, value = baseline.FORK_CI_SIGNAL

    def skipped(signal):
        if signal is None:
            monkeypatch.delenv(name, raising=False)
        else:
            monkeypatch.setenv(name, signal)
        items = [Item(nodeid) for nodeid in baseline.FORK_RUNNER_SKIPS]
        baseline.pytest_collection_modifyitems(None, items)
        return [bool(item.markers) for item in items]

    assert skipped(value) == [True] * len(baseline.FORK_RUNNER_SKIPS)
    assert not any(skipped(None)), "a developer's own run must exercise them"
    assert not any(skipped("false")), "only GitHub Actions' own value counts"


def test_macos_runner_skips_apply_only_on_the_fork_s_macos_runner(monkeypatch):
    """hc-1203: the fork's Linux runner passes these, so only its macOS run (and no developer's) skips them."""
    class Item:
        def __init__(self, nodeid):
            self.nodeid, self.markers = nodeid, []

        def add_marker(self, marker):
            self.markers.append(marker)

    name, value = baseline.FORK_CI_SIGNAL
    assert baseline.FORK_MACOS_RUNNER_SKIPS

    def skipped(platform, signal):
        monkeypatch.setattr(baseline, "sys", SimpleNamespace(platform=platform))
        if signal is None:
            monkeypatch.delenv(name, raising=False)
        else:
            monkeypatch.setenv(name, signal)
        items = [Item(nodeid) for nodeid in baseline.FORK_MACOS_RUNNER_SKIPS]
        baseline.pytest_collection_modifyitems(None, items)
        return [bool(item.markers) for item in items]

    assert all(skipped("darwin", value)), "the fork's macOS runner must skip them"
    assert not any(skipped("linux", value)), "the fork's Linux runner passes them: they must run there"
    assert not any(skipped("darwin", None)), "a developer's own Mac must exercise them"


def test_fork_ci_signal_reaches_pytest_through_the_hermetic_runner():
    """scripts/run_tests.sh runs pytest under `env -i`: a signal it does not forward never arrives.

    The first version read GITHUB_REPOSITORY, which the runner drops, so the skips never fired in CI
    while the in-process check above (which sets the variable itself) stayed green.
    """
    text = (REPO / "scripts/run_tests.sh").read_text(encoding="utf-8-sig")
    allow = re.search(r"for _test_var in (.*?); do", text, re.DOTALL)
    assert allow, "run_tests.sh no longer forwards test variables through one allowlist loop"
    forwarded = allow.group(1).split()
    assert baseline.FORK_CI_SIGNAL[0] in forwarded, f"{baseline.FORK_CI_SIGNAL[0]} is not forwarded: {forwarded}"


def test_plugin_is_registered_for_every_pytest_run():
    addopts = tomllib.loads((REPO / "pyproject.toml").read_text(encoding="utf-8"))["tool"]["pytest"]["ini_options"]["addopts"]
    assert "-p tests._fixtures.apex_desktop_baseline" in addopts


# --- hc-1317: the Linux bundled-build skips follow the workflow's placeholder jobs ----------------


def _bundled_release(tmp_path, names: dict[str, str]):
    jobs = "".join(f"  {job}:\n    name: {name}\n    runs-on: ubuntu-24.04\n" for job, name in names.items())
    workflow = tmp_path / "desktop-bundled-release.yml"
    workflow.write_text(f"on: push\njobs:\n{jobs}", encoding="utf-8")
    return workflow


@pytest.mark.parametrize("names, disabled", [
    ({"build-linux-x64": "bundled linux-x64 (disabled for now)",
      "build-linux-arm64": "bundled linux-arm64 (disabled for now)"}, True),
    ({"build-linux-x64": "bundled linux-x64 (disabled for now)",
      "build-linux-arm64": "bundled ${{ matrix.target.name }}"}, False),
    ({"build-linux-x64": "bundled ${{ matrix.target.name }}",
      "build-linux-arm64": "bundled ${{ matrix.target.name }}"}, False),
    ({"build-linux-x64": "bundled linux-x64 (disabled for now)"}, False),
], ids=["both-placeholders", "arm64-re-enabled", "both-re-enabled", "arm64-job-gone"])
def test_linux_bundle_skips_hold_only_while_both_placeholders_stand(tmp_path, names, disabled):
    assert baseline.linux_bundles_disabled(_bundled_release(tmp_path, names)) is disabled


def test_the_real_workflow_is_read_the_same_way():
    """The predicate reads the job names the fork's Linux release workflow (desktop-release-linux.yml) actually has."""
    text = (REPO / baseline.BUNDLED_RELEASE_WORKFLOW).read_text(encoding="utf-8")
    placeholders = all(re.search(rf"^  {job}:\n    name: [^\n]*\(disabled for now\)$", text, re.MULTILINE)
                       for job in baseline.LINUX_BUNDLE_JOBS)
    assert baseline.linux_bundles_disabled() is placeholders


def test_linux_bundle_skips_name_real_tests():
    for entry in baseline.LINUX_BUNDLE_SKIPS:
        module, _, test = entry.partition("::")
        source = REPO / module
        assert source.is_file(), f"{module} no longer exists; drop the entry"
        if test:
            assert re.search(rf"^def {re.escape(test)}\(", source.read_text(encoding="utf-8"), re.MULTILINE), entry


@pytest.mark.parametrize("disabled", [True, False])
def test_linux_bundle_skips_mark_only_their_tests(monkeypatch, disabled):
    class Item:
        def __init__(self, nodeid):
            self.nodeid, self.markers = nodeid, []

        def add_marker(self, marker):
            self.markers.append(marker)

    monkeypatch.setattr(baseline, "linux_bundles_disabled", lambda: disabled)
    monkeypatch.delenv(baseline.FORK_CI_SIGNAL[0], raising=False)
    linux = ["tests/ci/test_linux_desktop_builds.py::test_linux_builds_run_for_candidate_phase_only",
             "tests/ci/test_linux_desktop_builds.py::test_linux_userland_can_load_electron[linux-x64]",
             "tests/ci/test_commit_claim_trust_boundary.py::"
             "test_untrusted_claims_route_only_to_read_only_native_legs_and_skip_linux[commit-claim]"]
    others = ["tests/ci/test_commit_claim_trust_boundary.py::test_untrusted_claims_route_only_to_read_only_native_legs",
              "tests/ci/test_linux_desktop_builds_extra.py::test_x"]
    items = [Item(nodeid) for nodeid in linux + others]
    baseline.pytest_collection_modifyitems(None, items)
    assert [bool(item.markers) for item in items] == [disabled] * len(linux) + [False] * len(others)


# --- hc-1400: the checkout check without the Linux placeholders, and the fork-policy skips ---------------


def test_the_placeholders_live_in_the_workflow_upstream_moved_the_linux_builds_to():
    """v1.0.4 moved the Linux builds out of desktop-bundled-release.yml; the predicate must follow them."""
    assert baseline.BUNDLED_RELEASE_WORKFLOW == ".github/workflows/desktop-release-linux.yml"
    bundled = (REPO / ".github/workflows/desktop-bundled-release.yml").read_text(encoding="utf-8")
    assert not any(re.search(rf"^  {job}:$", bundled, re.MULTILINE) for job in baseline.LINUX_BUNDLE_JOBS)


def test_the_checkout_check_drops_only_the_linux_placeholder_jobs():
    linux = Path(baseline.BUNDLED_RELEASE_WORKFLOW).name
    doc = {"jobs": {
        "validate": {"name": "Verify Linux candidate claim"},
        "build-linux-x64": {"name": "bundled linux-x64 (disabled for now)"},
        "build-linux-arm64": {"name": "bundled linux-arm64"},
        "smoke-linux-x64": {"name": "Smoke (disabled for now)"},
    }}
    assert set(baseline.without_linux_placeholders(linux, doc)["jobs"]) == {
        "validate", "build-linux-arm64", "smoke-linux-x64"}
    assert len(doc["jobs"]) == 4, "the loaded document itself is left alone"
    assert baseline.without_linux_placeholders("desktop-release-publish.yml", doc) is doc


def test_the_checkout_check_hook_patches_load_only_inside_that_test():
    linux = Path(baseline.BUNDLED_RELEASE_WORKFLOW).name

    def load(name):
        return {"jobs": {"build-linux-x64": {"name": "bundled linux-x64 (disabled for now)"}}}

    for nodeid, patched in ((baseline.CHECKOUT_THREADING_TEST, True), (baseline.CHECKOUT_THREADING_TEST + "x", False)):
        module = SimpleNamespace(load=load)
        hook = baseline.pytest_runtest_call(SimpleNamespace(nodeid=nodeid, module=module))
        next(hook)
        assert (module.load(linux)["jobs"] == {}) is patched
        with pytest.raises(StopIteration):
            hook.send(None)
        assert module.load is load


def test_the_checkout_check_hook_targets_a_real_test_that_reads_workflows_through_load():
    module, _, test = baseline.CHECKOUT_THREADING_TEST.partition("::")
    source = (REPO / module).read_text(encoding="utf-8")
    body = re.search(rf"^def {re.escape(test)}\(.*?(?=^def |\Z)", source, re.MULTILINE | re.DOTALL)
    assert body, f"{baseline.CHECKOUT_THREADING_TEST} no longer exists; drop the hook"
    assert "load(name)" in body.group(0), "the test no longer reads workflows through load(); the hook misses it"


def test_fork_policy_skips_name_real_tests_and_always_apply(monkeypatch):
    class Item:
        def __init__(self, nodeid):
            self.nodeid, self.markers = nodeid, []

        def add_marker(self, marker):
            self.markers.append(marker)

    for nodeid in baseline.FORK_POLICY_SKIPS:
        module, _, test = nodeid.partition("::")
        source = REPO / module
        assert source.is_file(), f"{module} no longer exists; drop the entry"
        assert re.search(rf"^def {re.escape(test)}\(", source.read_text(encoding="utf-8"), re.MULTILINE), nodeid
    monkeypatch.delenv(baseline.FORK_CI_SIGNAL[0], raising=False)
    items = [Item(nodeid) for nodeid in baseline.FORK_POLICY_SKIPS]
    baseline.pytest_collection_modifyitems(None, items)
    assert items and all(len(item.markers) == 1 for item in items)
