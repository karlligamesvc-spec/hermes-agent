"""ApexNodes hc-1400: the fork's Anthropic client keeps upstream v1.0.4's same-origin redirect rule.

``build_anthropic_client`` hands the SDK the fork's env-only-proxy transport
(``agent.process_bootstrap.build_keepalive_http_client``) instead of letting the SDK build its own
client. Upstream's ``_new_sdk_client`` leaves any caller-supplied transport to its own redirect
policy, so the fork turns redirects on and applies the rule itself. Two upstream tests patch the
SDK's own client wrapper or read its per-client pool and are skipped by policy
(``FORK_POLICY_SKIPS`` in tests/_fixtures/apex_desktop_baseline.py); this file checks the same rule
through the fork's transport. The client here is a stand-in for that transport with a mock network
under it, so nothing leaves the process.
"""
import json

import pytest

pytest.importorskip("anthropic")

import httpx

from agent import anthropic_adapter, process_bootstrap
from agent.errors import RedirectRefusedError

_OK = json.dumps({
    "id": "msg_1", "type": "message", "role": "assistant", "model": "m",
    "content": [{"type": "text", "text": "ok"}], "stop_reason": "end_turn", "stop_sequence": None,
    "usage": {"input_tokens": 1, "output_tokens": 1},
}).encode()


def _ask(client):
    return client.messages.create(model="m", max_tokens=8,
                                  messages=[{"role": "user", "content": "sentinel-conversation"}])


@pytest.fixture
def network(monkeypatch):
    """Every request the fork's transport sends, as ``(host, port, x-api-key)``; ``redirects`` lists the
    ``Location`` values answered with 307, in order, before a 200."""
    state = {"sent": [], "redirects": [], "transports": []}

    def handler(request):
        state["sent"].append((request.url.host, request.url.port, request.headers.get("x-api-key")))
        if state["redirects"]:
            return httpx.Response(307, headers={"location": state["redirects"].pop(0)})
        return httpx.Response(200, content=_OK, headers={"content-type": "application/json"})

    def stand_in(base_url="", **_kwargs):
        client = httpx.Client(transport=httpx.MockTransport(handler))
        state["transports"].append(client)
        return client

    monkeypatch.setattr(process_bootstrap, "build_keepalive_http_client", stand_in)
    return state


def test_the_sdk_rides_the_fork_transport_and_follows_a_same_origin_redirect(network):
    network["redirects"] = ["http://sentinel.invalid/v1/messages"]
    with anthropic_adapter.build_anthropic_client("sentinel-api-key", "http://sentinel.invalid") as client:
        assert client._client is network["transports"][0]
        assert _ask(client).content[0].text == "ok"
    assert network["sent"] == [("sentinel.invalid", None, "sentinel-api-key")] * 2


@pytest.mark.parametrize("location", [
    "http://elsewhere.invalid/v1/messages",   # another host
    "http://sentinel.invalid:0/v1/messages",  # httpx treats an explicit port 0 as another origin
    "https://sentinel.invalid/v1/messages",   # another scheme
])
def test_a_redirect_to_another_origin_is_refused_before_it_is_sent(network, location):
    network["redirects"] = [location]
    with anthropic_adapter.build_anthropic_client("sentinel-api-key", "http://sentinel.invalid") as client:
        with pytest.raises(RedirectRefusedError, match="different origin"):
            _ask(client)
    assert network["sent"] == [("sentinel.invalid", None, "sentinel-api-key")]
