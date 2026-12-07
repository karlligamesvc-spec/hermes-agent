"""hc-1329 抖音 on APEX Desktop: the assistant reads the signed-in person's own Douyin account.

Three read-only tools run Douyin's official CLI (``douyin-open-cli``) on this computer:

- ``douyin_my_works``: the account's own works, newest first, with likes, comments, shares and
  collects;
- ``douyin_my_favorites``: what the account favorited, with each video's author and counts;
- ``douyin_my_video_text``: the text (narration and subtitles) of one of the account's own videos.

Douyin gives no play counts, completion rates or follower data this way, no title for other
creators' videos, and refuses the text of anyone else's video (28001007).

**Off means nothing.** Desktop's main process settles ``desktop_features.douyin`` (or the install
switch ``APEXNODES_DOUYIN``) into ``APEX_DOUYIN_ACTIVE=1`` before the engine starts
(electron/apex-douyin.ts). Without it, as in every cloud container, no tool is registered.

**Only for an account it is open to.** On top of the switch the Scheduler opens it per account
(the entitlement ``douyin_read``, apex-nodes ``app/services/douyin_read_access.py``). The engine
reads ``douyin`` on ``/tools/v1/check`` with this assistant's APEX key and the Desktop's version
and platform; the tools are listed only while it is yes. The answer is kept for a minute;
unreadable counts as no.

**The login stays on this computer, one folder per APEX account.** The same answer names the CLI
version Desktop installs and the account's folder. Desktop's main process installs the CLI and runs
Douyin's own QR login there (electron/apex-douyin-account.ts); the engine only reads:

    <Hermes root>/apex/douyin/cli/<version>/douyin-open-cli
    <Hermes root>/apex/douyin/accounts/<account>/{home,tmp,config,auth}

Each run gets that folder as its whole environment (the system's own PATH, HOME, TMPDIR and the
CLI's two folders): nothing of the engine's environment (keys, proxies, tokens) reaches a
third-party binary. One run at a time per account (``run.lock``, shared with the main process):
a token refresh rewrites the login files. The file tools and the terminal do not read that folder
without asking (douyin_guard.py).

Not connected, or the login expired: the tool says ``not_connected`` and Desktop's card offers
「去连接」. The assistant never asks for a password, a code or a cookie.
"""

from __future__ import annotations

import contextlib
import hashlib
import json
import logging
import os
import re
import subprocess
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Iterator

from apex_overlay import douyin_data as data

logger = logging.getLogger(__name__)

SWITCH_ENV = "APEX_DOUYIN_ACTIVE"
# Desktop's main process puts both in the engine's env while an APEX account is signed in.
BASE_ENV = "TOOLS_GATEWAY_BASE"
KEY_ENV = "TOOLS_GATEWAY_KEY"
CHECK_PATH = "/tools/v1/check"
# Which Desktop asks (hc-1201): the Scheduler pins a CLI per platform.
CLIENT_HEADERS = (
    ("APEX_DESKTOP_VERSION", "X-Apex-Desktop-Version"),
    ("APEX_DESKTOP_PLATFORM", "X-Apex-Desktop-Platform"),
)
ANSWER_TTL_SECONDS = 60.0
CHECK_TIMEOUT_SECONDS = 5.0

TOOLSET = "apex_douyin"
WORKS_TOOL = "douyin_my_works"
FAVORITES_TOOL = "douyin_my_favorites"
TEXT_TOOL = "douyin_my_video_text"
EXECUTABLE = "douyin-open-cli"
ACCOUNT_SUBDIRS = ("home", "tmp", "config", "auth")
RUN_TIMEOUT_SECONDS = 60.0
#: Created with O_EXCL by whoever runs the CLI for the account (this module, or the main process
#: with ``wx``). One left by a run that died is taken over once it is older than a run can last.
LOCK_NAME = "run.lock"
LOCK_STALE_SECONDS = 120.0
LOCK_WAIT_SECONDS = 30.0
MAX_COUNT = 30
DEFAULT_COUNT = 20
CAPTION_LIMIT = 300
TEXT_LIMIT = 6000

_SYSTEM_PATH = "/usr/bin:/bin:/usr/sbin:/sbin"
_ACCOUNT = re.compile(r"[0-9a-f]{32}")
_VERSION = re.compile(r"[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}")
_VIDEO_ID = re.compile(r"[0-9]{1,24}")


@dataclass(frozen=True)
class Answer:
    """``douyin`` on the tools check: open or not, the CLI version Desktop installs, and the name of
    the folder this account's login is kept in."""

    enabled: bool
    version: str = ""
    account: str = ""


CLOSED = Answer(False)


def answer_from(block: Any) -> Answer:
    """Yes only for a block that is ``enabled: true`` and names a version and a folder of the shapes
    the Scheduler sends; anything else is no."""
    if not isinstance(block, dict) or block.get("enabled") is not True:
        return CLOSED
    cli = block.get("cli") if isinstance(block.get("cli"), dict) else {}
    version, account = str(cli.get("version") or ""), str(block.get("account") or "")
    if not (_VERSION.fullmatch(version) and _ACCOUNT.fullmatch(account)):
        return CLOSED
    return Answer(True, version, account)


def switch_on() -> bool:
    """Desktop settled the Douyin switch on for this engine."""
    return os.environ.get(SWITCH_ENV, "").strip() == "1"


def signed_in() -> bool:
    return bool(os.environ.get(KEY_ENV, "").strip() and os.environ.get(BASE_ENV, "").strip())


def _read_answer(base: str, key: str) -> Answer:
    import httpx

    said_by = {header: os.environ.get(name, "").strip() for name, header in CLIENT_HEADERS}
    headers = {header: value for header, value in said_by.items() if value}
    try:
        reply = httpx.get(f"{base}{CHECK_PATH}", headers={**headers, "Authorization": f"Bearer {key}"},
                          timeout=CHECK_TIMEOUT_SECONDS)
        block = reply.json().get("douyin") if reply.status_code == 200 else None
    except (httpx.HTTPError, ValueError, AttributeError):
        logger.info("apex-overlay: could not read whether Douyin is open to this account")
        return CLOSED
    return answer_from(block)


# key fingerprint -> (when asked, the answer). Another account signed in reads afresh.
_answers: dict[str, tuple[float, Answer]] = {}
_answers_lock = threading.Lock()


def _now() -> float:
    return time.monotonic()


def answer() -> Answer:
    """The Scheduler's answer for the signed-in account: no while the switch is off or nobody is
    signed in. Waits for the Scheduler at most ``CHECK_TIMEOUT_SECONDS`` when the kept answer is
    older than a minute. An answer to a question asked later is never replaced by an older one."""
    if not (switch_on() and signed_in()):
        return CLOSED
    base = os.environ.get(BASE_ENV, "").strip().rstrip("/")
    key = os.environ.get(KEY_ENV, "").strip()
    slot = hashlib.sha256(f"{base}\0{key}".encode()).hexdigest()
    with _answers_lock:
        kept = _answers.get(slot)
    if kept is not None and _now() - kept[0] < ANSWER_TTL_SECONDS:
        return kept[1]
    asked_at = _now()
    found = _read_answer(base, key)
    with _answers_lock:
        before = _answers.get(slot)
        if before is None or before[0] <= asked_at:
            _answers[slot] = (asked_at, found)
    return found


def available() -> bool:
    """The tools are listed: switch on, signed in, and the Scheduler says yes. Not being connected
    to Douyin yet does not hide them: a call then says so and Desktop offers 「去连接」."""
    return answer().enabled


def douyin_root() -> Path:
    """``<Hermes root>/apex/douyin``: one per computer, the same for every assistant and for
    Desktop's main process (the root of the call's scoped home, as media_tools.tool_cache)."""
    from hermes_constants import get_default_hermes_root, get_hermes_home_override

    override = get_hermes_home_override()
    root = get_default_hermes_root(home=override) if override else get_default_hermes_root()
    return Path(root) / "apex" / "douyin"


@dataclass(frozen=True)
class CliPaths:
    binary: Path
    #: The account's folder: the CLI's whole world (``ACCOUNT_SUBDIRS``) and ``run.lock``.
    folder: Path

    @classmethod
    def for_answer(cls, found: Answer, root: Path | None = None) -> CliPaths:
        root = douyin_root() if root is None else root
        return cls(root / "cli" / found.version / EXECUTABLE, root / "accounts" / found.account)

    def env(self) -> dict[str, str]:
        return {
            "PATH": _SYSTEM_PATH,
            "LANG": "zh_CN.UTF-8",
            "HOME": str(self.folder / "home"),
            "TMPDIR": str(self.folder / "tmp"),
            "DOUYIN_OPEN_CLI_CONFIG_DIR": str(self.folder / "config"),
            "DOUYIN_OPEN_CLI_AUTH_DIR": str(self.folder / "auth"),
        }


class Busy(Exception):
    """Another run for the account (the QR login, or another assistant's read) held it too long."""


@contextlib.contextmanager
def account_lock(folder: Path, *, wait: float | None = None) -> Iterator[None]:
    lock = folder / LOCK_NAME
    deadline = time.monotonic() + (LOCK_WAIT_SECONDS if wait is None else wait)
    while True:
        try:
            handle = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
            break
        except FileExistsError:
            try:
                stale = time.time() - lock.stat().st_mtime > LOCK_STALE_SECONDS
            except OSError:
                continue  # released meanwhile
            if stale:
                lock.unlink(missing_ok=True)
                continue
            if time.monotonic() >= deadline:
                raise Busy from None
            time.sleep(0.2)
    try:
        os.write(handle, f"{os.getpid()}\n".encode())
        os.close(handle)
        yield
    finally:
        lock.unlink(missing_ok=True)


def _failed(code: str) -> dict:
    return {"ok": False, "error": {"code": code}}


def run_cli(paths: CliPaths, args: list[str], *, timeout: float = RUN_TIMEOUT_SECONDS) -> dict:
    """Run one CLI command for the account: its JSON reply, or a reply shaped like a failure. A CLI
    that is not installed yet is ``AUTH_CLI_MISSING``, which reads as not connected."""
    if not paths.binary.is_file():
        return _failed("AUTH_CLI_MISSING")
    try:
        for folder in (paths.folder, *(paths.folder / name for name in ACCOUNT_SUBDIRS)):
            folder.mkdir(parents=True, exist_ok=True, mode=0o700)
            folder.chmod(0o700)
        with account_lock(paths.folder):
            done = subprocess.run(
                [str(paths.binary), *args],
                env=paths.env(),
                cwd=str(paths.folder / "home"),
                stdin=subprocess.DEVNULL,
                capture_output=True,
                timeout=timeout,
                check=False,
            )
    except Busy:
        return _failed("BUSY")
    except subprocess.TimeoutExpired:
        return _failed("TIMEOUT")
    except OSError as exc:
        return _failed(f"START_FAILED_{type(exc).__name__}")
    try:
        reply = json.loads(done.stdout.decode("utf-8", "replace") or "{}")
    except ValueError:
        return _failed("NOT_JSON")
    return reply if isinstance(reply, dict) else _failed("NOT_JSON")


# ── what the model reads ───────────────────────────────────────────────────────

SOURCE_NOTE = "数据是从用户连接的抖音账号读到的（{day}）：说出处时就这样说，并写上日期。"
NOT_CONNECTED_NOTE = (
    "还没有连接抖音，或者连接已经过期。用一句话请用户点卡片上的「去连接」，或者到 设置 › 连接微信和飞书 › 抖音 "
    "用抖音 App 扫码连接（只读）。不要让用户给账号密码、验证码或 cookie，也不要自己在终端里运行抖音的命令行。"
)
CLOSED_NOTE = "抖音读取现在没有对这个账号开放。照实告诉用户，不要编数据。"
REFUSED_NOTES = {
    "offline": "抖音已经收回了这项读取（28001056）。照实告诉用户；作品数据可以用创作者中心导出的表。",
    "own_only": (
        "抖音只给读用户自己作品的文案（28001007）：这条不是用户的作品、已经删除，或者 ID 不对。"
        "别人的视频要用公开数据工具，那些工具按次计费，先告诉用户。"
    ),
}
ERROR_NOTES = {
    "BUSY": "抖音那边正在处理另一次读取（比如正在扫码连接），过一会儿再试。",
    "TIMEOUT": "抖音这次没有及时回应，可以稍后再试。",
}
OTHER_ERROR_NOTE = "抖音这次没有返回数据（{code}）。可以稍后再试；不要编数据。"
INTERNAL_NOTE = "这次没读成（APEX 这边出了错）。可以稍后再试；不要编数据。"
BAD_ID_NOTE = "作品 ID 只能是 douyin_my_works 返回的那串数字。"
WORKS_NOTE = "用户自己的抖音作品，按发布时间从新到旧。抖音不给播放数、完播率和粉丝画像。"
FAVORITES_NOTE = (
    "用户在抖音收藏的视频，按收藏时间从新到旧。别人的视频抖音不给标题，也读不到文案；"
    "要拆解别人的视频，用公开数据工具（按次计费，先告诉用户）。"
)
MORE_NOTE = "还有更早的：要往前看，把 cursor 原样传给下一次调用。"
LAST_NOTE = "这是最后一页。"
EMPTY_TEXT_NOTE = "抖音没有给出这条视频的文案：可能没有口播，也没有字幕。"
TEXT_NOTE = "这是抖音转写的口播和字幕，可能有错字；画面截图链接已经去掉。"
CUT_NOTE = "全文 {chars} 字，这里只有前 {limit} 字。"


def _day() -> str:
    return time.strftime("%Y-%m-%d")


def _when(seconds: int) -> str:
    return time.strftime("%Y-%m-%d %H:%M", time.localtime(seconds)) if seconds else ""


def failure_result(found: data.Failure) -> dict:
    if found.kind == "auth":
        return {"status": "not_connected", "note": NOT_CONNECTED_NOTE}
    if found.kind in REFUSED_NOTES:
        return {"status": "refused", "reason": found.kind, "code": found.code, "note": REFUSED_NOTES[found.kind]}
    note = ERROR_NOTES.get(found.code) or OTHER_ERROR_NOTE.format(code=found.code)
    return {"status": "error", "code": found.code, "note": note}


def _row(video: data.Video, *, favorites: bool) -> dict:
    row = {
        "id": video.id,
        "published": _when(video.created_at),
        "title": video.title,
        "caption": video.caption[:CAPTION_LIMIT],
        "likes": video.likes,
        "comments": video.comments,
        "shares": video.shares,
        "collects": video.collects,
        "link": video.link,
    }
    if favorites:
        row["author"] = video.author
    return row


def page_result(reply: dict, *, kind: str) -> dict:
    """``kind`` is ``works`` or ``favorites``."""
    found = data.failure(reply)
    if found is not None:
        return failure_result(found)
    favorites = kind == "favorites"
    page = data.page_from(reply, "Items" if favorites else "AwemeList")
    day = _day()
    notes = (FAVORITES_NOTE if favorites else WORKS_NOTE, MORE_NOTE if page.has_more else LAST_NOTE,
             SOURCE_NOTE.format(day=day))
    return {
        "status": "ok",
        "kind": kind,
        "read_on": day,
        "videos": [_row(video, favorites=favorites) for video in page.videos],
        "has_more": page.has_more,
        "cursor": page.cursor if page.has_more else None,
        "note": "".join(notes),
    }


def text_result(reply: dict, video_id: str) -> dict:
    found = data.failure(reply)
    if found is not None:
        return failure_result(found)
    cleaned, dropped = data.clean_text(data.video_text(reply))
    day = _day()
    if not cleaned:
        return {"status": "ok", "video_id": video_id, "text": "", "read_on": day, "note": EMPTY_TEXT_NOTE}
    notes = [TEXT_NOTE]
    if len(cleaned) > TEXT_LIMIT:
        notes.append(CUT_NOTE.format(chars=len(cleaned), limit=TEXT_LIMIT))
    notes.append(SOURCE_NOTE.format(day=day))
    return {
        "status": "ok",
        "video_id": video_id,
        "text": cleaned[:TEXT_LIMIT],
        "chars": len(cleaned),
        "links_dropped": dropped,
        "read_on": day,
        "note": "".join(notes),
    }


# ── the tools ──────────────────────────────────────────────────────────────────

_PAGE_PROPERTIES = {
    "count": {"type": "integer", "minimum": 1, "maximum": MAX_COUNT,
              "description": f"How many, 1 to {MAX_COUNT}. Default {DEFAULT_COUNT}."},
    "cursor": {"type": "integer",
               "description": "Leave out for the newest. To read further back, pass the cursor the previous "
                              "call returned, as it is."},
}

WORKS_SCHEMA = {
    "name": WORKS_TOOL,
    "description": (
        "Read the user's own Douyin (抖音) works from the Douyin account they connected in APEX: newest first, "
        "each with its publish time, title, caption, likes, comments, shares, collects and public link. Douyin "
        "gives no play counts, completion rates or follower data here. Read-only. Use it when the user asks about "
        "their own Douyin account or videos; never for anyone else's. Desktop shows the result as a table."
    ),
    "parameters": {"type": "object", "properties": _PAGE_PROPERTIES, "required": []},
}

FAVORITES_SCHEMA = {
    "name": FAVORITES_TOOL,
    "description": (
        "Read the videos the user favorited (收藏) on the Douyin account they connected in APEX: newest first, "
        "each with its author, publish time, counts and public link. Douyin gives no title or text for other "
        "creators' videos. Read-only. Desktop shows the result as a list the user can pick from."
    ),
    "parameters": {"type": "object", "properties": _PAGE_PROPERTIES, "required": []},
}

TEXT_SCHEMA = {
    "name": TEXT_TOOL,
    "description": (
        "Read the text of one of the user's own Douyin videos (its narration and subtitles, as Douyin "
        "transcribed them), by the id douyin_my_works returned. Douyin refuses anyone else's video. Read-only."
    ),
    "parameters": {
        "type": "object",
        "properties": {"video_id": {"type": "string", "pattern": "^[0-9]+$",
                                    "description": "The id douyin_my_works returned for the video."}},
        "required": ["video_id"],
    },
}


def _whole(value: Any) -> int | None:
    """A whole number given as a number or as ASCII digits; None for anything else."""
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, float):
        return int(value) if value.is_integer() else None
    if isinstance(value, str):
        text = value.strip()
        return int(text) if text.isascii() and text.isdigit() else None
    return None


def list_args(command: tuple[str, ...], args: dict) -> list[str]:
    count = _whole(args.get("count"))
    count = DEFAULT_COUNT if count is None else min(max(count, 1), MAX_COUNT)
    cursor = _whole(args.get("cursor"))
    return [*command, "--count", str(count), *(["--max-time", str(cursor)] if cursor and cursor > 0 else [])]


def _respond(read: Callable[[CliPaths], dict]) -> str:
    found = answer()
    if not found.enabled:
        result = {"status": "error", "code": "CLOSED", "note": CLOSED_NOTE}
    else:
        try:
            result = read(CliPaths.for_answer(found))
        except (OSError, ValueError, TypeError, KeyError, AttributeError):  # odd output never ends the turn
            logger.warning("apex-overlay: Douyin read failed", exc_info=True)
            result = {"status": "error", "code": "INTERNAL", "note": INTERNAL_NOTE}
    return json.dumps(result, ensure_ascii=False)


def handle_works(args: dict, **_kwargs: Any) -> str:
    args = args if isinstance(args, dict) else {}
    return _respond(lambda paths: page_result(run_cli(paths, list_args(("video", "list"), args)), kind="works"))


def handle_favorites(args: dict, **_kwargs: Any) -> str:
    args = args if isinstance(args, dict) else {}
    return _respond(
        lambda paths: page_result(run_cli(paths, list_args(("user", "favorites"), args)), kind="favorites"))


def handle_text(args: dict, **_kwargs: Any) -> str:
    video_id = str((args if isinstance(args, dict) else {}).get("video_id") or "").strip()
    if not _VIDEO_ID.fullmatch(video_id):
        return json.dumps({"status": "error", "code": "BAD_ID", "note": BAD_ID_NOTE}, ensure_ascii=False)
    return _respond(lambda paths: text_result(run_cli(paths, ["video", "text", "--video-id", video_id]), video_id))


TOOLS = (
    (WORKS_SCHEMA, handle_works),
    (FAVORITES_SCHEMA, handle_favorites),
    (TEXT_SCHEMA, handle_text),
)


def apply(ctx: Any) -> bool:
    """Only with the switch on: register the three tools, listed while the account may use them."""
    if not switch_on():
        return True
    if getattr(ctx, "register_tool", None) is None:
        logger.warning("apex-overlay: this plugin host cannot register the Douyin tools")
        return False
    from tools.registry import no_cache_check_fn

    listed = no_cache_check_fn(available)
    for schema, handler in TOOLS:
        ctx.register_tool(name=schema["name"], toolset=TOOLSET, schema=schema, handler=handler,
                          check_fn=listed, description=schema["description"], emoji="🎵")
    return True
