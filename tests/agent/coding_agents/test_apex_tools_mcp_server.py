"""The MCP server that offers an assistant's APEX tools to the agent app by name: which names
it offers, where it reads them, and that a call goes through the engine's own dispatch."""

from __future__ import annotations

import asyncio

import pytest

from agent.coding_agents import apex_tools_mcp_server as server_mod

_CATALOG = [
    {
        "type": "function",
        "function": {
            "name": "doc_file_write",
            "description": "Write a document.",
            "parameters": {
                "type": "object",
                "properties": {"title": {"type": "string"}, "content": {"type": "string"}, "style": {"type": "string"}},
                "required": ["title", "content"],
            },
        },
    },
    {"type": "function", "function": {"name": "generate_image", "description": "Make an image.", "parameters": None}},
]


@pytest.fixture
def engine(monkeypatch):
    """The engine's tool catalog and dispatch, recorded."""
    seen: dict = {"catalog_kwargs": [], "calls": []}

    def get_tool_definitions(**kwargs):
        seen["catalog_kwargs"].append(kwargs)
        # The assembled list folds plugin tools behind tool_search: only the unfolded one names them.
        return _CATALOG if kwargs.get("skip_tool_search_assembly") else [_CATALOG[1]]

    def handle_function_call(name, args):
        seen["calls"].append((name, args))
        return '{"path": "/out/周报.docx"}'

    monkeypatch.setattr("tools.schemas.get_tool_definitions", get_tool_definitions)
    monkeypatch.setattr("tools.calls.handle_function_call", handle_function_call)
    return seen


@pytest.mark.parametrize(
    ("raw", "names"),
    [
        ("doc_file_write", ("doc_file_write",)),
        (" doc_file_write , generate_image ,, doc_file_write ", ("doc_file_write", "generate_image")),
        ("", ()),
    ],
)
def test_the_names_come_from_the_environment(monkeypatch, raw: str, names: tuple) -> None:
    monkeypatch.setenv(server_mod.ENV_TOOLS, raw)
    assert server_mod.requested_tool_names() == names


def test_it_offers_only_the_named_tools_this_profile_has(engine, capsys) -> None:
    server, offered = server_mod.build_server(("doc_file_write", "not_a_tool"))

    assert offered == ["doc_file_write"]
    listed = asyncio.run(server.list_tools())
    assert [tool.name for tool in listed] == ["doc_file_write"]
    assert listed[0].description == "Write a document."
    assert set(listed[0].input_schema["properties"]) == {"title", "content", "style"}
    assert sorted(listed[0].input_schema["required"]) == ["content", "title"]
    assert "'not_a_tool' is not available in this profile" in capsys.readouterr().err
    assert engine["catalog_kwargs"] == [{"quiet_mode": True, "skip_tool_search_assembly": True}]


def test_a_call_runs_through_the_engines_own_dispatch(engine) -> None:
    server, _ = server_mod.build_server(("doc_file_write",))

    result = asyncio.run(server.call_tool("doc_file_write", {"title": "周报", "content": "正文"}))

    # The optional argument the app left out is not forwarded as None.
    assert engine["calls"] == [("doc_file_write", {"title": "周报", "content": "正文"})]
    assert '{"path": "/out/周报.docx"}' in str(result)


def test_with_no_names_it_does_not_start(monkeypatch, capsys) -> None:
    monkeypatch.delenv(server_mod.ENV_TOOLS, raising=False)
    assert server_mod.main() == 2
    assert "APEX_BRAIN_TOOLS is empty" in capsys.readouterr().err
