"""hc-1347: the APEX weekly credit wall's reset time reaches the error card (apex_overlay/credit_reset_time.py).

Each turn is a real ``AIAgent`` turn against a local stand-in for the APEX relay that answers every chat call
with the relay's own 402 body (apex-nodes ``api-relay/main.py`` ``_quota_error_response``, hc-1347 shape). The
descriptor is built the way the Desktop path builds it (``tui_gateway/prompt_turn.py``: the module attribute
``agent.error_surface.build_error_surface_from_result``, looked up at call time).
"""

from __future__ import annotations

import json
import os
import threading
import time
from datetime import UTC, datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

from agent import error_surface, turn_api_error, turn_recovery
from apex_overlay import credit_reset_time
from tests.e2e.core.history._helpers import NO_BACKGROUND_REVIEW, OFFLINE_CONFIG
from tests.fakes.fake_llm_provider import write_hermes_home

WORDS = ("本周 ¥100 的额度已经用完，下周一 0 点（北京时间）自动恢复。"
         "也可以接入你自己的模型 Key 继续对话；生成视频、配音、查数据这些平台能力仍要用到额度。")


def _relay_402(code: str = "weekly_credit_exhausted", resets_at: str | None = None) -> dict:
    error = {"message": WORDS, "type": "insufficient_quota", "code": code, "param": None}
    if resets_at is not None:
        error["resets_at"] = resets_at
    return {"error": error}


def _iso_in(seconds: float) -> tuple[str, float]:
    moment = int(time.time() + seconds)
    return datetime.fromtimestamp(moment, tz=UTC).isoformat(), float(moment)


class _Relay(ThreadingHTTPServer):
    def __init__(self, body: dict):
        self.body, self.calls = body, 0
        super().__init__(("127.0.0.1", 0), _RelayHandler)


class _RelayHandler(BaseHTTPRequestHandler):
    server: _Relay

    def log_message(self, *_args):
        pass

    def _send(self, status: int, body: dict) -> None:
        data = json.dumps(body, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        self.rfile.read(int(self.headers.get("content-length") or 0))
        if not self.path.rstrip("/").endswith("/chat/completions"):
            return self._send(404, {"error": {"message": "not found"}})  # the engine's /api/show probe
        self.server.calls += 1
        self._send(402, self.server.body)

    def do_GET(self):
        self._send(404, {"error": {"message": "not found"}})


def _turn(body: dict) -> tuple[dict, dict | None]:
    from run_agent import AIAgent

    os.environ["NO_PROXY"] = os.environ["no_proxy"] = "127.0.0.1,localhost"
    relay = _Relay(body)
    threading.Thread(target=relay.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{relay.server_address[1]}/v1"
    try:
        write_hermes_home(Path(os.environ["HERMES_HOME"]), base, extra_config=OFFLINE_CONFIG + NO_BACKGROUND_REVIEW)
        agent = AIAgent(provider="custom", base_url=base, api_key="sk-apex-fake", model="apex-flash",
                        session_id="hc1347", quiet_mode=True, platform="cli", skip_memory=True)
        try:
            result = agent.run_conversation("你好", conversation_history=[], task_id="t")
        finally:
            agent.close()
    finally:
        relay.shutdown()
    assert relay.calls == 1, "the relay stand-in must answer exactly one chat call"
    assert result.get("failed") and result.get("failure_reason") == "billing", result
    surface = error_surface.build_error_surface_from_result(result, provider="custom", model="apex-flash")
    return result, surface


@pytest.fixture
def seam(monkeypatch):
    """The seam installed through its own ``apply()``; every patched name restored after the test."""
    for module, name in ((turn_api_error, "nonretryable_client_error_result"),
                         (turn_recovery, "nonretryable_client_error_result"),
                         (error_surface, "build_error_surface_from_result")):
        monkeypatch.setattr(module, name, getattr(module, name))
    assert credit_reset_time.apply() is True
    assert getattr(turn_api_error.nonretryable_client_error_result, credit_reset_time._MARK, False)
    assert getattr(turn_recovery.nonretryable_client_error_result, credit_reset_time._MARK, False)
    assert getattr(error_surface.build_error_surface_from_result, credit_reset_time._MARK, False)


def test_without_the_seam_the_engine_drops_the_reset():
    """The gap the seam closes, on the real engine: the 402 is billing, and billing returns early."""
    resets_at, _ = _iso_in(3 * 86400)
    result, surface = _turn(_relay_402(resets_at=resets_at))
    assert result.get("failure_resets_at") is None
    assert surface is not None and "resets_at" not in surface


def test_the_weekly_wall_carries_its_reset_to_the_card(seam):
    resets_at, epoch = _iso_in(3 * 86400)
    result, surface = _turn(_relay_402(resets_at=resets_at))
    assert result["failure_resets_at"] == epoch
    assert surface["layer"] == "billing" and surface["retryable"] is False
    assert surface["resets_at"] == epoch
    # Display only: the chat text is the engine's own, with no English reset line in the engine's clock.
    assert "Limit resets at" not in result["final_response"]
    assert WORDS in result["error"]


@pytest.mark.parametrize("body", [
    _relay_402(),  # an old relay: no reset in the body
    _relay_402(code="monthly_token_quota_exhausted"),  # the monthly quota
    _relay_402(code="insufficient_quota", resets_at=_iso_in(3 * 86400)[0]),  # somebody else's billing wall
    _relay_402(resets_at=_iso_in(-60)[0]),  # a reset already past
], ids=["no-reset", "monthly-quota", "other-billing", "past-reset"])
def test_nothing_else_gets_a_reset(seam, body):
    result, surface = _turn(body)
    assert result.get("failure_resets_at") is None
    assert "resets_at" not in surface


def test_a_billing_descriptor_takes_the_results_reset(seam):
    """Also a result that crossed a process boundary (managed worker, gateway authority): both carry
    ``failure_resets_at``, and the descriptor is built from the result alone."""
    billing = {"failed": True, "error": "HTTP 402", "failure_reason": "billing", "failure_resets_at": 1_900_000_000.0}
    assert error_surface.build_error_surface_from_result(billing)["resets_at"] == 1_900_000_000.0
    assert "resets_at" not in error_surface.build_error_surface_from_result({**billing, "failure_resets_at": None})


def test_apply_twice_wraps_once(seam):
    wrapped = turn_api_error.nonretryable_client_error_result
    surface = error_surface.build_error_surface_from_result
    assert credit_reset_time.apply() is True
    assert turn_api_error.nonretryable_client_error_result is wrapped
    assert error_surface.build_error_surface_from_result is surface
