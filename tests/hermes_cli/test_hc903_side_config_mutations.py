"""Real loopback side writers preserve a later model/credential commit.

Only fixture discovery, prompts and restarts are stubbed. The HTTP routes,
profile/auth resolution, YAML/.env writers and existing SQLite journal are real.
No gateway lifespan, external network, provider key or user HOME is used.
"""

from concurrent.futures import ThreadPoolExecutor, wait
import contextlib
from contextvars import ContextVar
import inspect
import ipaddress
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import threading
import time
from types import SimpleNamespace

import httpx
import pytest
import hermes_yaml as yaml

ROOT = Path(__file__).resolve().parents[2]
AUTHORITY = "90300000-0000-4000-8000-000000000015"
JOURNAL = ".desktop-model-mutations.sqlite3"


def _fixture_services():
    from hermes_cli import mcp_config, plugins_cmd
    from hermes_cli.web_routers import dashboard_ui, memory_providers, messaging, ops
    from plugins.memory.config_schema import ProviderConfigSchema, ProviderField

    for module in (dashboard_ui, memory_providers, ops):
        module._require_memory_provider_ready = lambda *_: None
    memory_providers.get_provider_config_schema = lambda name: ProviderConfigSchema(
        name=name, label="Fixture", fields=(ProviderField("endpoint", "Endpoint"),))
    memory_providers._normalize_memory_provider_schema = lambda *_: [
        {"key": "endpoint", "kind": "text", "default": "", "label": "Endpoint"}]
    memory_providers._read_memory_provider_existing_values = lambda *_: {}
    memory_providers._install_memory_provider_setup = lambda *_: {"fixture_install": "not-run"}
    # hc-911: v0.22 moved OpenViking to the plugin catalog; no bundled provider stands in.
    memory_providers._load_memory_provider = lambda name: None
    # None exercises the production fallback rather than a plugin override.
    original_load = memory_providers._load_memory_provider
    from agent.memory_provider import MemoryProvider

    class FixtureMemoryProvider(MemoryProvider):
        name = "fixture"

        def is_available(self):
            return True

        def initialize(self, *_args, **_kwargs):
            pass

        def get_tool_schemas(self):
            return []

    memory_providers._load_memory_provider = lambda name: (
        FixtureMemoryProvider() if name == "fixture" else original_load(name))
    # hc-1203: v0.23.0's apply first waits for the pairing bridge to flush (session_reserved / proc /
    # starting_process); a settled, connected record has no bridge left.
    messaging._whatsapp_record_or_404 = lambda *_: SimpleNamespace(
        status="connected", mode="bot", allowed_users="15555550123", account_phone="", account_id="", profile=None,
        session_reserved=False, starting_process=False, proc=None)
    messaging._telegram_record_or_404 = lambda *_: SimpleNamespace(
        bot_token="123456:hc903-fixture-bot", bot_username="hc903_fixture_bot")
    messaging._restart_gateway_after = lambda *_args, **_kw: {"restart_started": False}
    messaging._restart_gateway_after_whatsapp_onboarding = lambda *_: {"restart_started": False}
    messaging._multiplex_port_binding_conflict = lambda *_: None
    messaging._notify_multiplexer_hot_serve = lambda *_: False
    mcp_config._probe_single_server = lambda *_args, **_kw: [("keep", "Fixture"), ("drop", "Fixture")]
    from hermes_cli import curses_ui
    curses_ui.curses_checklist = lambda *_args, **_kw: {0}
    sys.stdin = SimpleNamespace(isatty=lambda: True)
    plugins_cmd._resolve_plugin_key = lambda name: (name, "user")
    plugins_cmd._get_plugin_toolset_key = lambda *_: "fixture_tools"


def _publish_runtime_ready(ready: Path, port: int):
    pending = ready.with_name(f".{ready.name}.{os.getpid()}.tmp")
    pending.write_text(json.dumps({"port": port}), encoding="utf-8")
    pending.replace(ready)


def _serve():
    """Owned child process; publish only its loopback port."""
    home, ready = map(Path, sys.argv[1:3])
    os.environ.update(HERMES_HOME=str(home), HOME=str(home.parent), HERMES_TEST_ISOLATION=str(home),
                      HERMES_DASHBOARD_SESSION_TOKEN="hc903-side-fixture-session")
    listener = socket.socket()
    listener.bind(("127.0.0.1", 0))
    listener.listen(128)
    port = listener.getsockname()[1]
    connect = socket.socket.connect

    def owned_only(sock, address):
        assert isinstance(address, tuple) and ipaddress.ip_address(address[0]).is_loopback and address[1] == port
        return connect(sock, address)

    socket.socket.connect = owned_only
    socket.socket.connect_ex = lambda sock, address: owned_only(sock, address) or 0
    import uvicorn
    from hermes_cli import config, mcp_config, plugins_cmd, plugins_cmd_capabilities, web_server
    from hermes_cli.web_routers import dashboard_ui, memory_providers, ops
    _fixture_services()
    entered, release = threading.Event(), threading.Event()
    # "yes": pause before the writer takes any lock; "inside": pause where it reads, under a route's write scope.
    paused = ContextVar("fixture_side_pause", default="")
    once = threading.Event()

    def gate(where="read"):
        mode = paused.get()
        if (mode == "yes" or (mode == "inside" and where == "read")) and not once.is_set():
            once.set()
            entered.set()
            assert release.wait(15), "Side writer barrier was not released"

    # hc-1344: v1.0.0 routes (MCP enable / tool filter) enter config_write_scope for the whole handler, so their
    # first read happens under its locks. "Before any lock" is the scope's entry for them.
    from hermes_cli.web_routers import _common
    original_scope = _common.config_write_scope

    @contextlib.contextmanager
    def gated_scope(profile):
        gate("scope")
        with original_scope(profile):
            yield

    for name, module in list(sys.modules.items()):
        if name.startswith("hermes_cli.web_routers.") and getattr(module, "config_write_scope", None) is original_scope:
            module.config_write_scope = gated_scope

    original_mutate = config.mutate_config

    def mutate(callback, **kwargs):
        # Pause before the real writer takes either lock or reads latest YAML.
        gate()
        return original_mutate(callback, **kwargs)

    config.mutate_config = mutate
    mcp_config.mutate_config = mutate
    # hc-1400: v1.0.4 moved the platform field (messaging routes) and plugin setting writers to ConfigStore
    # key-level writes, which read no document to write back. Their "before any lock" is patch_keys' entry.
    from hermes_cli.config_store import ConfigStore
    original_patch = ConfigStore.patch_keys

    def patch(self, **kwargs):
        gate()
        return original_patch(self, **kwargs)

    ConfigStore.patch_keys = patch
    original_load = config.load_config
    owned_files = {Path(module.__file__).resolve() for module in
                   (mcp_config, plugins_cmd, dashboard_ui, memory_providers, ops)}
    # hc-1317: the platform catalog refresh reads plugins.enabled/disabled through plugins_cmd while
    # a route resolves its platform, under the profile lock and before any write: a read, not a writer.
    from hermes_cli import catalog_platform_listing
    read_only_files = {Path(catalog_platform_listing.__file__).resolve()}

    def load(*args, **kwargs):
        result = original_load(*args, **kwargs)
        caller = inspect.currentframe().f_back
        # A removed RMW fix must reach the same test barrier AFTER capturing
        # its stale document. Correct mutate_config reads never use this gate.
        if Path(caller.f_code.co_filename).resolve() in owned_files and not _called_from(caller, read_only_files):
            gate()
        return result

    config.load_config = load
    mcp_config.load_config = load

    @web_server.app.middleware("http")
    async def fixture_scope(request, call_next):
        token = paused.set(request.headers.get("X-Hc903-Fixture-Pause", ""))
        try:
            return await call_next(request)
        finally:
            paused.reset(token)

    @web_server.app.get("/__fixture/state")
    async def state():
        return {"entered": entered.is_set()}

    @web_server.app.post("/__fixture/release")
    async def release_writer():
        release.set()
        return {"ok": True}

    @web_server.app.post("/__fixture/cli/{operation}")
    async def cli(operation: str):
        import asyncio

        def run():
            if operation == "save":
                return mcp_config._save_mcp_server("fixture-cli", {"url": "https://fixture.invalid/mcp"})
            if operation == "remove":
                return mcp_config._remove_mcp_server("existing")
            if operation == "replace":
                return mcp_config._replace_mcp_servers({"fixture-cli": {"url": "https://fixture.invalid/mcp"}})[0]
            if operation == "configure":
                mcp_config.cmd_mcp_configure(SimpleNamespace(name="existing", exclude=False))
            elif operation == "filter":
                # v1.0.0: the CLI tool pickers (``hermes tools``, ``hermes mcp`` picker) save through here.
                mcp_config.save_mcp_server_tools_filter("existing", include=["keep"])
            elif operation == "disable":
                mcp_config.save_mcp_server_enabled("existing", False)
            elif operation == "plugin-field":
                plugins_cmd._write_config_value("context", "engine", "fixture-plugin")
            elif operation == "plugin-flag":
                plugins_cmd_capabilities._set_plugin_entry_flag("fixture-owned", "allow_tool_override", True)
            elif operation in {"plugin-toolset", "plugin-toolset-noop"}:
                plugins_cmd._toggle_plugin_toolset("fixture-owned", enable=operation.endswith("noop"))
            return True

        return {"ok": await asyncio.to_thread(run)}

    controls = [route for route in web_server.app.routes if getattr(route, "path", "").startswith("/__fixture/")]
    for route in controls:
        web_server.app.router.routes.remove(route)
    web_server.app.router.routes[:0] = controls
    _publish_runtime_ready(ready, port)
    uvicorn.Server(uvicorn.Config(web_server.app, lifespan="off", log_level="critical", access_log=False)).run(sockets=[listener])


def _called_from(frame, files):
    while frame is not None:
        if Path(frame.f_code.co_filename).resolve() in files:
            return True
        frame = frame.f_back
    return False


def disk(home):
    return yaml.safe_load((home / "config.yaml").read_text())


def _mcp_child():
    """Exercise the same CLI writer in another process without a real MCP."""
    _, home, ready, released, *mode = sys.argv[1:]
    os.environ.update(HERMES_HOME=home, HERMES_TEST_ISOLATION=home, HOME=str(Path(home).parent))
    from hermes_cli import config, mcp_config

    def paused(original):
        def run(*args, **kwargs):
            Path(ready).touch()
            deadline = time.monotonic() + 10
            while not Path(released).exists():
                assert time.monotonic() < deadline, "CLI barrier was not released"
                time.sleep(.01)
            return original(*args, **kwargs)
        return run

    if not mode:
        mcp_config.mutate_config = paused(config.mutate_config)
        assert mcp_config._save_mcp_server("fixture-background", {"url": "https://fixture.invalid/mcp"})
        return
    # hc-1344: v1.0.0's enable / tool-filter writers read the raw document under their own locks and replace
    # it. Pause between that read and the replace: the window an older model snapshot would be written back in.
    config.atomic_config_replace = paused(config.atomic_config_replace)
    config.atomic_config_write = paused(config.atomic_config_write)
    if mode == ["webapp"]:
        from hermes_cli import webapp_launcher
        assert webapp_launcher._save_config(Path(home), {"webapp.enabled": True}) is None
    elif mode == ["enabled"]:
        assert mcp_config.save_mcp_server_enabled("existing", False) is False
    else:
        assert mcp_config.save_mcp_server_tools_filter("existing", include=["keep"]) == {"include": ["keep"]}


class Runtime:
    def __init__(self, home, evidence):
        self.home = home
        self.log = (evidence / "server.log").open("w")
        ready = evidence / "ready.json"
        env = {key: os.environ[key] for key in ("PATH", "SYSTEMROOT", "PYTHONUTF8") if key in os.environ}
        env.update(PYTHONPATH=str(ROOT), HOME=str(home.parent), HERMES_HOME=str(home), HERMES_TEST_ISOLATION=str(home))
        self.process = subprocess.Popen([sys.executable, str(Path(__file__)), str(home), str(ready)],
            cwd=ROOT, env=env, stdout=self.log, stderr=self.log)
        self.client = None
        try:
            deadline = time.monotonic() + 10
            while not ready.exists():
                assert self.process.poll() is None, (evidence / "server.log").read_text()
                assert time.monotonic() < deadline
                time.sleep(.01)
            self.client = httpx.Client(base_url=f"http://127.0.0.1:{json.loads(ready.read_text())['port']}",
                headers={"X-Hermes-Session-Token": "hc903-side-fixture-session"}, timeout=10, trust_env=False)
            self.wait("listening")
        except BaseException:
            self.close()
            raise

    def wait(self, key):
        deadline = time.monotonic() + 10
        while True:
            try:
                response = self.client.get("/__fixture/state")
                if response.status_code == 200 and (key == "listening" or response.json()[key]):
                    return
            except httpx.HTTPError:
                pass
            assert self.process.poll() is None
            assert time.monotonic() < deadline, f"Runtime did not reach {key}"
            time.sleep(.01)

    def close(self):
        if self.client:
            with contextlib.suppress(httpx.HTTPError):
                self.client.post("/__fixture/release")
            self.client.close()
        self.process.terminate()
        try:
            self.process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            self.process.kill()
            self.process.wait(timeout=5)
        self.log.close()


def test_runtime_ready_json_is_not_visible_until_complete(tmp_path, monkeypatch):
    ready = tmp_path / "ready.json"
    entered, release = threading.Event(), threading.Event()
    write_text = Path.write_text

    def interrupted_write(destination, contents, **kwargs):
        write_text(destination, "", **kwargs)
        entered.set()
        assert release.wait(5), "Ready publication barrier was not released"
        return write_text(destination, contents, **kwargs)

    monkeypatch.setattr(Path, "write_text", interrupted_write)
    with ThreadPoolExecutor(max_workers=1) as pool:
        publishing = pool.submit(_publish_runtime_ready, ready, 12345)
        try:
            assert entered.wait(5), "Ready publisher did not enter the write"
            assert not ready.exists(), "Ready JSON was visible before its contents were complete"
        finally:
            release.set()
        publishing.result(timeout=5)
    assert json.loads(ready.read_text()) == {"port": 12345}


@pytest.fixture
def runtime(tmp_path):
    home = tmp_path / "runtime"
    home.mkdir()
    (home / "config.yaml").write_text(yaml.safe_dump({
        "model": {"default": "owner-old", "provider": "custom", "api_key": "hc903-fixture-old"},
        "custom_providers": [{"name": "fixture", "base_url": "https://fixture.invalid/v1", "api_key": "hc903-fixture-old"}],
        "hooks": {"pre_tool_call": [{"command": "echo fixture-old"}]},
        "mcp_servers": {"existing": {"url": "https://fixture.invalid/mcp", "enabled": True}},
        "plugins": {"enabled": ["fixture-owned"], "disabled": []},
        "platform_toolsets": {"cli": ["fixture_tools", "fixture_unrelated"]},
        "memory": {"fixture": {"keep": "latest-independent-field"}, "openviking": {"keep": "latest-independent-field"}}}))
    server = Runtime(home, tmp_path)
    try:
        yield server
    finally:
        server.close()


# The complete short-root writer family: HTTP entry points plus the MCP CLI
# writers used by background catalog installation/configure/uninstall.
CASES = [
    ("theme", "PUT", "/api/dashboard/theme", {"name": "fixture"}),
    ("font", "PUT", "/api/dashboard/font", {"font": "system-serif"}),
    ("visibility", "POST", "/api/dashboard/plugins/fixture/visibility", {"hidden": True}),
    ("plugin-providers", "PUT", "/api/dashboard/plugin-providers", {"context_engine": "fixture"}),
    # hc-911: dashboard plugin enable/disable no longer writes config.yaml in this process: PM
    # publishes the selection with a whole-file digest check and refuses a stale one (upstream
    # coverage: tests/hermes_cli/test_plugin_worker_lifecycle.py). The plugin-field / -flag /
    # -toolset writers below still go through mutate_config.
    ("memory-select", "PUT", "/api/memory/provider", {"provider": "built-in"}),
    ("hook-add", "POST", "/api/ops/hooks", {"event": "pre_tool_call", "command": "echo fixture-new", "approve": False}),
    ("hook-delete", "DELETE", "/api/ops/hooks", {"event": "pre_tool_call", "command": "echo fixture-old"}),
    ("mcp-add", "POST", "/api/mcp/servers", {"name": "fixture-new", "url": "https://fixture.invalid/mcp"}),
    ("mcp-bearer", "POST", "/api/mcp/servers", {"name": "fixture-bearer", "url": "https://fixture.invalid/mcp", "auth": "header", "bearer_token": "hc903-fixture-bearer"}),
    ("mcp-replace", "PUT", "/api/mcp/servers", {"servers": {"fixture-new": {"url": "https://fixture.invalid/mcp"}}}),
    ("mcp-remove", "DELETE", "/api/mcp/servers/existing", None),
    ("mcp-enabled", "PUT", "/api/mcp/servers/existing/enabled", {"enabled": False}),
    # hc-1344: v1.0.0 retired the MCP catalog install (410, test_retired_catalog_install_writes_nothing) and
    # added the per-server tool filter.
    ("mcp-tools", "PUT", "/api/mcp/servers/existing/tools", {"include": ["keep"]}),
    *[(f"cli-{op}", "POST", f"/__fixture/cli/{op}", None) for op in ("save", "remove", "replace", "configure", "filter", "disable")],
    *[(f"cli-{op}", "POST", f"/__fixture/cli/{op}", None) for op in ("plugin-field", "plugin-flag", "plugin-toolset")],
    ("memory-declared", "PUT", "/api/memory/providers/fixture/config?surface=declared", {"values": {"endpoint": "https://fixture.invalid"}}),
    ("memory-native", "PUT", "/api/memory/providers/fixture/config", {"values": {"endpoint": "https://fixture.invalid"}}),
    ("memory-setup", "POST", "/api/memory/providers/fixture/setup", {"values": {"endpoint": "https://fixture.invalid"}}),
    ("whatsapp", "POST", "/api/messaging/whatsapp/onboarding/fixture/apply", {}),
    ("telegram", "POST", "/api/messaging/telegram/onboarding/fixture/apply", {"allowed_user_ids": ["123456"]}),
    ("messaging-update", "PUT", "/api/messaging/platforms/telegram", {"enabled": True}),
]


@pytest.mark.parametrize("case,method,path,body", CASES, ids=[case[0] for case in CASES])
def test_prepared_side_write_preserves_later_model_and_key(runtime, case, method, path, body):
    target = runtime.client.get("/api/model/mutation").json()["target_id"]
    with ThreadPoolExecutor(max_workers=1) as pool:
        future = pool.submit(runtime.client.request, method, path, json=body, headers={"X-Hc903-Fixture-Pause": "yes"})
        try:
            runtime.wait("entered")
            latest = disk(runtime.home)
            latest["model"] = {"default": "owner-b", "provider": "custom:fixture", "base_url": "https://fixture.invalid/v1", "api_key": "hc903-fixture-b"}
            latest["custom_providers"][0]["api_key"] = "hc903-fixture-b"
            latest["fixture_unrelated"] = {"saved_by": "owner-b"}
            for name in ("fixture", "openviking"):
                latest["memory"][name]["keep"] = "owner-b-independent-field"
            latest["mcp_servers"]["existing"]["fixture_b"] = "owner-b-independent-field"
            response = runtime.client.put("/api/config/raw", json={"yaml_text": yaml.safe_dump(latest)}, headers={
                "X-Apex-Model-Authority": AUTHORITY, "X-Apex-Model-Revision": "1", "X-Apex-Model-Target": target})
            assert response.status_code == 200, response.text
            assert disk(runtime.home)["model"] == latest["model"]
        finally:
            runtime.client.post("/__fixture/release")
        response = future.result()
    assert response.status_code == 200, response.text
    saved = disk(runtime.home)
    assert saved["model"] == latest["model"]
    assert saved["custom_providers"] == latest["custom_providers"]
    assert saved["fixture_unrelated"] == latest["fixture_unrelated"]
    if case == "theme":
        assert saved["dashboard"]["theme"] == "fixture"
    elif case == "font":
        assert saved["dashboard"]["font"] == "system-serif"
    elif case == "visibility":
        assert saved["dashboard"]["hidden_plugins"] == ["fixture"]
    elif case == "plugin-providers":
        assert saved["context"]["engine"] == "fixture"
    elif case == "cli-plugin-field":
        assert saved["context"]["engine"] == "fixture-plugin"
    elif case == "cli-plugin-flag":
        assert saved["plugins"]["entries"]["fixture-owned"]["allow_tool_override"] is True
    elif case == "cli-plugin-toolset":
        assert saved["platform_toolsets"]["cli"] == ["fixture_unrelated"]
    elif case == "memory-select":
        assert saved.get("memory", {}).get("provider", "") == ""
    elif case == "hook-add":
        assert saved["hooks"]["pre_tool_call"] == [{"command": "echo fixture-old"}, {"command": "echo fixture-new"}]
    elif case == "hook-delete":
        assert "pre_tool_call" not in saved.get("hooks", {})
    elif case in {"mcp-add", "mcp-replace", "cli-save", "cli-replace"}:
        name = "fixture-cli" if case.startswith("cli-") else "fixture-new"
        assert saved["mcp_servers"][name] == {"url": "https://fixture.invalid/mcp"}
        if case.endswith("replace"):
            assert "existing" not in saved["mcp_servers"]
    elif case == "mcp-bearer":
        assert saved["mcp_servers"]["fixture-bearer"]["headers"] == {"Authorization": "Bearer ${MCP_FIXTURE_BEARER_API_KEY}"}
        assert "hc903-fixture-bearer" not in (runtime.home / "config.yaml").read_text()
        line = next(line for line in (runtime.home / ".env").read_text().splitlines() if line.startswith("MCP_FIXTURE_BEARER_API_KEY="))
        assert line.split("=", 1)[1].strip("\"'") == "hc903-fixture-bearer"
    elif case in {"mcp-remove", "cli-remove"}:
        assert "existing" not in saved.get("mcp_servers", {})
    elif case in {"mcp-enabled", "cli-disable"}:
        assert saved["mcp_servers"]["existing"]["enabled"] is False
    elif case == "memory-declared":
        assert saved["memory"]["provider"] == "fixture"
        assert json.loads((runtime.home / "fixture/config.json").read_text()) == {"endpoint": "https://fixture.invalid"}
    elif case in {"memory-native", "memory-setup"}:
        assert saved["memory"]["fixture"] == {"keep": "owner-b-independent-field", "endpoint": "https://fixture.invalid"}
    elif case in {"cli-configure", "cli-filter", "mcp-tools"}:
        assert saved["mcp_servers"]["existing"]["tools"]["include"] == ["keep"]
        assert saved["mcp_servers"]["existing"]["fixture_b"] == "owner-b-independent-field"
    elif case in {"whatsapp", "telegram", "messaging-update"}:
        platform = "whatsapp" if case == "whatsapp" else "telegram"
        assert saved["platforms"][platform]["enabled"] is True


def test_background_cli_process_preserves_current_model_journal(runtime, tmp_path):
    target = runtime.client.get("/api/model/mutation").json()["target_id"]
    ready, release = tmp_path / "cli-ready", tmp_path / "cli-release"
    env = {key: os.environ[key] for key in ("PATH", "SYSTEMROOT", "PYTHONUTF8") if key in os.environ}
    env.update(PYTHONPATH=str(ROOT), HOME=str(runtime.home.parent), HERMES_HOME=str(runtime.home))
    with (tmp_path / "cli.log").open("w") as log:
        child = subprocess.Popen([sys.executable, str(Path(__file__)), "--mcp-child", str(runtime.home), str(ready), str(release)],
            cwd=ROOT, env=env, stdout=log, stderr=log)
        try:
            deadline = time.monotonic() + 10
            while not ready.exists():
                assert child.poll() is None
                assert time.monotonic() < deadline
                time.sleep(.01)
            latest = disk(runtime.home)
            latest["model"]["default"] = "owner-b-child"
            latest["model"]["api_key"] = "hc903-fixture-child-b"
            response = runtime.client.put("/api/config/raw", json={"yaml_text": yaml.safe_dump(latest)}, headers={
                "X-Apex-Model-Authority": AUTHORITY, "X-Apex-Model-Revision": "1", "X-Apex-Model-Target": target})
            assert response.status_code == 200, response.text
            release.touch()
            assert child.wait(timeout=10) == 0, (tmp_path / "cli.log").read_text()
        finally:
            release.touch()
            if child.poll() is None:
                child.terminate()
                child.wait(timeout=5)
    saved = disk(runtime.home)
    assert saved["model"] == latest["model"]
    assert saved["mcp_servers"]["fixture-background"] == {"url": "https://fixture.invalid/mcp"}
    assert (runtime.home / JOURNAL).exists()


@pytest.mark.parametrize("mode", ["enabled", "tools", "webapp"])
def test_background_v1_writer_cannot_restore_an_older_model(runtime, tmp_path, mode):
    """hc-1344: the CLI writer has read the document (and the model in it) under its locks when a Desktop model
    commit arrives. Holding the journal, it makes that commit wait, so its older model is never written last."""
    target = runtime.client.get("/api/model/mutation").json()["target_id"]
    headers = {"X-Apex-Model-Authority": AUTHORITY, "X-Apex-Model-Target": target}
    first = disk(runtime.home)
    first["model"]["default"] = "owner-a"
    response = runtime.client.put("/api/config/raw", json={"yaml_text": yaml.safe_dump(first)},
                                  headers={**headers, "X-Apex-Model-Revision": "1"})
    assert response.status_code == 200, response.text
    assert (runtime.home / JOURNAL).exists()
    ready, release = tmp_path / "cli-ready", tmp_path / "cli-release"
    env = {key: os.environ[key] for key in ("PATH", "SYSTEMROOT", "PYTHONUTF8") if key in os.environ}
    env.update(PYTHONPATH=str(ROOT), HOME=str(runtime.home.parent), HERMES_HOME=str(runtime.home))
    with (tmp_path / "cli.log").open("w") as log, ThreadPoolExecutor(max_workers=1) as pool:
        child = subprocess.Popen([sys.executable, str(Path(__file__)), "--mcp-child", str(runtime.home), str(ready),
                                  str(release), mode], cwd=ROOT, env=env, stdout=log, stderr=log)
        try:
            deadline = time.monotonic() + 10
            while not ready.exists():
                assert child.poll() is None, (tmp_path / "cli.log").read_text()
                assert time.monotonic() < deadline
                time.sleep(.01)
            latest = disk(runtime.home)
            latest["model"] = {**latest["model"], "default": "owner-b", "api_key": "hc903-fixture-v1-b"}
            commit = pool.submit(runtime.client.put, "/api/config/raw", json={"yaml_text": yaml.safe_dump(latest)},
                                 headers={**headers, "X-Apex-Model-Revision": "2"})
            # Unfenced, the commit lands now, while the CLI still holds its older read; fenced, it waits.
            wait([commit], timeout=2)
            release.touch()
            assert child.wait(timeout=10) == 0, (tmp_path / "cli.log").read_text()
            response = commit.result(timeout=10)
        finally:
            release.touch()
            if child.poll() is None:
                child.terminate()
                child.wait(timeout=5)
    assert response.status_code == 200, response.text
    assert disk(runtime.home)["model"] == latest["model"]


def test_untagged_route_write_and_desktop_commit_take_the_locks_in_one_order(runtime):
    """hc-1344: an untagged MCP toggle (route write scope, then v1.0.0's writer entering the journal) and a Desktop
    model commit (journal, then the config lock) on a profile that has a journal. Paused under its write scope,
    the toggle already holds the journal, so the commit waits for it instead of holding the journal while the
    toggle waits on it: both finish, and the commit's model is what stays."""
    target = runtime.client.get("/api/model/mutation").json()["target_id"]
    headers = {"X-Apex-Model-Authority": AUTHORITY, "X-Apex-Model-Target": target}
    first = disk(runtime.home)
    first["model"]["default"] = "owner-a"
    response = runtime.client.put("/api/config/raw", json={"yaml_text": yaml.safe_dump(first)},
                                  headers={**headers, "X-Apex-Model-Revision": "1"})
    assert response.status_code == 200, response.text
    with ThreadPoolExecutor(max_workers=2) as pool:
        toggle = pool.submit(runtime.client.put, "/api/mcp/servers/existing/enabled", json={"enabled": False},
                             headers={"X-Hc903-Fixture-Pause": "inside"})
        try:
            runtime.wait("entered")
            # The Desktop model switch's own route: the journal, then CONFIG_MUTATION_LOCK, then a merge over disk.
            commit = pool.submit(runtime.client.put, "/api/config", json={"config": {"model": {"default": "owner-b"}}},
                                 headers={**headers, "X-Apex-Model-Revision": "2"})
            wait([commit], timeout=2)  # let the commit reach the lock it waits on
        finally:
            runtime.client.post("/__fixture/release")
        toggled, committed = toggle.result(), commit.result()
    assert toggled.status_code == 200, toggled.text
    assert committed.status_code == 200, committed.text
    saved = disk(runtime.home)
    assert saved["model"]["default"] == "owner-b"
    assert saved["mcp_servers"]["existing"]["enabled"] is False


def test_retired_catalog_install_writes_nothing(runtime):
    """hc-1344: v1.0.0 removed the MCP catalog; its install route answers 410 and leaves the profile alone."""
    before = (runtime.home / "config.yaml").read_bytes()
    response = runtime.client.post("/api/mcp/catalog/install", json={"name": "fixture-catalog"})
    assert response.status_code == 410, response.text
    assert (runtime.home / "config.yaml").read_bytes() == before
    assert not (runtime.home / JOURNAL).exists()


def test_duplicate_mcp_bearer_has_no_credential_or_config_side_effect(runtime):
    response = runtime.client.post("/api/mcp/servers", json={"name": "existing", "url": "https://fixture.invalid/mcp", "auth": "header", "bearer_token": "hc903-fixture-duplicate"})
    assert response.status_code == 409
    assert not (runtime.home / ".env").exists()
    assert not (runtime.home / JOURNAL).exists(), "An ordinary side writer must not create a Desktop owner journal"
    assert disk(runtime.home)["mcp_servers"]["existing"]["enabled"] is True


def test_ordinary_side_write_does_not_create_owner_journal(runtime):
    response = runtime.client.put("/api/dashboard/font", json={"font": "system-mono"})
    assert response.status_code == 200
    assert disk(runtime.home)["dashboard"]["font"] == "system-mono"
    assert not (runtime.home / JOURNAL).exists()


def test_unchanged_plugin_toolsets_does_not_rewrite_yaml(runtime):
    before = (runtime.home / "config.yaml").read_bytes()
    response = runtime.client.post("/__fixture/cli/plugin-toolset-noop")
    assert response.status_code == 200
    assert (runtime.home / "config.yaml").read_bytes() == before


@pytest.mark.parametrize("path,body", [
    ("/api/mcp/servers/missing", None),
    ("/api/ops/hooks", {"event": "post_tool_call", "command": "echo fixture-missing"}),
])
def test_missing_delete_does_not_rewrite_yaml(runtime, path, body):
    before = (runtime.home / "config.yaml").read_bytes()
    response = runtime.client.request("DELETE", path, json=body)
    assert response.status_code == 404
    assert (runtime.home / "config.yaml").read_bytes() == before


@pytest.mark.parametrize("path,body,section", [
    ("/api/mcp/servers", {"name": "fixture-profile", "url": "https://fixture.invalid/mcp", "profile": "worker"}, "mcp_servers"),
    ("/api/messaging/platforms/telegram", {"enabled": True, "profile": "worker"}, "platforms"),
    ("/api/memory/providers/fixture/config?profile=worker&surface=declared", {"values": {"endpoint": "https://fixture.invalid"}}, "memory"),
])
def test_scoped_side_write_preserves_default_home(runtime, path, body, section):
    worker = runtime.home / "profiles/worker"
    worker.mkdir(parents=True)
    (worker / "config.yaml").write_text(yaml.safe_dump({"model": {"default": "worker-model", "provider": "custom", "api_key": "hc903-fixture-worker"}}))
    before = (runtime.home / "config.yaml").read_bytes()
    method = "POST" if section == "mcp_servers" else "PUT"
    response = runtime.client.request(method, path, json=body)
    assert response.status_code == 200, response.text
    assert (runtime.home / "config.yaml").read_bytes() == before
    saved = disk(worker)
    assert saved["model"]["api_key"] == "hc903-fixture-worker"
    assert section in saved
    assert not (worker / JOURNAL).exists()


if __name__ == "__main__":
    if sys.argv[1] == "--mcp-child":
        _mcp_child()
    else:
        _serve()
