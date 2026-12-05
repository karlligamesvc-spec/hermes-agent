"""ApexNodes hc-1318: the client tools this bundled platform declares in ``provides_tools``.

The fork bundles this plugin as core's own ``plugins/platforms/feishu`` (``apex_overlay/bundled_im_plugins.py``),
and a bundled platform loads lazily: its adapter imports only when the gateway first asks for Feishu
(``hermes_cli.plugins_discovery.gate_manifest``). The loader registers a deferred platform's ``provides_tools`` at
discovery from this module's :func:`register_tools` (``_register_deferred_platform_tools``, the
``plugins/platforms/a2a`` shape), so feishu_doc_read and the feishu_drive_* tools exist in every process, as core's
``tools/feishu_doc_tool.py`` did before v0.23.6, and a saved ``hermes-feishu`` keeps resolving. Without this module
the loader warns on every discovery that the declared tools are missing. ``register()`` registers the same tools
again when the platform materializes; the second registration replaces the first.
"""

from .feishu_doc_tool import register_tools as register_doc_tools
from .feishu_drive_tool import register_tools as register_drive_tools


def register_tools(ctx) -> None:
    """Register the feishu_doc and feishu_drive tools, unless a core that still ships Feishu serves them."""
    from .register import core_ships_feishu
    if core_ships_feishu():
        return
    register_doc_tools(ctx)
    register_drive_tools(ctx)
