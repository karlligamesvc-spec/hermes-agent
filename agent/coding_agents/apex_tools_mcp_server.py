"""Stdio MCP server that offers named APEX tools to the agent app running an assistant's conversation.

``agent/transports/hermes_tools_mcp_server.py`` offers Codex a fixed list of core
tools and reads the assembled tool list, where plugin tools are folded behind
``tool_search``. This server takes the names from the environment and reads the
unfolded catalog, so a ``plugins/apexnodes-*`` tool can be offered by name. Each
call runs on this side through ``tools.calls.handle_function_call``, the engine's
own dispatch, so the tool's pre-call hooks and its own limits apply as they do in
an engine turn.

The agent app starts it per thread (Codex: ``config["mcp_servers.apex-tools"]`` on
``thread/start`` / ``thread/resume``, see ``brain.py``), next to the servers the user
set up; nothing is written to the user's own agent-app config.

Run: ``python -P -m agent.coding_agents.apex_tools_mcp_server`` with

- ``HERMES_HOME``       the assistant's profile home (plugins, relay key, caches),
- ``APEX_BRAIN_TOOLS``  comma-separated tool names to offer.
"""

from __future__ import annotations

# First, like every entry point: stdio, import-path and environ-lifetime fixes (hermes_bootstrap).
# Only as ``python -m``: ``brain.py`` imports this module for its constants.
if __name__ == "__main__":
    try:
        import hermes_bootstrap
    except ModuleNotFoundError:
        pass  # a partial update can leave the bootstrap unregistered

import logging
import os
import sys
from typing import Any

#: The ``mcp_servers`` key the assistant's tools are offered under.
SERVER_NAME = "apex-tools"
ENV_TOOLS = "APEX_BRAIN_TOOLS"


def requested_tool_names(raw: str | None = None) -> tuple[str, ...]:
    """The tool names in ``raw`` (default: ``APEX_BRAIN_TOOLS``), in order, each once."""
    text = os.environ.get(ENV_TOOLS, "") if raw is None else raw
    return tuple(dict.fromkeys(name.strip() for name in text.split(",") if name.strip()))


def build_server(tool_names: tuple[str, ...]) -> tuple[Any, list[str]]:
    """The MCP server and the names it offers: those of ``tool_names`` this profile has.

    A name that is not registered, or that its own gate keeps off in this process,
    is left out and named on stderr; the app then sees a shorter list, never a tool
    that cannot run.
    """
    from mcp.server import MCPServer

    from agent.transports.hermes_tools_mcp_server import _signature_from_schema
    from tools.calls import handle_function_call
    from tools.schemas import get_tool_definitions

    server = MCPServer(
        SERVER_NAME,
        instructions="APEX assistant tools. Each tool runs on the APEX side, not in the agent app.",
    )
    # The unfolded catalog: the assembled list hides plugin tools behind tool_search.
    catalog = {
        td["function"]["name"]: td["function"]
        for td in (get_tool_definitions(quiet_mode=True, skip_tool_search_assembly=True) or [])
        if isinstance(td, dict) and td.get("type") == "function"
    }

    def _make_handler(tool_name: str, schema: dict | None, description: str):
        # The SDK derives the input schema from the callable's signature, so it is built from the tool's own schema.
        signature, annotations = _signature_from_schema(schema)

        def _dispatch(**kwargs: Any) -> str:
            # Drop None so unset optionals are not forwarded to the handler. A tool reports its own
            # failure in its result; anything it raises becomes the SDK's error result for this call.
            return handle_function_call(tool_name, {key: value for key, value in kwargs.items() if value is not None})

        _dispatch.__name__ = tool_name
        _dispatch.__doc__ = description
        _dispatch.__signature__ = signature
        _dispatch.__annotations__ = {**annotations, "return": str}
        return _dispatch

    offered: list[str] = []
    for name in tool_names:
        spec = catalog.get(name)
        if spec is None:
            sys.stderr.write(f"{SERVER_NAME}: tool {name!r} is not available in this profile\n")
            continue
        description = spec.get("description") or f"APEX {name} tool"
        parameters = spec.get("parameters") or {"type": "object", "properties": {}}
        server.add_tool(_make_handler(name, parameters, description), name=name, description=description)
        offered.append(name)
    return server, offered


def main() -> int:
    logging.basicConfig(level=logging.WARNING, stream=sys.stderr)  # stdout is the MCP wire
    # Keep the engine's own banners off stdout.
    os.environ.setdefault("HERMES_QUIET", "1")
    os.environ.setdefault("HERMES_REDACT_SECRETS", "true")
    names = requested_tool_names()
    if not names:
        sys.stderr.write(f"{SERVER_NAME}: {ENV_TOOLS} is empty, nothing to offer\n")
        return 2
    server, offered = build_server(names)
    sys.stderr.write(f"{SERVER_NAME}: offering {offered}\n")
    server.run()  # stdio, which the agent app spawns this on
    return 0


if __name__ == "__main__":
    sys.exit(main())
