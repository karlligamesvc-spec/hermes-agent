"""hc-1326: MiniMax's China API answers on two hosts, and the engine treats them alike.

MiniMax documents ``api.minimax.cn`` today (its M Plan subscription keys included, platform.minimax.cn
m-plan/other-tools and api-reference/text-anthropic-api, read 2026-12-04); ``api.minimaxi.com`` still
answers and stays the ``minimax-cn`` provider's default. Every decision the engine makes from a MiniMax
address has to treat both hosts the same way. Otherwise a Desktop preset on the documented address loses
MiniMax's handling: x-api-key auth in place of Bearer, the fine-grained-tool-streaming beta MiniMax
rejects on every tool turn, and its own thinking blocks stripped from replay although its docs ask for
them back on every turn.

Each test drives one decision through the function the engine calls, once per China host.
"""

from __future__ import annotations

import copy
from types import SimpleNamespace
from unittest.mock import patch

import pytest

CN_HOSTS = ("api.minimaxi.com", "api.minimax.cn")
TOOL_STREAMING_BETA = "fine-grained-tool-streaming-2025-05-14"
CONTEXT_1M_BETA = "context-1m-2025-08-07"


@pytest.mark.parametrize("host", CN_HOSTS)
def test_chat_authenticates_with_bearer_and_drops_the_betas_minimax_rejects(host):
    from agent.anthropic_adapter import build_anthropic_client

    with patch("agent.anthropic_adapter._anthropic_sdk") as sdk:
        build_anthropic_client("sk-cp-test-0001", base_url=f"https://{host}/anthropic")

    kwargs = sdk.Anthropic.call_args[1]
    assert kwargs.get("auth_token") == "sk-cp-test-0001"
    assert not kwargs.get("api_key")
    betas = kwargs.get("default_headers", {}).get("anthropic-beta", "")
    assert TOOL_STREAMING_BETA not in betas
    assert CONTEXT_1M_BETA not in betas


def _signed(sig):
    return {"type": "thinking", "thinking": f"thought {sig}", "signature": sig}


def _history():
    """An earlier answer with its thinking, then one tool step of the current turn."""
    call = {"id": "t1", "type": "function", "function": {"name": "read_file", "arguments": "{}"}}
    return [
        {"role": "user", "content": "Q1"},
        {"role": "assistant", "content": "A1", "reasoning_details": [_signed("sig_prior")]},
        {"role": "user", "content": "Q2"},
        {"role": "assistant", "content": "", "tool_calls": [call], "reasoning_details": [_signed("sig_loop1")],
         "anthropic_content_blocks": [_signed("sig_loop1"), {"type": "tool_use", "id": "t1", "name": "read_file", "input": {}}]},
        {"role": "tool", "tool_call_id": "t1", "content": "ok"},
    ]


@pytest.mark.parametrize("host", CN_HOSTS)
def test_minimax_thinking_goes_back_on_every_turn(host):
    from agent.anthropic_thinking_policy import anthropic_thinking_route
    from agent.anthropic_thinking_replay import tracks_rejected_thinking
    from agent.transports.anthropic import AnthropicTransport

    base_url = f"https://{host}/anthropic"
    history = _history()
    before = copy.deepcopy(history)

    _system, wire = AnthropicTransport().convert_messages(history, base_url=base_url, model="MiniMax-M4")

    signatures = [b.get("signature") for m in wire if m["role"] == "assistant" for b in m["content"]
                  if b.get("type") == "thinking"]
    assert signatures == ["sig_prior", "sig_loop1"]
    assert anthropic_thinking_route(base_url, "MiniMax-M4") == "minimax"
    agent = SimpleNamespace(api_mode="anthropic_messages", base_url=base_url, model="MiniMax-M4")
    assert tracks_rejected_thinking(agent) is True
    assert history == before


@pytest.mark.parametrize("model, expected", [("MiniMax-M3", (False, False)), ("MiniMax-M2.7", (True, True))])
def test_prompt_cache_markers_follow_the_minimax_rule_on_both_hosts(model, expected):
    """A non-MiniMax provider name pointed at MiniMax's Anthropic API: the host alone decides."""
    from tests.agent.test_anthropic_prompt_cache_policy import _make_agent

    policies = {
        host: _make_agent(provider="custom", base_url=f"https://{host}/anthropic", api_mode="anthropic_messages",
                          model=model)._anthropic_prompt_cache_policy()
        for host in CN_HOSTS
    }
    assert policies == dict.fromkeys(CN_HOSTS, expected)


@pytest.mark.parametrize("host", CN_HOSTS)
def test_openai_wire_replays_both_reasoning_carriers(host):
    from agent.message_sanitization import RC, RD, reasoning_replay_route

    route = reasoning_replay_route("chat_completions", "custom", "MiniMax-M4", f"https://{host}/v1")

    assert route.carriers == frozenset({RC, RD})


@pytest.mark.parametrize("host", CN_HOSTS)
def test_side_tasks_move_to_the_openai_surface_of_the_same_host(host):
    from agent.auxiliary_openai_url import _to_openai_base_url

    assert _to_openai_base_url(f"https://{host}/anthropic") == f"https://{host}/v1"


@pytest.mark.parametrize("host", CN_HOSTS)
def test_context_and_catalog_lookups_know_the_host(host):
    from agent.model_metadata import _infer_provider_from_url

    assert _infer_provider_from_url(f"https://{host}/anthropic") == "minimax"


@pytest.mark.parametrize("host", CN_HOSTS)
def test_model_names_keep_their_dots_on_both_hosts(host):
    """A non-MiniMax provider name: the host alone decides (``"minimax" in host`` already covers both)."""
    from agent.vision_message_prep import VisionMessagePrepMixin

    agent = SimpleNamespace(provider="custom", base_url=f"https://{host}/anthropic")

    assert VisionMessagePrepMixin._anthropic_preserve_dots(agent) is True


@pytest.mark.parametrize("host", CN_HOSTS)
def test_trajectory_compressor_names_the_china_provider(host):
    from trajectory_compressor import TrajectoryCompressor

    compressor = SimpleNamespace(config=SimpleNamespace(base_url=f"https://{host}/v1"))

    assert TrajectoryCompressor._detect_provider(compressor) == "minimax-cn"


@pytest.mark.parametrize("host", CN_HOSTS)
def test_overflow_reported_as_an_amount_keeps_the_window(host):
    from agent.turn_overflow import _adopt_provider_context_limit

    printed = []
    agent = SimpleNamespace(provider="custom", base_url=f"https://{host}/anthropic",
                            context_compressor=object(), _buffer_vprint=printed.append)

    limit = _adopt_provider_context_limit(SimpleNamespace(agent=agent), "context window exceeds limit (2013)", 1_000_000)

    assert limit is None
    assert printed == ["Provider reported overflow amount only; keeping context_length at 1,000,000 tokens."]


@pytest.mark.parametrize("host", CN_HOSTS)
def test_tts_refuses_a_china_host_for_the_global_key(monkeypatch, host):
    from speech.synthesis import providers as tts_providers

    monkeypatch.setattr(tts_providers, "_origin",
                        lambda: SimpleNamespace(_resolve_provider_key=lambda env_var, _provider: f"key-{env_var}"))
    endpoint = f"https://{host}/v1/t2a_v2"

    with pytest.raises(ValueError, match="points to the 'cn' MiniMax endpoint"):
        tts_providers._resolve_minimax_tts_runtime({"minimax": {"region": "global", "base_url": endpoint}})
    runtime = tts_providers._resolve_minimax_tts_runtime({"minimax": {"region": "cn", "base_url": endpoint}})
    assert (runtime.region, runtime.endpoint, runtime.credential_source) == ("cn", endpoint, "MINIMAX_CN_API_KEY")
