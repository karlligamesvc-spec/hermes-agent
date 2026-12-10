"""hc-1348: the practice pack a Desktop exports for the owner's cloud assistant.

The acceptance this side owns: no secret, ``.env`` or ``auth.json`` leaves the
computer (the whole exported pack is scanned), only the skills the assistant learned
here go (the same set 「学会的做法」 lists), and a scheduled task keeps only what it
means. The cloud side (apex-nodes ``tests/test_hc1348_practice_pack.py``) checks
everything again with its own rules and writes every task paused.
"""

from __future__ import annotations

import json
import os
import re
import stat
from datetime import datetime, timedelta, timezone, UTC
from pathlib import Path

import pytest

from apex_overlay import practice_pack

REPO = Path(__file__).resolve().parents[2]
NOW = datetime(2026, 12, 10, 12, 0, tzinfo=UTC)
# Assembled so the repository's own secret scans see no literal key.
ENV_SECRET = "relay" + "-Zq8Wm3Kp7Lx2Nc5Vb9"
AUTH_TOKEN = "oauth" + "Tk_4Hd8Jf2Gs6Ql1Pw"
KEY_SHAPED = "sk-" + "A1b2C3d4E5f6G7h8I9j0K1"


def _skill(home: Path, rel: str, name: str, **files: str) -> Path:
    folder = home / "skills" / rel
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "SKILL.md").write_text(f"---\nname: {name}\ndescription: d\n---\n\nsteps\n", encoding="utf-8")
    for path, text in files.items():
        (folder / path).parent.mkdir(parents=True, exist_ok=True)
        (folder / path).write_text(text, encoding="utf-8")
    return folder


@pytest.fixture
def home(tmp_path) -> Path:
    home = tmp_path / "hermes-home"
    (home / "memories").mkdir(parents=True)
    (home / ".env").write_text(f"OPENAI_API_KEY={ENV_SECRET}\nOPENAI_BASE_URL=https://api.example.test/v1\n", encoding="utf-8")
    (home / "auth.json").write_text(json.dumps({"providers": {"nous": {"access_token": AUTH_TOKEN}}}), encoding="utf-8")
    (home / "memories" / "MEMORY.md").write_text(
        f"老板喜欢简短的日报\n§\n中转的 key 是 {ENV_SECRET}\n§\n另一个 {KEY_SHAPED}\n§\n老板喜欢简短的日报", encoding="utf-8"
    )
    (home / "memories" / "USER.md").write_text("老板叫 Kael", encoding="utf-8")

    _skill(home, "research/learned-one", "learned-one", **{"references/notes.md": "how", ".DS_Store": "x", "__pycache__/a.pyc": "x"})
    _skill(home, "research/agent-made", "agent-made")
    _skill(home, "research/hub-thing", "hub-thing")
    _skill(home, "research/installed", "installed")
    _skill(home, "research/no-record", "no-record")
    _skill(home, "apexnodes/short-video-studio", "short-video-studio")
    _skill(home, "creative/bundled-one", "bundled-one")
    _skill(home, "research/env-inside", "env-inside", **{"references/.env": "X=1"})
    _skill(home, "research/auth-inside", "auth-inside", **{"assets/auth.json": "{}"})
    _skill(home, "research/value-inside", "value-inside", **{"references/a.md": f"use {ENV_SECRET}"})
    _skill(home, "research/token-inside", "token-inside", **{"scripts/run.py": f"TOKEN = '{AUTH_TOKEN}'"})
    _skill(home, ".archive/old", "old")
    binary = _skill(home, "research/with-binary", "with-binary")
    (binary / "assets").mkdir()
    (binary / "assets" / "logo.png").write_bytes(b"\x89PNG\r\n\x1a\n\xff\xfe")
    learned = ["learned-one", "agent-made", "hub-thing", "short-video-studio", "bundled-one", "env-inside",
               "auth-inside", "value-inside", "token-inside", "old", "with-binary"]
    usage = {name: {"created_by": "learn"} for name in learned}
    usage["agent-made"] = {"created_by": "agent"}
    usage["installed"] = {"created_by": "installed"}
    (home / "skills" / ".usage.json").write_text(json.dumps(usage), encoding="utf-8")
    (home / "skills" / ".bundled_manifest").write_text("bundled-one:abc\n", encoding="utf-8")
    (home / "skills" / ".hub").mkdir()
    (home / "skills" / ".hub" / "lock.json").write_text(json.dumps({"installed": {"hub-thing": {}}}), encoding="utf-8")

    (home / "cron").mkdir()
    jobs = [
        {"id": "a1", "name": "日报", "prompt": "每天早上汇总抖音数据", "schedule": {"kind": "cron", "expr": "0 9 * * *", "display": "0 9 * * *"},
         "schedule_display": "每天 9 点", "skills": ["learned-one"], "repeat": {"times": None, "completed": 3},
         "model": "claude-x", "provider": "anthropic", "base_url": "http://127.0.0.1:9/v1", "workdir": "/Users/someone/p",
         "enabled_toolsets": ["terminal"], "origin": {"platform": "desktop", "chat_id": "c"}, "deliver": "origin",
         "context_from": ["b2"], "script": "collect.py", "enabled": True, "state": "scheduled"},
        {"id": "b2", "name": "看门狗", "prompt": "", "script": "watch.py", "no_agent": True, "schedule": {"kind": "interval", "minutes": 5}},
        {"id": "c3", "name": "过期一次", "prompt": "提醒我", "schedule": {"kind": "once", "run_at": (NOW - timedelta(days=1)).isoformat()}},
        {"id": "d4", "name": "带 key", "prompt": f"用 {ENV_SECRET} 登录后汇总", "schedule": {"kind": "interval", "minutes": 60}},
    ]
    (home / "cron" / "jobs.json").write_text(json.dumps({"jobs": jobs}), encoding="utf-8")
    return home


def _tree(root: Path) -> dict[str, bytes]:
    return {p.relative_to(root).as_posix(): p.read_bytes() for p in sorted(root.rglob("*")) if p.is_file()}


def _left_out(pack: dict, kind: str) -> dict[str, str]:
    return {item["label"]: item["reason"] for item in pack["left_out"] if item["kind"] == kind}


# ── no secret leaves ────────────────────────────────────────────────────────


def test_the_exported_pack_carries_no_secret_env_or_auth_json(home):
    text = json.dumps(practice_pack.build_pack(home, now=NOW), ensure_ascii=False)
    for secret in (ENV_SECRET, AUTH_TOKEN, KEY_SHAPED):
        assert secret not in text
    assert not re.search(r"\bsk-[A-Za-z0-9_-]{16,}|-----BEGIN [A-Z ]*PRIVATE KEY", text)
    pack = json.loads(text)
    paths = [path for skill in pack["skills"] for path in skill["files"]]
    assert not any(part.startswith(".") or part in {"auth.json", ".env"} for path in paths for part in path.split("/"))


def test_secret_items_are_left_out_and_named(home):
    pack = practice_pack.build_pack(home, now=NOW)
    assert pack["memory"]["memory"] == ["老板喜欢简短的日报"]
    assert _left_out(pack, "memory") == {"#2": "secret_like", "#3": "secret_like"}
    skills = _left_out(pack, "skill")
    assert skills == {"env-inside": "secret_file", "auth-inside": "secret_file", "value-inside": "secret_like",
                      "token-inside": "secret_like"}
    assert _left_out(pack, "cron")["带 key"] == "secret_like"


def test_export_reads_only_and_writes_a_private_file(home, tmp_path):
    before = _tree(home)
    out = tmp_path / "pack.json"
    assert practice_pack.main(["export", "--home", str(home), "--out", str(out)]) == 0
    assert _tree(home) == before
    assert stat.S_IMODE(os.stat(out).st_mode) == 0o600
    assert json.loads(out.read_text(encoding="utf-8"))["format"] == practice_pack.PACK_FORMAT


# ── only the skills learned here ────────────────────────────────────────────


def test_only_learned_skills_go(home):
    pack = practice_pack.build_pack(home, now=NOW)
    assert [skill["name"] for skill in pack["skills"]] == ["agent-made", "learned-one", "with-binary"]
    learned_one = next(s for s in pack["skills"] if s["name"] == "learned-one")
    assert sorted(learned_one["files"]) == ["SKILL.md", "references/notes.md"]
    with_binary = next(s for s in pack["skills"] if s["name"] == "with-binary")
    assert sorted(with_binary["files"]) == ["SKILL.md"]


def test_a_link_inside_a_learned_skill_keeps_it_home(home, tmp_path):
    folder = home / "skills" / "research" / "learned-one" / "references"
    (tmp_path / "outside.md").write_text("outside", encoding="utf-8")
    os.symlink(tmp_path / "outside.md", folder / "linked.md")
    pack = practice_pack.build_pack(home, now=NOW)
    assert _left_out(pack, "skill")["learned-one"] == "link_inside"


def test_learned_marks_match_the_learned_methods_panel():
    """「学会的做法」 (hc-1322) and the pack must mean the same skills."""
    source = (REPO / "apps/desktop/src/app/single-thread/learn/learned-methods.ts").read_text(encoding="utf-8")
    marks = set(re.findall(r"\['(\w+)', '(?:itself|you)'\]", source))
    assert marks == set(practice_pack.LEARNED_MARKS)


# ── scheduled tasks keep only what they mean ────────────────────────────────


def test_tasks_keep_only_portable_fields(home):
    pack = practice_pack.build_pack(home, now=NOW)
    assert pack["cron_jobs"] == [{
        "name": "日报",
        "prompt": "每天早上汇总抖音数据",
        "schedule": {"kind": "cron", "expr": "0 9 * * *", "display": "0 9 * * *"},
        "schedule_display": "每天 9 点",
        "skills": ["learned-one"],
        "repeat": None,
    }]
    assert _left_out(pack, "cron") == {"看门狗": "script_job", "过期一次": "finished", "带 key": "secret_like"}


def test_unreadable_tasks_file_is_named_not_dropped_silently(home):
    (home / "cron" / "jobs.json").write_text("{not json", encoding="utf-8")
    pack = practice_pack.build_pack(home, now=NOW)
    assert pack["cron_jobs"] == []
    assert _left_out(pack, "cron") == {"jobs.json": "unreadable"}

def test_a_home_with_nothing_learned_exports_an_empty_pack(tmp_path):
    pack = practice_pack.build_pack(tmp_path, now=NOW)
    assert pack["memory"] == {"memory": [], "user": []}
    assert pack["skills"] == [] and pack["cron_jobs"] == [] and pack["left_out"] == []
    assert (pack["format"], pack["version"]) == ("apex-practice-pack", 1)
