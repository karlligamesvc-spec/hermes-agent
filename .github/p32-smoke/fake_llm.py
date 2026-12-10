#!/usr/bin/env python3
"""Minimal OpenAI-compatible stand-in for the p32 image smoke (stdlib only).

Answers POST /v1/chat/completions (plain and SSE) with a fixed reply and
GET /v1/models; every other path is 404 (the engine probes Ollama's
/api/show first and must not eat the first canned reply). Each request is
appended to the log file as one JSON line so the smoke can show what the
container sent.
"""
from __future__ import annotations

import json
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

REPLY = "P32_SMOKE_REPLY_OK"
LOG_PATH = sys.argv[2] if len(sys.argv) > 2 else "fake_llm.jsonl"


def _log(entry: dict) -> None:
    with open(LOG_PATH, "a", encoding="utf-8") as fh:
        fh.write(json.dumps(entry, ensure_ascii=False) + "\n")


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):  # quiet
        return

    def _send(self, code: int, payload: dict) -> None:
        body = json.dumps(payload).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        _log({"t": time.time(), "method": "GET", "path": self.path})
        if self.path.rstrip("/").endswith("/v1/models"):
            self._send(200, {"object": "list", "data": [{"id": "fake-model", "object": "model"}]})
            return
        self._send(404, {"error": "not found"})

    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length) if length else b""
        try:
            req = json.loads(raw or b"{}")
        except ValueError:
            req = {}
        _log({
            "t": time.time(),
            "method": "POST",
            "path": self.path,
            "model": req.get("model"),
            "stream": req.get("stream"),
            "n_messages": len(req.get("messages") or []),
            "n_tools": len(req.get("tools") or []),
            "tool_names": sorted(
                (t.get("function") or {}).get("name", "") for t in (req.get("tools") or [])
            ),
        })
        if not self.path.rstrip("/").endswith("/chat/completions"):
            self._send(404, {"error": "not found"})
            return
        created = int(time.time())
        if req.get("stream"):
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Cache-Control", "no-cache")
            self.send_header("Connection", "close")
            self.end_headers()
            chunks = [
                {"role": "assistant", "content": ""},
                {"content": REPLY},
            ]
            for delta in chunks:
                evt = {"id": "chatcmpl-p32", "object": "chat.completion.chunk", "created": created,
                       "model": req.get("model") or "fake-model",
                       "choices": [{"index": 0, "delta": delta, "finish_reason": None}]}
                self.wfile.write(f"data: {json.dumps(evt)}\n\n".encode())
            end = {"id": "chatcmpl-p32", "object": "chat.completion.chunk", "created": created,
                   "model": req.get("model") or "fake-model",
                   "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}],
                   "usage": {"prompt_tokens": 10, "completion_tokens": 3, "total_tokens": 13}}
            self.wfile.write(f"data: {json.dumps(end)}\n\n".encode())
            self.wfile.write(b"data: [DONE]\n\n")
            self.wfile.flush()
            self.close_connection = True
            return
        self._send(200, {
            "id": "chatcmpl-p32",
            "object": "chat.completion",
            "created": created,
            "model": req.get("model") or "fake-model",
            "choices": [{"index": 0, "message": {"role": "assistant", "content": REPLY},
                         "finish_reason": "stop"}],
            "usage": {"prompt_tokens": 10, "completion_tokens": 3, "total_tokens": 13},
        })


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 7000
    ThreadingHTTPServer(("0.0.0.0", port), Handler).serve_forever()
