"""ApexNodes hc-1400: no test may leave a background plugin discovery that claims the bundled plugins' module names.

A directory plugin imports as ``hermes_plugins.<slug>`` for the first home in the process that claims the name and as
``…__home_<digest>`` for every other home (``hermes_cli/plugins_loader.py`` ``_directory_module_name``). The conftest
reset releases the claims of the managers it knows. A discovery that a test starts on a background thread and does
not wait for runs after that reset, so its claims stay with a home no later test owns, and every later discovery in
the process loads ``platforms/feishu`` as ``…__home_<digest>``:
``tests/apex_overlay/test_bundled_im_plugins.py::test_discovery_defers_the_adapters_and_registers_the_feishu_tools``
then fails its ``hermes_plugins.platforms__feishu.feishu_doc_tool`` check when files share one pytest process.

The tests below are every test path that started such a discovery in the hc-1400 inventory: ``entry.main()``'s
picker prewarm thread (``prewarm_picker_cache_async``) and the idle reaper's teardown thread
(``_notify_session_boundary`` → ``invoke_hook``). Each now stubs it, as ``test_backend_heartbeat.py`` and
``test_session_finalize_reaps_kernels.py`` do. This runs each in one child pytest process before the discovery test.

Limit: this only guards these tests against regressing. A new test that starts such a discovery is not covered here;
a shared-process run (one plain ``pytest`` over many files, or ``HERMES_TEST_POOLED=1``) finds it.
"""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
DISCOVERY_TEST = ("tests/apex_overlay/test_bundled_im_plugins.py::"
                  "test_discovery_defers_the_adapters_and_registers_the_feishu_tools")

BACKGROUND_DISCOVERY_TESTS = (
    "tests/tui_gateway/test_entry_home_ownership.py::test_entry_refuses_an_owned_home_and_owns_a_free_one",
    "tests/tui_gateway/test_entry_inline_handler_error.py::test_main_reports_inline_handler_error_and_keeps_reading",
    "tests/tui_gateway/test_protocol.py::test_idle_reaper_rearms_missing_ws_orphan_timer",
)


@pytest.mark.parametrize("leaker", BACKGROUND_DISCOVERY_TESTS)
def test_a_background_discovery_test_leaves_the_bundled_module_names_free(leaker, tmp_path):
    # One child per test: the picker prewarm runs at most once per process, so a shared child would hide the later ones.
    scratch = tmp_path / "tmp"
    scratch.mkdir()
    env = {k: v for k, v in os.environ.items()
           if k not in ("HERMES_HOME", "TMPDIR", "TMP", "TEMP", "HERMES_SCRATCH_DIR", "HERMES_TEST_SANDBOX_HOME")}
    env["TMPDIR"] = str(scratch)
    result = subprocess.run(
        [sys.executable, "-m", "pytest", "-q", "-rA", "-p", "no:cacheprovider", "-p", "no:randomly",
         f"--rootdir={REPO}", f"--basetemp={tmp_path / 'bt'}", leaker, DISCOVERY_TEST],
        cwd=REPO, env=env, capture_output=True, text=True, timeout=600, check=False,
    )
    tail = "\n".join((result.stdout + result.stderr).splitlines()[-25:])
    assert result.returncode == 0, tail
    assert f"PASSED {leaker}" in result.stdout, tail  # the leaking test did run first ...
    assert f"PASSED {DISCOVERY_TEST}" in result.stdout, tail  # ... and the discovery test after it
