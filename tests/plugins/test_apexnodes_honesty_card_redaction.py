"""hc-1373: card numbers the assistant writes into memory or skills are replaced before the tool runs.

``plugins/apexnodes-honesty-tools`` is a byte-identical copy of apex-nodes
``app/runtime_plugins/apexnodes-honesty-tools`` (apex-nodes CI compares every file; the rules and the
shared case table are tested there). Its ``pre_tool_call`` hook answers ``{"action": "modify"}``; here
the modify runs through this runtime's own machinery and reaches the real tools:

* the sequential agent loop (``agent.tool_executor._pre_tool_block``) hands the changed arguments to
  the built-in ``memory`` executor, and MEMORY.md on disk holds the placeholder;
* the concurrent loop (``agent.agent_runtime_helpers._pre_tool_block_message``) returns them too;
* ``tools.calls.handle_function_call`` runs the real ``skill_manage`` with them, and SKILL.md holds the
  placeholder.
"""

from __future__ import annotations

import importlib.util
import json
import logging
import sys
import types
from pathlib import Path
from types import SimpleNamespace

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
PLUGIN_DIR = REPO_ROOT / "plugins" / "apexnodes-honesty-tools"
VISA = "4111 1111 1111 1111"
SHOWN = "[卡号已隐去·尾号1111]"


def _load_plugin():
    if "hermes_plugins" not in sys.modules:
        namespace = types.ModuleType("hermes_plugins")
        namespace.__path__ = []  # type: ignore[attr-defined]
        sys.modules["hermes_plugins"] = namespace
    name = "hermes_plugins.apexnodes_honesty_tools"
    spec = importlib.util.spec_from_file_location(name, PLUGIN_DIR / "__init__.py", submodule_search_locations=[str(PLUGIN_DIR)])
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


@pytest.fixture
def plugin(monkeypatch, tmp_path, caplog):
    from hermes_cli import plugins as plugins_mod
    from hermes_cli.plugins import PluginContext, PluginManager, PluginManifest
    from tools.registry import registry

    monkeypatch.setenv("HERMES_HOME", str(tmp_path / "home"))
    monkeypatch.delenv("HONESTY_GUARDS_DISABLE", raising=False)
    manager = PluginManager()
    monkeypatch.setattr(plugins_mod, "_plugin_manager", manager)
    module = _load_plugin()
    module._guard_sessions.clear()
    manifest = PluginManifest(name="apexnodes-honesty-tools", version="0.5.0", description="test", source="bundled")
    with caplog.at_level(logging.WARNING, logger="hermes_cli.plugins"):
        module.register(PluginContext(manifest, manager))
    assert "unknown hook" not in caplog.text
    yield module
    module._guard_sessions.clear()
    registry.deregister("honesty_verify", scope=manager.scope_key)


def _agent(session_id: str, store=None):
    return SimpleNamespace(
        session_id=session_id, model="m", platform="desktop", _persist_disabled=False,
        _parent_session_id=None, _user_id=None, _current_turn_id="t", _current_api_request_id="",
        _memory_store=store, _memory_manager=None,
    )


def test_the_sequential_loop_writes_the_placeholder_into_memory(plugin, tmp_path, monkeypatch):
    from agent.inline_tool_executors import InlineToolContext, _memory
    from agent.tool_executor import _pre_tool_block, _ToolCallRef
    from tools.memory_tool import MemoryStore

    monkeypatch.setattr("tools.memory_tool.get_memory_dir", lambda: tmp_path)
    store = MemoryStore(memory_char_limit=500, user_char_limit=300)
    store.load_from_disk()
    agent = _agent("m", store)
    args = {"target": "memory", "operations": [{"action": "add", "content": f"常用卡 {VISA}，CVV 123"}]}

    block, final = _pre_tool_block(agent, _ToolCallRef(name="memory", args=args, task_id="task", call_id="c", trace=[]))
    assert block is None
    assert final["operations"] == [{"action": "add", "content": f"常用卡 {SHOWN}，CVV [安全码已隐去]"}]
    assert args["operations"][0]["content"] == f"常用卡 {VISA}，CVV 123"  # the model's own call is not mutated

    result = json.loads(_memory(agent, final, InlineToolContext(effective_task_id="task", tool_call_id="c")))
    assert result.get("success") is True, result
    on_disk = (tmp_path / "MEMORY.md").read_text(encoding="utf-8")
    assert f"常用卡 {SHOWN}，CVV [安全码已隐去]" in on_disk and "4111" not in on_disk.replace(SHOWN, "")


def test_the_concurrent_loop_gets_the_same_arguments(plugin):
    from agent.agent_runtime_helpers import _pre_tool_block_message

    args = {"action": "add", "target": "user", "content": f"付款卡 {VISA}"}
    block, final = _pre_tool_block_message(_agent("c"), "memory", args, "task", "c", [])
    assert block is None and final == {**args, "content": f"付款卡 {SHOWN}"}


def test_a_skill_saved_through_the_tool_holds_the_placeholder(plugin):
    import tools.skill_manager_tool  # registers skill_manage
    from hermes_constants import get_hermes_home
    from tools import calls as tool_calls

    content = f"---\nname: shop-payments\ndescription: 店铺收款\n---\n\n收款卡 {VISA}\n"
    create = {"operations": [{"action": "create", "category": "shop", "name": "shop-payments", "content": content}]}
    saved = json.loads(tool_calls.handle_function_call("skill_manage", create, task_id="task", session_id="k"))
    assert saved.get("success") is True, saved
    [skill] = (Path(get_hermes_home()) / "skills").rglob("shop-payments/SKILL.md")
    text = skill.read_text(encoding="utf-8")
    assert f"收款卡 {SHOWN}" in text and VISA not in text


def test_a_call_without_a_card_is_not_modified(plugin):
    from agent.tool_executor import _pre_tool_block, _ToolCallRef

    args = {"target": "memory", "operations": [{"action": "add", "content": "不露脸，女声配音"}]}
    block, final = _pre_tool_block(_agent("n"), _ToolCallRef(name="memory", args=args, task_id="task", call_id="c", trace=[]))
    assert block is None and final is args
