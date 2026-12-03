"""hc-1309: Desktop's one thread follows its assistant's model setting (``apex_overlay.main_thread_model``).

Everything runs the real ``session.resume`` handler (deferred and cold paths) and the real per-turn sync
(``_sync_agent_model_with_config``) over a real stored row in a real profile home, written and served through the
storage interface (``open_persistence``; hc-1317: ``hermes_state.SessionDB`` is a deprecation shim since upstream
v0.23.5, and ``session.resume`` reads only a store that is a storage interface handle). Only the agent build, the
background hydration and the model switch itself are stand-ins; the switch records what it was asked to do.

The row is the one thread as Desktop leaves it after the user chatted on 「APEX 模型（自动）」: titled
「APEX 主线」, its persisted route the APEX relay. The profile's ``config.yaml`` then says DeepSeek, which is what
Settings › 模型 writes when the user switches to their own key.

What is pinned:

1. With the single-thread switch on and developer mode off, a resumed thread is not pinned to its old route
   (no ``model_override``) and is marked as following its profile, so the next turn adopts the profile's model.
2. The title is the Desktop's own constant.
3. An explicit pick made in the thread (the 「换更强的再答一次」 tier retry) survives a resume while the
   profile's model is the one it diverged from, and gives way once the profile changes.
4. Upstream is untouched elsewhere: the switch off (a cloud container, or single-thread off), developer mode,
   and any other title all keep the stored route.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

import pytest

from apex_overlay import main_thread_model
from apex_overlay.result_delivery_prompt import DEVELOPER_MODE_MARKER
from persistence_assembly import open_persistence, profile_scope
from tests.fixtures.storage_seed import seed_messages, seed_session
# close_storage_handles is autouse: imported here, it closes every storage_handle after each test.
from tests.gateway.fixtures.storage_handles import close_storage_handles, storage_handle
from tui_gateway import server

REPO = Path(__file__).resolve().parents[2]
RELAY = "https://apex-nodes.com/relay/v1"
STORED = "20261129-120000-hc1309"
RELAY_ROUTE = {"model": "apex-flash", "provider": "custom:apex-nodes.com", "base_url": RELAY,
               "api_mode": "chat_completions"}
OWN_KEY_CONFIG = (
    "model:\n  provider: deepseek\n  default: deepseek-flash\n  base_url: https://api.deepseek.com\n"
    f"custom_providers:\n  - name: Apex-nodes.com\n    base_url: {RELAY}\n    api_key: sk-relay-account\n"
)
APEX_CONFIG = (
    f"model:\n  provider: custom:apex-nodes.com\n  default: apex-flash\n  base_url: {RELAY}\n"
    f"custom_providers:\n  - name: Apex-nodes.com\n    base_url: {RELAY}\n    api_key: sk-relay-account\n"
)


class _NoopHydration:
    def __call__(self, *_a, **_k):
        return None


@pytest.fixture()
def home(monkeypatch, tmp_path):
    """A launch home on the user's own key, the seam applied, every patched attribute restored afterwards."""
    launch = tmp_path / "home"
    launch.mkdir()
    (launch / "config.yaml").write_text(OWN_KEY_CONFIG)
    (launch / ".env").write_text("DEEPSEEK_API_KEY=sk-own-test\n")
    monkeypatch.setenv("HERMES_HOME", str(launch))
    monkeypatch.setenv("APEX_SINGLE_THREAD_ACTIVE", "1")
    monkeypatch.setattr(server, "_hermes_home", str(launch))
    monkeypatch.setattr(server, "_get_db", lambda: storage_handle(launch))
    monkeypatch.setattr(server, "_enable_gateway_prompts", lambda: None)
    monkeypatch.setattr(server, "_schedule_resume_hydration", _NoopHydration())
    monkeypatch.setattr(server, "_schedule_agent_build", lambda *a, **k: None)
    monkeypatch.setattr(server, "_schedule_session_cap_enforcement", lambda *a, **k: None)
    monkeypatch.setattr(server, "_maybe_schedule_auto_continue", lambda *a, **k: None)
    monkeypatch.setattr(server, "_default_session_cwd", lambda *a, **k: str(tmp_path))
    # monkeypatch restores this after the test, so the seam's wrapper never leaks into another test.
    monkeypatch.setattr(server, "_row_follows_profile", server._row_follows_profile)
    assert main_thread_model.apply() is True
    known = set(server._sessions)
    yield launch
    with server._sessions_lock:
        for sid in [s for s in server._sessions if s not in known]:
            server._sessions.pop(sid, None)


def _store(home: Path, title: str, model_config: dict | None = None) -> None:
    """The row a Desktop chat leaves: the model column and ``model_config`` both name the route it ran."""
    route = model_config or dict(RELAY_ROUTE)
    with open_persistence(profile_scope(home=home)) as db:
        seed_session(db, STORED, "desktop", title=title, model=route["model"], model_config=route)
        seed_messages(db, STORED, {"role": "user", "content": "帮我写一条视频脚本"},
                      {"role": "assistant", "content": "好的"})


def _resume(**params) -> tuple[str, dict]:
    resp = server.handle_request({"id": "1", "method": "session.resume",
                                  "params": {"session_id": STORED, "source": "desktop", **params}})
    assert "error" not in resp, resp
    sid = resp["result"]["session_id"]
    return sid, server._sessions[sid]


PATHS = pytest.mark.parametrize("path", [{"defer_history": True, "omit_messages": True}, {}], ids=["deferred", "cold"])


@PATHS
def test_a_resumed_thread_follows_the_assistants_model(home, path):
    _store(home, "APEX 主线")

    _, session = _resume(**path)

    assert session.get("model_override") is None
    assert session.get("follow_profile_config") is True
    assert not (session.get("resume_runtime_overrides") or {}).get("model_override")


def test_the_next_turn_adopts_the_assistants_model(home, monkeypatch):
    """The per-turn sync is what moves the thread; resumed unpinned, it switches to the profile's model."""
    _store(home, "APEX 主线")
    sid, session = _resume(defer_history=True, omit_messages=True)
    switched: list[str] = []
    monkeypatch.setattr(server, "_apply_model_switch", lambda _sid, _session, raw, **_k: switched.append(raw))
    session["agent"] = type("Agent", (), {"model": "apex-flash", "provider": "custom"})()

    server._sync_agent_model_with_config(sid, session)

    assert switched == ["deepseek-flash --provider deepseek"]


def test_a_numbered_segment_title_is_the_same_thread(home):
    _store(home, "APEX 主线 #2")

    _, session = _resume(defer_history=True, omit_messages=True)

    assert session.get("model_override") is None


def test_the_title_is_the_desktops_constant():
    source = (REPO / "apps/desktop/src/store/main-thread.ts").read_text(encoding="utf-8")
    match = re.search(r"export const MAIN_THREAD_TITLE = '([^']+)'", source)
    assert match, "MAIN_THREAD_TITLE is gone from apps/desktop/src/store/main-thread.ts"
    assert match.group(1) == main_thread_model.MAIN_THREAD_TITLE


def test_an_explicit_pick_survives_while_the_profile_is_unchanged(home):
    """The tier retry (``config.set model … --session``) records the profile model it diverged from."""
    (home / "config.yaml").write_text(APEX_CONFIG)
    pick = {**RELAY_ROUTE, "model": "apex-pro",
            "composer_override_profile": {"model": "apex-flash", "provider": "custom:apex-nodes.com"}}
    _store(home, "APEX 主线", pick)

    _, kept = _resume(defer_history=True, omit_messages=True)
    assert (kept.get("model_override") or {}).get("model") == "apex-pro"

    # The user then switches this assistant to their own key: the pick gives way.
    (home / "config.yaml").write_text(OWN_KEY_CONFIG)
    with server._sessions_lock:
        server._sessions.clear()
    _, followed = _resume(defer_history=True, omit_messages=True)
    assert followed.get("model_override") is None


def _pinned_relay(session: dict) -> bool:
    return (session.get("model_override") or {}).get("provider") == "custom:apex-nodes.com"


@pytest.mark.parametrize("case", ["switch-off", "developer-mode", "another-title"])
def test_everything_else_keeps_its_stored_route(home, monkeypatch, case):
    title = "APEX 主线"
    if case == "switch-off":
        monkeypatch.delenv("APEX_SINGLE_THREAD_ACTIVE")
    elif case == "developer-mode":
        marker = home.joinpath(*DEVELOPER_MODE_MARKER)
        marker.parent.mkdir(parents=True, exist_ok=True)
        marker.write_text("1")
    else:
        title = "写一条视频脚本"
    _store(home, title)

    _, session = _resume(defer_history=True, omit_messages=True)

    assert _pinned_relay(session), session.get("model_override")


def test_applying_twice_wraps_once(home):
    wrapped = server._row_follows_profile
    assert main_thread_model.apply() is True
    assert server._row_follows_profile is wrapped
    row = {"title": "APEX 主线", "model_config": json.dumps(RELAY_ROUTE)}
    assert server._row_follows_profile(row) is True
    assert server._row_follows_profile({**row, "title": "写一条视频脚本"}) is False
