"""hc-1348: export a practice pack ("实践包") from this Desktop's Hermes home.

The pack carries what the assistant on this computer learned, for the owner to move
into their own cloud assistant (apex-nodes ``POST /api/v1/agents/{id}/practice-pack``):

- memory: the entries of ``memories/MEMORY.md`` and ``memories/USER.md``;
- the skills the assistant created here: the ones the engine marks
  ``created_by: learn`` (created in a turn the user was in) or ``agent`` (created on
  its own by the background review), exactly the set hc-1322's 「学会的做法」 lists
  (``apps/desktop/src/app/single-thread/learn/learned-methods.ts``). Bundled skills,
  hub installs, the platform skills synced into ``skills/apexnodes``, archived and
  external skills never go;
- scheduled-task definitions from ``cron/jobs.json``: name, prompt, schedule, repeat
  count and the skills each loads. The cloud writes every one paused.

Never in a pack: ``.env``, ``auth.json`` or any other file outside those three
places, chat history, and anything key-shaped. Each text that would leave (memory
entry, skill file, task prompt) is checked against key patterns and against the
literal secret values found in this home's ``.env`` and ``auth.json`` (read only to
know what must not leave); a hit leaves that item out and says so in ``left_out``.
Nothing is redacted and sent half-clean. The cloud checks everything again with its
own rules.

Run by the Desktop with the engine's Python (the ``apex_overlay.media_tools``
pattern), so no upstream engine file changes::

    python -m apex_overlay.practice_pack export [--home <hermes home>] [--out <file>]

The pack goes to stdout (or ``--out``, written 0600). Nothing in the home is written.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
from datetime import datetime, timezone, UTC
from pathlib import Path
from typing import Any

from agent.skill_utils import EXCLUDED_SKILL_DIRS, is_excluded_skill_path

PACK_FORMAT = "apex-practice-pack"
PACK_VERSION = 1
LEARNED_MARKS = frozenset({"learn", "agent"})
PLATFORM_SKILLS_CATEGORY = "apexnodes"
SKILL_SUBDIRS = frozenset({"references", "templates", "scripts", "assets"})
MEMORY_DELIMITER = "\n§\n"
MAX_SKILL_FILE_CHARS = 200_000
MAX_SKILL_FILES = 40
MAX_SKILLS = 50
MAX_CRON_JOBS = 50
MIN_SECRET_VALUE_CHARS = 8
_HARMLESS_DOTFILES = frozenset({".DS_Store", ".gitkeep", ".gitignore"})

_SECRET_NAMES = re.compile(r"(?i)(key|secret|token|passw|auth|credential|cookie|session)")
_SECRET_FILE = re.compile(r"(?i)^(\..*|auth\.(json|lock)|secrets?\.(json|ya?ml)|credentials.*|id_(rsa|ed25519|ecdsa|dsa).*|.*\.(pem|key|p12|pfx|jks|keystore|db|sqlite3?))$")
# Written for the Desktop side; the cloud runs its own, separately written list.
_KEY_SHAPES = (
    re.compile(r"sk-[A-Za-z0-9_-]{16,}"),
    re.compile(r"-----BEGIN[A-Z0-9 ]*PRIVATE KEY-----"),
    re.compile(r"\bA[KS]IA[A-Z0-9]{16}\b"),
    re.compile(r"\bgh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}"),
    re.compile(r"\bxox[a-z]-[\w-]{10,}"),
    re.compile(r"\bAIza[\w-]{30,}"),
    re.compile(r"\beyJ[\w-]{6,}\.eyJ[\w-]{6,}\.[\w-]{6,}"),
    re.compile(r"(?i)\w*(?:key|secret|token|passw(?:or)?d)\w*[\"']?\s*[:=]\s*[\"']?[\w+/.-]{16,}"),
)


def build_pack(home: Path, *, now: datetime | None = None) -> dict[str, Any]:
    """The pack for one Hermes home. Pure read; ``left_out`` says what stayed and why."""
    home = Path(home)
    secrets = known_secret_values(home)
    left_out: list[dict[str, str]] = []
    pack: dict[str, Any] = {
        "format": PACK_FORMAT,
        "version": PACK_VERSION,
        "exported_at": (now or datetime.now(UTC)).isoformat(),
        "source": {"kind": "desktop"},
        "memory": {target: _memory_entries(home, target, secrets, left_out) for target in ("memory", "user")},
        "skills": _learned_skills(home, secrets, left_out),
        "cron_jobs": _cron_jobs(home, secrets, left_out, now or datetime.now(UTC)),
        "left_out": left_out,
    }
    return pack


# ── secrets ─────────────────────────────────────────────────────────────────


def known_secret_values(home: Path) -> frozenset[str]:
    """Literal secret values in this home's ``.env`` and ``auth.json``: anything an
    exported text contains verbatim is a leak, whatever its shape."""
    values: set[str] = set()
    try:
        env_text = (home / ".env").read_text(encoding="utf-8", errors="replace")
    except OSError:
        env_text = ""
    for line in env_text.splitlines():
        name, sep, value = line.strip().removeprefix("export ").partition("=")
        value = value.strip().strip("\"'")
        if sep and _SECRET_NAMES.search(name) and len(value) >= MIN_SECRET_VALUE_CHARS:
            values.add(value)
    try:
        auth = json.loads((home / "auth.json").read_text(encoding="utf-8", errors="replace"))
    except (OSError, ValueError):
        auth = None
    _collect_strings(auth, values)
    return frozenset(values)


def _collect_strings(node: Any, into: set[str], key: str = "") -> None:
    if isinstance(node, dict):
        for name, value in node.items():
            _collect_strings(value, into, str(name))
    elif isinstance(node, list):
        for value in node:
            _collect_strings(value, into, key)
    elif isinstance(node, str) and len(node) >= MIN_SECRET_VALUE_CHARS and _SECRET_NAMES.search(key):
        into.add(node)


def looks_secret(text: str, secrets: frozenset[str]) -> bool:
    return any(value in text for value in secrets) or any(shape.search(text) for shape in _KEY_SHAPES)


# ── memory ──────────────────────────────────────────────────────────────────


def _memory_entries(home: Path, target: str, secrets: frozenset[str], left_out: list) -> list[str]:
    filename = "USER.md" if target == "user" else "MEMORY.md"
    try:
        raw = (home / "memories" / filename).read_text(encoding="utf-8")
    except FileNotFoundError:
        return []
    except (OSError, UnicodeDecodeError):
        left_out.append({"kind": target, "label": filename, "reason": "unreadable"})
        return []
    entries: list[str] = []
    for index, entry in enumerate(dict.fromkeys(e.strip() for e in raw.split(MEMORY_DELIMITER) if e.strip())):
        if looks_secret(entry, secrets):
            left_out.append({"kind": target, "label": f"#{index + 1}", "reason": "secret_like"})
        else:
            entries.append(entry)
    return entries


# ── skills ──────────────────────────────────────────────────────────────────


def _learned_skills(home: Path, secrets: frozenset[str], left_out: list) -> list[dict]:
    skills_dir = home / "skills"
    usage = _read_json(skills_dir / ".usage.json")
    usage = usage if isinstance(usage, dict) else {}
    not_learned = _bundled_names(skills_dir) | _hub_names(skills_dir)
    found: list[dict] = []
    for name, folder in sorted(_local_skill_folders(skills_dir).items()):
        record = usage.get(name)
        if name in not_learned or not isinstance(record, dict) or record.get("created_by") not in LEARNED_MARKS:
            continue
        if len(found) >= MAX_SKILLS:
            left_out.append({"kind": "skill", "label": name, "reason": "too_many"})
            continue
        files, reason = _skill_files(folder, secrets)
        if reason is not None:
            left_out.append({"kind": "skill", "label": name, "reason": reason})
            continue
        found.append({"name": name, "files": files})
    return found


def _local_skill_folders(skills_dir: Path) -> dict[str, Path]:
    """``{frontmatter name: folder}`` for SKILL.md files the runtime would index,
    minus the platform category (synced from the cloud, not learned here)."""
    folders: dict[str, Path] = {}
    if not skills_dir.is_dir():
        return folders
    for skill_md in sorted(skills_dir.rglob("SKILL.md")):
        rel = skill_md.relative_to(skills_dir)
        if rel.parts[0] == PLATFORM_SKILLS_CATEGORY or any(p.startswith(".") for p in rel.parts):
            continue
        if is_excluded_skill_path(rel, root=skills_dir) or skill_md.is_symlink() or skill_md.parent.is_symlink():
            continue
        name = frontmatter_name(skill_md.read_text(encoding="utf-8", errors="replace")[:4000]) or skill_md.parent.name
        folders.setdefault(name, skill_md.parent)
    return folders


def _skill_files(folder: Path, secrets: frozenset[str]) -> tuple[dict[str, str], str | None]:
    files: dict[str, str] = {}
    for path in sorted(folder.rglob("*")):
        if path.is_symlink():
            return {}, "link_inside"
        if not path.is_file():
            continue
        rel = path.relative_to(folder).as_posix()
        parts = rel.split("/")
        if any(part in EXCLUDED_SKILL_DIRS for part in parts[:-1]) or parts[-1] in _HARMLESS_DOTFILES:
            continue
        if any(_SECRET_FILE.match(part) for part in parts):
            return {}, "secret_file"
        if rel != "SKILL.md" and parts[0] not in SKILL_SUBDIRS:
            continue  # the runtime's skill_manage never writes elsewhere; neither does the cloud
        try:
            text = path.read_text(encoding="utf-8")
        except UnicodeDecodeError:
            continue  # binary assets do not travel in a text pack
        if len(text) > MAX_SKILL_FILE_CHARS:
            return {}, "file_too_large"
        if looks_secret(text, secrets):
            return {}, "secret_like"
        files[rel] = text
    if "SKILL.md" not in files:
        return {}, "missing_skill_md"
    if len(files) > MAX_SKILL_FILES:
        return {}, "too_many_files"
    return files, None


def frontmatter_name(text: str) -> str | None:
    lines = [line.strip() for line in text.split("\n")]
    if "---" not in lines:
        return None
    block = lines[lines.index("---") + 1 :]
    block = block[: block.index("---")] if "---" in block else block
    values = (line.split(":", 1)[1].strip().strip("\"'") for line in block if line.startswith("name:"))
    return next((value for value in values if value), None)


def _bundled_names(skills_dir: Path) -> set[str]:
    names: set[str] = set()
    for manifest in (".bundled_manifest", ".curator_suppressed"):
        try:
            text = (skills_dir / manifest).read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        names |= {line.split(":", 1)[0].strip() for line in text.splitlines() if line.strip() and not line.startswith("#")}
    return names


def _hub_names(skills_dir: Path) -> set[str]:
    data = _read_json(skills_dir / ".hub" / "lock.json")
    installed = data.get("installed") if isinstance(data, dict) else None
    return {str(name) for name in installed} if isinstance(installed, dict) else set()


def _read_json(path: Path) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8-sig", errors="replace"))
    except (OSError, ValueError):
        return None


# ── scheduled tasks ─────────────────────────────────────────────────────────


def _cron_jobs(home: Path, secrets: frozenset[str], left_out: list, now: datetime) -> list[dict]:
    path = home / "cron" / "jobs.json"
    doc = _read_json(path)
    jobs = doc.get("jobs") if isinstance(doc, dict) else None
    if not isinstance(jobs, list) and path.exists():
        left_out.append({"kind": "cron", "label": "jobs.json", "reason": "unreadable"})
    out: list[dict] = []
    for job in jobs if isinstance(jobs, list) else []:
        if not isinstance(job, dict):
            continue
        label = str(job.get("name") or job.get("id") or "")[:60]
        reason = _cron_reason(job, secrets, now)
        if reason is None and len(out) >= MAX_CRON_JOBS:
            reason = "too_many"
        if reason is not None:
            left_out.append({"kind": "cron", "label": label, "reason": reason})
            continue
        out.append(_portable_job(job))
    return out


def _cron_reason(job: dict, secrets: frozenset[str], now: datetime) -> str | None:
    schedule = job.get("schedule") if isinstance(job.get("schedule"), dict) else {}
    if str(job.get("state") or "") in {"completed", "error"} and schedule.get("kind") == "once":
        return "finished"
    if job.get("no_agent") or (job.get("script") and not str(job.get("prompt") or "").strip()):
        return "script_job"
    if schedule.get("kind") == "once":
        try:
            if datetime.fromisoformat(str(schedule.get("run_at"))) <= now:
                return "finished"
        except (TypeError, ValueError):
            return "bad_schedule"
    if looks_secret(str(job.get("prompt") or ""), secrets):
        return "secret_like"
    return None


def _portable_job(job: dict) -> dict:
    """Only what the task means. Model and provider pins, scripts, working folder,
    toolset pins, context links and the Desktop chat it reported to stay here."""
    schedule = job.get("schedule") or {}
    repeat = job.get("repeat") if isinstance(job.get("repeat"), dict) else {}
    skills = job.get("skills") if isinstance(job.get("skills"), list) else ([job["skill"]] if job.get("skill") else [])
    return {
        "name": job.get("name"),
        "prompt": str(job.get("prompt") or ""),
        "schedule": {k: schedule[k] for k in ("kind", "expr", "minutes", "run_at", "display") if k in schedule},
        "schedule_display": job.get("schedule_display"),
        "skills": [str(s) for s in skills],
        "repeat": repeat.get("times"),
    }


# ── CLI ─────────────────────────────────────────────────────────────────────


def _default_home() -> Path:
    from hermes_constants import get_hermes_home

    return Path(get_hermes_home())


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m apex_overlay.practice_pack")
    sub = parser.add_subparsers(dest="command", required=True)
    export = sub.add_parser("export", help="print this home's practice pack as JSON")
    export.add_argument("--home", type=Path, default=None)
    export.add_argument("--out", type=Path, default=None)
    args = parser.parse_args(argv)
    pack = build_pack(args.home or _default_home())
    text = json.dumps(pack, ensure_ascii=False, indent=2)
    if args.out is None:
        sys.stdout.write(text + "\n")
        return 0
    fd = os.open(args.out, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as handle:
        handle.write(text)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
