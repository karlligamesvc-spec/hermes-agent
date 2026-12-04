"""Contract tests for the v0.20 Feishu cold-start overlay (hc-384/385)."""

from __future__ import annotations

import ast
import asyncio
import inspect
import textwrap
import types

import pytest

from apex_overlay import gateway_bootstrap


def test_seam_target_and_dependencies_exist():
    from gateway.run import GatewayRunner

    create = getattr(GatewayRunner, gateway_bootstrap._TARGET_CREATE_METHOD, None)
    assert create is not None
    assert list(inspect.signature(create).parameters)[:3] == ["self", "platform", "config"]

    expected = {
        "_connect_adapter_with_timeout": ["self", "adapter", "platform"],
        "_safe_adapter_disconnect": ["self", "adapter", "platform"],
        "_wire_adapter_handlers": ["self", "adapter"],
        "_publish_primary_adapter": ["self", "platform", "adapter"],
        "_startup_retry_entry": ["self", "platform", "adapter", "platform_config"],
    }
    for name, prefix in expected.items():
        fn = getattr(GatewayRunner, name, None)
        assert fn is not None, f"GatewayRunner.{name} moved; update the overlay"
        assert list(inspect.signature(fn).parameters)[: len(prefix)] == prefix

    status = inspect.signature(GatewayRunner._update_platform_runtime_status).parameters
    assert {"platform_state", "error_code", "error_message"}.issubset(status)
    assert "platform" in inspect.signature(GatewayRunner._schedule_resume_pending_sessions).parameters
    from gateway.platforms.base import BasePlatformAdapter
    assert isinstance(BasePlatformAdapter.send_path_degraded, property)
    assert BasePlatformAdapter.DEGRADED_STATUS_MESSAGE


def test_boot_wires_and_publishes_with_the_helpers_the_seam_calls():
    """The background task stands in for boot's create → wire → connect → publish, with boot's own helpers."""
    from gateway.run import GatewayRunner as runner

    assert "_wire_adapter_handlers" in _calls(runner._prepare_primary_adapter)
    assert "_publish_primary_adapter" in _calls(runner._start_aggregate_connect_results)
    assert "_startup_retry_entry" in _calls(runner._startup_queue_transient_failure)


def test_apply_wraps_create_adapter_and_binds_helpers_idempotently():
    from gateway.run import GatewayRunner

    original = GatewayRunner._create_adapter
    gateway_bootstrap._APPLIED = False
    try:
        assert gateway_bootstrap.apply() is True
        wrapped = GatewayRunner._create_adapter
        assert getattr(wrapped, gateway_bootstrap._MARK, False) is True
        for name in gateway_bootstrap._HELPER_NAMES:
            assert hasattr(GatewayRunner, name)
        assert gateway_bootstrap.apply() is True
        assert GatewayRunner._create_adapter is wrapped
    finally:
        GatewayRunner._create_adapter = original
        gateway_bootstrap._APPLIED = False


class _Platform:
    def __init__(self, value: str):
        self.value = value

    def __hash__(self):
        return hash(self.value)


class _Adapter:
    DEGRADED_STATUS_MESSAGE = "connected but not yet confirmed active"

    def __init__(self, platform, *, degraded: bool = False):
        self.platform = platform
        self.connected = False
        self.has_fatal_error = False
        self.send_path_degraded = degraded
        self._platform_lock_takeover_allowed = False


def _stub_runner():
    """A runner with boot's helpers recorded (``calls``, ``statuses``) and upstream's own retry-entry builders."""
    from gateway.run import GatewayRunner

    stub = types.SimpleNamespace()
    stub.adapters = {}
    stub._failed_platforms = {}
    stub._background_tasks = set()
    stub._platform_lock_takeover_on_start = True
    stub.delivery_router = types.SimpleNamespace(adapters={})
    stub.calls = []
    stub.statuses = []

    def wire(adapter):
        stub.calls.append(("wire", adapter.platform.value, adapter.connected))

    def publish(platform, adapter):
        stub.calls.append(("publish", platform.value, adapter.connected))
        stub.adapters[platform] = adapter

    stub._wire_adapter_handlers = wire
    stub._publish_primary_adapter = publish
    stub._update_platform_runtime_status = lambda platform, **fields: stub.statuses.append((platform, fields))
    stub._adapter_credential_claim = lambda *_a: "credential"
    stub._adapter_listener_claim = lambda *_a: "listener"
    stub._schedule_resume_pending_sessions = lambda **_k: None
    for name in ("_startup_retry_entry", "_reconnect_queue_entry"):
        setattr(stub, name, types.MethodType(getattr(GatewayRunner, name), stub))

    async def connect(adapter, _platform):
        await asyncio.sleep(0)
        adapter.connected = True
        return True

    async def disconnect(*_a):
        return None

    stub._connect_adapter_with_timeout = connect
    stub._safe_adapter_disconnect = disconnect
    for name, fn in (
        ("_apex_prepare_background_adapter", gateway_bootstrap._prepare_background_adapter),
        ("_apex_register_background_adapter", gateway_bootstrap._register_background_adapter),
        ("_apex_queue_platform_retry", gateway_bootstrap._queue_platform_retry),
        (
            "_apex_create_and_connect_adapter_in_background",
            gateway_bootstrap._create_and_connect_adapter_in_background,
        ),
    ):
        setattr(stub, name, types.MethodType(fn, stub))
    return stub


@pytest.mark.asyncio
async def test_feishu_creation_is_deferred_but_other_platforms_stay_inline():
    stub = _stub_runner()
    feishu = _Platform("feishu")
    telegram = _Platform("telegram")
    created: list[str] = []

    def original(self, platform, _config):
        created.append(platform.value)
        return _Adapter(platform)

    wrapped = gateway_bootstrap._wrap_create_adapter(original)
    config = types.SimpleNamespace(enabled=True)

    assert wrapped(stub, feishu, config) is None
    assert created == [], "Feishu construction must not run on the startup stack"
    assert len(stub._background_tasks) == 1

    inline = wrapped(stub, telegram, config)
    assert isinstance(inline, _Adapter)
    assert created == ["telegram"]

    await asyncio.gather(*list(stub._background_tasks))
    assert created == ["telegram", "feishu"]
    # boot's order: wired before connect, published once connected
    assert stub.calls == [("wire", "feishu", False), ("publish", "feishu", True)]
    assert stub.adapters[feishu].connected is True
    assert stub.delivery_router.adapters is stub.adapters
    assert stub.adapters[feishu]._platform_lock_takeover_allowed is False
    assert [fields["platform_state"] for _, fields in stub.statuses] == ["connecting", "connected"]


@pytest.mark.parametrize("degraded, state", [(False, "connected"), (True, "retrying")])
def test_a_connected_adapter_is_stamped_as_boot_stamps_it(degraded, state):
    stub = _stub_runner()
    feishu = _Platform("feishu")
    stub._apex_register_background_adapter(feishu, _Adapter(feishu, degraded=degraded))

    assert stub.statuses == [("feishu", {
        "platform_state": state, "error_code": None,
        "error_message": _Adapter.DEGRADED_STATUS_MESSAGE if degraded else None,
    })]


@pytest.mark.asyncio
async def test_failed_background_connect_keeps_v020_retry_claims():
    stub = _stub_runner()
    feishu = _Platform("feishu")
    adapter = _Adapter(feishu)

    async def fail_connect(*_a):
        return False

    stub._connect_adapter_with_timeout = fail_connect
    await stub._apex_create_and_connect_adapter_in_background(
        feishu,
        types.SimpleNamespace(enabled=True),
        lambda *_a: adapter,
        False,
    )

    retry = stub._failed_platforms[feishu]
    assert retry["credential_claim"] == "credential"
    assert retry["listener_claim"] == "listener"
    assert retry["attempts"] == 1
    # upstream's own entry: the watcher's attention clock and the adapter it replaces come with it
    assert retry["predecessor"] is adapter and "queued_at" in retry
    assert stub.statuses[-1] == ("feishu", {
        "platform_state": "retrying", "error_code": None, "error_message": "failed to connect"})


def test_plugin_register_applies_gateway_bootstrap_seam():
    from tests.apex_overlay.conftest import run_plugin_register_with_stubbed_seams

    called = run_plugin_register_with_stubbed_seams("_apex_overlay_plugin_under_test_gw")
    assert "gateway_bootstrap" in called


def _calls(method) -> list[str]:
    """What ``method``'s body calls, in source order: ``self.x(...)`` as ``x``, a bare ``f(...)`` as ``f``."""
    tree = ast.parse(textwrap.dedent(inspect.getsource(method)))
    calls = sorted((node for node in ast.walk(tree) if isinstance(node, ast.Call)),
                   key=lambda node: (node.lineno, node.col_offset))
    return [getattr(node.func, "attr", None) or getattr(node.func, "id", None) for node in calls]


def test_plugin_discovery_precedes_first_adapter_creation():
    """Startup discovers plugins (which applies this seam) before it creates the first adapter, and that
    creation calls ``_create_adapter`` on the event loop, where the wrapper can schedule its task.

    hc-1317: v0.23.5 moved the boot's create out of ``_start_prefilter_platforms`` into
    ``_prepare_primary_adapter`` → ``_create_adapter_off_loop_deps``, so the chain is followed through the
    real ``GatewayRunner`` methods instead of searching one file for both strings."""
    from gateway.run import GatewayRunner as runner

    start = _calls(runner._start_impl)
    recover = start.index("_start_recover_previous_run")
    assert recover < start.index("_start_prefilter_platforms")
    assert not {"_prepare_primary_adapter", "_create_adapter_off_loop_deps", "_create_adapter"} & set(start[:recover])
    assert "_start_register_plugins_relay_hooks" in _calls(runner._start_recover_previous_run)
    assert "discover_plugins" in _calls(runner._start_register_plugins_relay_hooks)

    assert "_prepare_primary_adapter" in _calls(runner._start_prefilter_platforms)
    assert "_create_adapter_off_loop_deps" in _calls(runner._prepare_primary_adapter)
    # Called directly, not handed to an executor: a worker thread has no running loop for create_task.
    assert "_create_adapter" in _calls(runner._create_adapter_off_loop_deps)


def test_apex_overlay_enabled_in_config():
    from pathlib import Path

    cfg = (Path(__file__).resolve().parents[2] / "cli-config.yaml.example").read_text(encoding="utf-8")
    assert "apex-overlay" in cfg
