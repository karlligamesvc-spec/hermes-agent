"""ApexNodes hc-1317: every upstream module an overlay seam waits for still exists.

A seam arms its patch with ``post_import.when_imported(<module>, patch)`` (or imports the module when it
applies). ``when_imported`` never fails for a module that is gone: it records the patch and waits for an
import that never comes. So when upstream moves a module, the seam goes quiet with nothing red. v0.23.5
moved ``tools/cronjob_job_args.py`` to ``cron/job_args.py``: ``cron_desktop_delivery`` kept waiting for the
old name, and a Desktop chat's scheduled job told the user upstream's "will NOT be delivered back".

This scans every ``*_MODULE`` / ``*_MODULES`` string constant and every literal ``when_imported("…")``
target in ``apex_overlay/`` and the APEX plugins, and requires each to name a module in this tree, under
the name the tree imports it by. v0.23.6 moved modules into new packages (``tools.browser_session`` is
``browser.session`` now) and left each old name as a generated shim (hermes_agent/compat/moves.py): the
file still exists, but the tree imports the new name, so a seam waiting for the old one would never run.
The same holds for ``model_tools``, kept only for releases and pinned plugins (hc-1318).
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
# Old names outside the MOVES table that nothing in the tree imports any more.
COMPAT_ONLY = {"model_tools": "tools.schemas / tools.calls"}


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


def _now_named(module: str):
    """The name the tree imports ``module`` by, when ``module`` is an old one; else None."""
    from hermes_agent.compat.moves import MOVES

    for old, new in MOVES.items():
        if module == old or module.startswith(old + "."):
            return new + module[len(old):]
    return COMPAT_ONLY.get(module)


TARGETS = [
    pytest.param(module, id=f"{path.relative_to(REPO)}:{line}:{module}")
    for path in SEAM_SOURCES
    for line, module in _module_names(path)
    # Top-level names count too: v0.23.6 moved ``toolsets`` to ``tools.toolsets``, and ``model_tools`` is compat only.
    if not module.startswith(OWN_PACKAGES)
]


def test_the_scan_finds_the_seams():
    # Not an empty sweep: the cron seams' targets alone are four of them.
    modules = {param.values[0] for param in TARGETS}
    assert {"cron.job_args", "tools.cronjob_tools", "cron.scheduler", "tui_gateway.server"} <= modules
    assert len(TARGETS) >= 30


def test_an_old_name_is_told_apart_from_the_one_the_tree_imports():
    # The table is read: a moved module, a module inside a moved package, the compat-only name, a current one.
    assert _now_named("tools.browser_session") == "browser.session"
    assert _now_named("tools.bot_desktop.runtime") == "bots.desktop.runtime"
    assert _now_named("model_tools") is not None
    assert _now_named("tools.schemas") is None
    # And the shim's file does exist: existence alone cannot tell them apart.
    assert _exists("tools.browser_session")


@pytest.mark.parametrize("module", TARGETS)
def test_every_seam_target_module_exists(module):
    assert _exists(module), f"{module} is not a module in this tree: the seam waiting for it would never run"
    assert _now_named(module) is None, (
        f"{module} is an old name (the tree imports {_now_named(module)}): the seam waiting for it would never run")
