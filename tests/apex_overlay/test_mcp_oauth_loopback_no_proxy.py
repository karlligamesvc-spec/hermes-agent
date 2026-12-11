"""ApexNodes: MCP OAuth to a loopback server never goes through the system proxy.

APEX Desktop's ChatCut MCP proxy listens on 127.0.0.1, and a user in China usually has a system HTTP
proxy set. The proxy cannot reach this machine's loopback, so OAuth discovery and the device login sent
through it fail. v1.0.0 moved both clients (``tools.mcp.oauth_device`` / ``oauth_manager`` before) to
``tools.mcp.auth.flows.login_device`` and ``HermesMCPOAuthProvider._prefetch_oauth_metadata``; hc-1344
carried the bypass over. These run the real flows against upstream's loopback fakes with a proxy that
accepts nothing.
"""

from __future__ import annotations

import asyncio
import socket

import pytest

from tests.tools.mcp.fixtures import OAuthServerConfig, RunningFakeHttpMcpServer, RunningFakeOAuthServer, reset_mcp_state

pytest.importorskip("mcp.client.auth.oauth2")


@pytest.fixture
def dead_proxy(monkeypatch):
    """Every proxy variable points at a port nothing listens on; nothing exempts loopback."""
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    for name in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"):
        monkeypatch.setenv(name, f"http://127.0.0.1:{port}")
    for name in ("NO_PROXY", "no_proxy"):
        monkeypatch.delenv(name, raising=False)


@pytest.fixture(autouse=True)
def _clean_mcp():
    with reset_mcp_state():
        yield


def test_device_login_to_a_loopback_server_skips_the_proxy(hermes_home, dead_proxy):
    from tools.mcp.auth import HermesTokenStorage, login_device

    with RunningFakeHttpMcpServer() as mcp_srv, RunningFakeOAuthServer(OAuthServerConfig(device_pending_polls=1)) as oauth_srv:
        oauth_srv.config.resource_url = mcp_srv.url
        mcp_srv.faults.require_bearer = oauth_srv.config.access_token
        mcp_srv.faults.resource_metadata_url = oauth_srv.protected_resource_metadata_url

        asyncio.run(login_device("loopback_srv", mcp_srv.url, {}))

    stored = asyncio.run(HermesTokenStorage("loopback_srv", hermes_home=hermes_home.path).get_tokens())
    assert stored is not None and stored.access_token == oauth_srv.config.access_token


def test_metadata_prefetch_for_a_loopback_server_skips_the_proxy(hermes_home, dead_proxy):
    from tools.mcp.auth.coordinator import HermesMCPOAuthProvider, prepare_oauth_config
    from tools.mcp.auth.flows import _build_client_metadata

    # The prefetch probes the server URL's own origin for both well-known documents; the fake serves both.
    with RunningFakeOAuthServer(OAuthServerConfig()) as oauth_srv:
        server_url = f"{oauth_srv.issuer}/mcp"
        oauth_srv.config.resource_url = server_url
        cfg, storage = prepare_oauth_config("loopback_srv", server_url, {})
        cfg["_resolved_port"] = cfg.get("redirect_port", 8420)
        provider = HermesMCPOAuthProvider(server_url=server_url, server_name="loopback_srv", storage=storage,
                                          client_metadata=_build_client_metadata(cfg))

        asyncio.run(provider._prefetch_oauth_metadata())

        assert provider.context.protected_resource_metadata is not None
        assert provider.context.oauth_metadata is not None
