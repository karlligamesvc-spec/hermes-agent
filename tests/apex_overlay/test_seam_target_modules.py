"""ApexNodes hc-1317: every upstream module an overlay seam waits for still exists.

A seam arms its patch with ``post_import.when_imported(<module>, patch)`` (or imports the module when it
applies). ``when_imported`` never fails for a module that is gone: it records the patch and waits for an
import that never comes. So when upstream moves a module, the seam goes quiet with nothing red. v0.23.5
moved ``tools/cronjob_job_args.py`` to ``cron/job_args.py``: ``cron_desktop_delivery`` kept waiting for the
old name, and a Desktop chat's scheduled job told the user upstream's "will NOT be delivered back".

This scans every ``*_MODULE`` / ``*_MODULES`` string constant and every literal ``when_imported("…")``
target in ``apex_overlay/`` and the APEX plugins, and requires each to name a module in this tree.
"""

from __future__ import annotations

import ast
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
SEAM_SOURCES = sorted(
    [*REPO.joinpath("apex_overlay").glob("*.py"),
     *REPO.joinpath("plugins", "apex-overlay").rglob("*.py")]
)
# Names a seam declares on purpose that are not upstream modules of this tree.
OWN_PACKAGES = ("apex_overlay", "plugins.apex", "plugins.apexnodes")


def _module_names(path: Path) -> list[tuple[int, str]]:
    tree = ast.parse(path.read_text(encoding="utf-8"))
    found: list[tuple[int, str]] = []
    for node in ast.walk(tree):
        if isinstance(node, (ast.Assign, ast.AnnAssign)):
            targets = node.targets if isinstance(node, ast.Assign) else [node.target]
            names = [t.id for t in targets if isinstance(t, ast.Name)]
            if not any(n.endswith("_MODULE") or n.endswith("_MODULES") for n in names) or node.value is None:
                continue
            values = node.value.elts if isinstance(node.value, (ast.Tuple, ast.List, ast.Set)) else [node.value]
            found += [(node.lineno, v.value) for v in values if isinstance(v, ast.Constant) and isinstance(v.value, str)]
        elif (isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == "when_imported"
              and node.args and isinstance(node.args[0], ast.Constant) and isinstance(node.args[0].value, str)):
            found.append((node.lineno, node.args[0].value))
    return found


def _exists(module: str) -> bool:
    base = REPO.joinpath(*module.split("."))
    return base.with_suffix(".py").is_file() or base.joinpath("__init__.py").is_file()


TARGETS = [
    pytest.param(module, id=f"{path.relative_to(REPO)}:{line}:{module}")
    for path in SEAM_SOURCES
    for line, module in _module_names(path)
    if "." in module and not module.startswith(OWN_PACKAGES)
]


def test_the_scan_finds_the_seams():
    # Not an empty sweep: the cron seams' targets alone are four of them.
    modules = {param.values[0] for param in TARGETS}
    assert {"cron.job_args", "tools.cronjob_tools", "cron.scheduler", "tui_gateway.server"} <= modules
    assert len(TARGETS) >= 30


@pytest.mark.parametrize("module", TARGETS)
def test_every_seam_target_module_exists(module):
    assert _exists(module), f"{module} is not a module in this tree: the seam waiting for it would never run"
