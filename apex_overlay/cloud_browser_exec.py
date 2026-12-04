"""hc-1203 云端助手保留 browser_exec: in an APEX cloud container, browser_exec stays without ``terminal``.

Upstream drops ``browser_exec`` from every session whose tool array lacks ``terminal``
(``tools.schemas._rewrite_browser_exec``): the tool runs model-written Python on the host, and a session
without the terminal surface must not regain host execution through the browser. APEX's cloud assistants
run with ``terminal`` disabled (apex-nodes ``HOSTED_DISABLED_TOOLSETS``), and Hermes v0.23.0 removed
agent-browser, so under that gate they would have no tool left that opens a web page. Each of them runs
alone in its own container, where ``execute_code`` already runs model-written Python; hc-1203 keeps
``browser_exec`` there.

A cloud container is ``HERMES_MANAGED_RUNTIME=1`` (set in the image; :func:`apex_identity.managed_runtime`).
There the terminal gate lets ``browser_exec`` through. ``terminal`` itself stays off, and the tool's other
schema rewriters (the vision hint, the vault note) still read the session's real tool set. Anywhere else
(Desktop, a plain engine) the gate is upstream's.

Hooked in place from ``tools.schemas._rewrite_browser_exec``, the one function every caller of the gate goes
through: a fresh tool build (``tools.schemas._apply_dynamic_schemas``), a tool carried over from a pinned
tools[] (``agent.tool_snapshot._drop_gated_carried_tools``) and, since v0.23.5, that carried tool's rebuild
against the final names when the restore dropped a pinned one (``_refresh_name_dependent_defs``). No seam can patch it from ``apply()``:
``tools.schemas`` runs plugin discovery while it imports (hc-989; until v0.23.6 the gate lived in
``model_tools``, which did the same), and the composed ``browser_exec`` rewriter holds the function object it
was built with, so rebinding the module attribute would not reach it. apex-nodes reads the hook from the image
to report the tool as hosted (``capability_scan``); contract ``cloud-browser-exec-v023-hc1203`` there.
"""

from __future__ import annotations

from apex_overlay.apex_identity import managed_runtime


def keeps_browser_exec() -> bool:
    """True in an APEX cloud container: a session there keeps ``browser_exec`` without ``terminal``."""
    return managed_runtime()
