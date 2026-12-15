"""ApexNodes hc-1400: v1.0.4's auto-waive tests, replayed on a Python test leg the fork's CI really has.

Upstream's waiver and failure-report tests name its Python test slice
``Full CI pipeline / Python tests / Run tests (1/6)``. The fork's tests.yml runs a planned matrix named
``Run tests slice N/M`` (hc-1318), so scripts/releases/workflow_jobs.py finds no job of the fork's
workflows under upstream's name and refuses it as unknown (the fork's own slices are no waivable leg
either: its save-durations job waits on them). Those upstream cases are FORK_POLICY_SKIPS
(tests/_fixtures/apex_desktop_baseline.py). This module runs the same upstream test functions, unchanged,
with that one name swapped for the fork's executed Python e2e leg, so auto-waive, manual waive, the
publication state and the failure report stay covered against the fork's own workflows.
"""

from __future__ import annotations

import pytest

from scripts.releases import waiver, workflow_jobs
from tests.scripts import test_release_failure_report as report_tests
from tests.scripts import test_release_waiver as waiver_tests
from tests.scripts.test_release_entrypoint import source as source  # noqa: PLC0414 -- the replayed waive test's fixture

UPSTREAM_LEG = "Full CI pipeline / Python tests / Run tests (1/6)"
# ApexNodes hc-1400: tests.yml's e2e matrix job (`e2e (${{ matrix.slice }}/5)`): executed, and nothing but aggregators waits on it.
FORK_LEG = "Full CI pipeline / Python tests / e2e (1/5)"
# ApexNodes hc-1400: read before any patch, the names the replayed upstream tests were written with.
_AS_WRITTEN = (waiver_tests.CI_JOB, report_tests.LEG)


def _kind(name: str) -> workflow_jobs.Kind | None:
    caller = waiver.caller_of(name)
    return None if caller is None else workflow_jobs.kind(caller, name, frozenset({name}))


def test_upstream_s_leg_is_no_fork_job_and_the_stand_in_is_an_executed_leg():
    """Why the skips stand, and that the stand-in is an executed leg, as upstream's name is upstream."""
    assert _AS_WRITTEN == (UPSTREAM_LEG, UPSTREAM_LEG), "upstream renamed its leg: re-check the skips and this module"
    assert _kind(UPSTREAM_LEG) is not workflow_jobs.Kind.LEG, (
        "the fork's workflows now have upstream's Python leg: drop the FORK_POLICY_SKIPS entries and this module")
    assert _kind(FORK_LEG) is workflow_jobs.Kind.LEG


@pytest.fixture(autouse=True)
def _fork_leg(monkeypatch):
    """Every test of this module, the replayed upstream ones included, runs with the fork's leg."""
    monkeypatch.setattr(waiver_tests, "CI_JOB", FORK_LEG)
    monkeypatch.setattr(report_tests, "LEG", FORK_LEG)


_REPLAYED = (
    waiver_tests.test_a_red_test_leg_is_auto_waived_and_a_red_build_still_blocks,
    waiver_tests.test_waive_records_the_waiver_on_the_finished_attempt_then_reruns_its_failed_jobs,
    waiver_tests.test_a_waived_run_that_ends_red_is_green_for_publication_only_while_every_red_is_waived,
    report_tests.test_only_a_blocking_infra_red_reruns_and_auto_waived_legs_never_do,
    report_tests.test_relabelling_a_verdict_changes_only_the_report_text,
    report_tests.test_verdicts_separate_auto_waived_legs_from_blocking_jobs,
    report_tests.test_the_acceptance_gate_passes_a_red_test_leg_and_writes_the_failure_report,
)
# ApexNodes hc-1400: collected here under their upstream names; the function objects are shared, never marked or changed.
globals().update({test.__name__: test for test in _REPLAYED})
