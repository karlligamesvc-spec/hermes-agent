"""hc-1329: the assistant reads the user's own Douyin account on APEX Desktop (apex_overlay/douyin_read.py).

A local fake stands in for the Scheduler's ``/tools/v1/check`` and a small script for douyin-open-cli
(it records each run and answers from a file); nothing here reaches Douyin. Pinned:

1. The answer is read with this assistant's own key and the Desktop's version and platform, kept for a
   minute, and is no when it cannot be read, when its shape is off, with the switch off and signed out.
2. The three tools are registered only with the switch on, and listed only while the answer is yes.
3. The CLI and the login live under the Hermes root that every assistant shares; each run gets only its
   own six variables, holds the account's lock, and keeps the account's folders private.
4. What the model reads: rows and paging, the text of an own video, and a plain status for every way a
   read can fail, never Douyin's share-link ids or request details.
5. Never in the cloud: nothing the cloud image is built from fetches Douyin's CLI or sets the switch.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import textwrap
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

from apex_overlay import douyin_read

APEX_KEY = "apex-agent-key-SECRET"
VERSION = "1.0.12"
ACCOUNT = "0123456789abcdef0123456789abcdef"
# The shape the Scheduler sends: a version and checksums, never an address (Desktop fixes Douyin's host).
OPEN = {"enabled": True, "cli": {"version": VERSION, "sha256": "0" * 64, "size": 1, "executable_sha256": "1" * 64,
                                 "executable_size": 2}, "account": ACCOUNT}
CLOSED = {"enabled": False, "cli": None, "account": None}
ALLOWED_ENV = {"PATH", "LANG", "HOME", "TMPDIR", "DOUYIN_OPEN_CLI_CONFIG_DIR", "DOUYIN_OPEN_CLI_AUTH_DIR"}

# The stand-in CLI: records what it was given and answers from replies.json beside it.
STAND_IN = r'''
import json, os, sys
here = os.path.dirname(os.path.abspath(sys.argv[0]))
folder = os.path.dirname(os.environ["HOME"])
call = {"args": sys.argv[1:], "env": dict(os.environ), "cwd": os.getcwd(),
        "locked": os.path.exists(os.path.join(folder, "run.lock")),
        "modes": {n: oct(os.stat(os.path.join(folder, n)).st_mode & 0o777)
                  for n in ("home", "tmp", "config", "auth")}}
with open(os.path.join(here, "calls.jsonl"), "a", encoding="utf-8") as handle:
    handle.write(json.dumps(call) + "\n")
with open(os.path.join(here, "replies.json"), encoding="utf-8") as handle:
    reply = json.load(handle).get(" ".join(sys.argv[1:3]))
print(reply if isinstance(reply, str) else json.dumps(reply))
'''


def record(video_id, owner="me", *, title="", caption="", nick=""):
    return {
        "ItemInfo": {
            "BaseInfo": {"Id": video_id, "ItemTitle": title, "Caption": caption, "CreateTime": 1733400000,
                         "OpenUserId": owner},
            "StatisticsInfo": {"DiggCountI64": 10, "CommentCountI64": 2, "ShareCountI64": 3, "CollectCount": 4},
            "ShareInfo": {"Url": f"https://www.iesdouyin.com/share/video/{video_id}/?did=11&iid=22&u_code=33"},
        },
        "RelatedUserInfo": {"k": {"BaseInfo": {"OpenId": owner, "Nickname": nick}}},
    }


def page(list_key, records, *, has_more=False, cursor=0):
    return {"ok": True, "data": {"err_no": 0, "data": {list_key: records, "HasMore": has_more, "Cursor": cursor}}}


def refused(err_no):
    return {"ok": False, "data": {"err_no": err_no, "err_msg": "m"},
            "error": {"code": "API_ERROR", "details": {"url": "https://open.douyin.com/x?device_id=99"}}}


class FakeScheduler:
    """``/tools/v1/check`` with this account's ``douyin`` answer."""

    def __init__(self):
        self.block = dict(OPEN)
        self.status = 200
        self.body: bytes | None = None
        self.checks: list[dict] = []
        fake = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                fake.checks.append(dict(self.headers))
                body = fake.body if fake.body is not None else json.dumps({"ok": True, "douyin": fake.block}).encode()
                self.send_response(fake.status if self.path == douyin_read.CHECK_PATH else 404)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, format, *args):
                return

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.base = f"http://127.0.0.1:{self.server.server_address[1]}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def stop(self):
        self.server.shutdown()
        self.server.server_close()


class World:
    def __init__(self, scheduler: FakeScheduler, root):
        self.scheduler = scheduler
        self.root = root
        self.cli = root / "apex" / "douyin" / "cli" / VERSION / "douyin-open-cli"
        self.folder = root / "apex" / "douyin" / "accounts" / ACCOUNT

    def install(self):
        self.cli.parent.mkdir(parents=True, exist_ok=True)
        self.cli.write_text(f"#!{sys.executable}\n" + STAND_IN, encoding="utf-8")
        self.cli.chmod(0o755)
        self.answer({})

    def answer(self, replies: dict):
        (self.cli.parent / "replies.json").write_text(json.dumps(replies), encoding="utf-8")

    def calls(self) -> list[dict]:
        log = self.cli.parent / "calls.jsonl"
        if not log.exists():
            return []
        return [json.loads(line) for line in log.read_text(encoding="utf-8").splitlines()]


@pytest.fixture
def world(tmp_path, monkeypatch):
    root = tmp_path / "apexnodes"
    root.mkdir()
    monkeypatch.setenv("HERMES_HOME", str(root))
    for name in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("NO_PROXY", "127.0.0.1,localhost")
    scheduler = FakeScheduler()
    monkeypatch.setenv(douyin_read.SWITCH_ENV, "1")
    monkeypatch.setenv(douyin_read.KEY_ENV, APEX_KEY)
    monkeypatch.setenv(douyin_read.BASE_ENV, scheduler.base)
    monkeypatch.setenv("APEX_DESKTOP_VERSION", "0.18.5")
    monkeypatch.setenv("APEX_DESKTOP_PLATFORM", "mac-arm64")
    monkeypatch.setattr(douyin_read, "_answers", {})
    found = World(scheduler, root)
    found.install()
    yield found
    scheduler.stop()


@pytest.fixture
def clock(monkeypatch):
    now = [1000.0]
    monkeypatch.setattr(douyin_read, "_now", lambda: now[0])
    return now


def result(handler, args) -> dict:
    return json.loads(handler(args))


class Recorder:
    def __init__(self):
        self.tools: dict[str, dict] = {}

    def register_tool(self, **kwargs):
        self.tools[kwargs["name"]] = kwargs


# ---------------------------------------------------------------------------
# 1. The answer
# ---------------------------------------------------------------------------


def test_the_answer_is_asked_with_this_assistants_key_and_desktop_and_kept_for_a_minute(world, clock):
    assert douyin_read.answer() == douyin_read.Answer(True, VERSION, ACCOUNT)
    assert douyin_read.answer().enabled is True
    (asked,) = world.scheduler.checks
    assert asked["Authorization"] == f"Bearer {APEX_KEY}"
    assert (asked["X-Apex-Desktop-Version"], asked["X-Apex-Desktop-Platform"]) == ("0.18.5", "mac-arm64")
    world.scheduler.block = dict(CLOSED)
    clock[0] += douyin_read.ANSWER_TTL_SECONDS - 1
    assert douyin_read.answer().enabled is True
    clock[0] += 2
    assert douyin_read.answer() == douyin_read.CLOSED
    assert len(world.scheduler.checks) == 2


@pytest.mark.parametrize(("status", "body"), [
    pytest.param(500, None, id="server-error"),
    pytest.param(200, b"not json", id="not-json"),
    pytest.param(200, json.dumps({"ok": True}).encode(), id="a-scheduler-without-the-answer"),
    pytest.param(200, json.dumps({"douyin": {**OPEN, "enabled": "yes"}}).encode(), id="not-a-plain-true"),
    pytest.param(200, json.dumps({"douyin": {**OPEN, "cli": {"version": "../../x"}}}).encode(), id="odd-version"),
    pytest.param(200, json.dumps({"douyin": {**OPEN, "cli": None}}).encode(), id="no-cli"),
    pytest.param(200, json.dumps({"douyin": {**OPEN, "account": "../" + ACCOUNT}}).encode(), id="odd-folder"),
    pytest.param(200, json.dumps({"douyin": {**OPEN, "account": ACCOUNT.upper()}}).encode(), id="not-lower-hex"),
])
def test_an_unreadable_or_odd_answer_counts_as_no(world, status, body):
    world.scheduler.status, world.scheduler.body = status, body
    assert douyin_read.answer() == douyin_read.CLOSED


@pytest.mark.parametrize("unset", [douyin_read.SWITCH_ENV, douyin_read.KEY_ENV, douyin_read.BASE_ENV])
def test_nothing_is_asked_with_the_switch_off_or_signed_out(world, monkeypatch, unset):
    monkeypatch.delenv(unset)
    assert douyin_read.answer() == douyin_read.CLOSED
    assert world.scheduler.checks == []


# ---------------------------------------------------------------------------
# 2. The tools
# ---------------------------------------------------------------------------


def test_with_the_switch_off_no_tool_is_registered(monkeypatch):
    monkeypatch.delenv(douyin_read.SWITCH_ENV, raising=False)
    recorder = Recorder()
    assert douyin_read.apply(recorder) is True
    assert recorder.tools == {}


def test_the_three_tools_are_listed_only_while_the_account_is_open(world, clock):
    recorder = Recorder()
    assert douyin_read.apply(recorder) is True
    assert sorted(recorder.tools) == sorted([douyin_read.WORKS_TOOL, douyin_read.FAVORITES_TOOL,
                                             douyin_read.TEXT_TOOL])
    assert {tool["toolset"] for tool in recorder.tools.values()} == {douyin_read.TOOLSET}
    listed = recorder.tools[douyin_read.WORKS_TOOL]["check_fn"]
    assert listed() is True
    world.scheduler.block = dict(CLOSED)
    clock[0] += douyin_read.ANSWER_TTL_SECONDS + 1
    assert listed() is False


def test_a_host_that_cannot_register_tools_is_reported(monkeypatch):
    class NoTools:
        pass

    monkeypatch.setenv(douyin_read.SWITCH_ENV, "1")
    assert douyin_read.apply(NoTools()) is False


def test_a_closed_account_never_runs_the_cli(world):
    world.scheduler.block = dict(CLOSED)
    assert result(douyin_read.handle_works, {})["code"] == "CLOSED"
    assert world.calls() == []


# ---------------------------------------------------------------------------
# 3. Where the CLI runs, and with what
# ---------------------------------------------------------------------------


def test_every_assistant_uses_the_one_folder_under_the_root(tmp_path, monkeypatch):
    """Desktop's assistants are profiles under the root; its main process installs and logs in at the root."""
    root = tmp_path / "apexnodes"
    (root / "profiles" / "apex-bot-2").mkdir(parents=True)
    (root / "config.yaml").write_text("{}\n", encoding="utf-8")
    monkeypatch.setenv("HERMES_HOME", str(root / "profiles" / "apex-bot-2"))
    assert douyin_read.douyin_root() == root / "apex" / "douyin"
    paths = douyin_read.CliPaths.for_answer(douyin_read.Answer(True, VERSION, ACCOUNT))
    assert paths.binary == root / "apex" / "douyin" / "cli" / VERSION / "douyin-open-cli"
    assert paths.folder == root / "apex" / "douyin" / "accounts" / ACCOUNT


def test_the_cli_gets_only_its_own_environment(world, monkeypatch):
    monkeypatch.setenv("APEX_RELAY_KEY", "sk-must-not-leak")
    monkeypatch.setenv("HTTPS_PROXY", "http://user:pw@proxy.example:1")
    world.answer({"video list": page("AwemeList", [])})
    assert result(douyin_read.handle_works, {})["status"] == "ok"
    (call,) = world.calls()
    assert set(douyin_read.CliPaths.for_answer(douyin_read.answer()).env()) == ALLOWED_ENV
    # Added inside the stand-in, not passed to it: macOS adds the first itself; this test suite's child fence the second
    # (tests/_fixtures/child_lazy_install_fence.py); the stand-in's own Python the third (PEP 538) on a machine without
    # the zh_CN.UTF-8 locale, as on the Linux CI runners. Its value says it came from there and not from the engine.
    added_inside = {"__CF_USER_TEXT_ENCODING", "HERMES_DISABLE_LAZY_INSTALLS", "LC_CTYPE"}
    assert set(call["env"]) - added_inside == ALLOWED_ENV
    assert call["env"].get("LC_CTYPE", "C.UTF-8") in {"C.UTF-8", "C.utf8", "UTF-8"}
    assert "sk-must-not-leak" not in json.dumps(call) and "proxy.example" not in json.dumps(call)
    assert call["env"]["PATH"] == "/usr/bin:/bin:/usr/sbin:/sbin"
    assert call["env"]["HOME"] == str(world.folder / "home")
    assert call["env"]["DOUYIN_OPEN_CLI_AUTH_DIR"] == str(world.folder / "auth")
    assert os.path.realpath(call["cwd"]) == os.path.realpath(world.folder / "home")


def test_each_run_holds_the_account_lock_and_keeps_its_folders_private(world):
    world.answer({"video list": page("AwemeList", [])})
    result(douyin_read.handle_works, {})
    (call,) = world.calls()
    assert call["locked"] is True
    assert set(call["modes"].values()) == {"0o700"}
    assert not (world.folder / douyin_read.LOCK_NAME).exists()


def test_a_run_waits_for_the_one_holding_the_lock_and_gives_up_busy(world, monkeypatch):
    monkeypatch.setattr(douyin_read, "LOCK_WAIT_SECONDS", 0.3)
    world.folder.mkdir(parents=True)
    (world.folder / douyin_read.LOCK_NAME).write_text("1\n", encoding="utf-8")
    found = result(douyin_read.handle_works, {})
    assert (found["status"], found["code"]) == ("error", "BUSY")
    assert world.calls() == []
    assert (world.folder / douyin_read.LOCK_NAME).exists()  # the holder's, left alone


def test_a_lock_left_by_a_run_that_died_is_taken_over(world):
    world.answer({"video list": page("AwemeList", [])})
    world.folder.mkdir(parents=True)
    lock = world.folder / douyin_read.LOCK_NAME
    lock.write_text("1\n", encoding="utf-8")
    old = time.time() - douyin_read.LOCK_STALE_SECONDS - 5
    os.utime(lock, (old, old))
    assert result(douyin_read.handle_works, {})["status"] == "ok"
    assert len(world.calls()) == 1


@pytest.mark.parametrize(("body", "timeout", "code"), [
    ("print('not json')", 60, "NOT_JSON"),
    ("print('[1, 2]')", 60, "NOT_JSON"),
    ("import time; time.sleep(5)", 0.5, "TIMEOUT"),
])
def test_odd_runs_come_back_shaped_like_failures(tmp_path, body, timeout, code):
    script = tmp_path / "douyin-open-cli"
    script.write_text(f"#!{sys.executable}\n" + textwrap.dedent(body), encoding="utf-8")
    script.chmod(0o755)
    paths = douyin_read.CliPaths(binary=script, folder=tmp_path / "account")
    assert douyin_read.run_cli(paths, ["auth", "status"], timeout=timeout) == {"ok": False, "error": {"code": code}}


def test_without_the_cli_installed_it_reads_as_not_connected(world):
    world.cli.unlink()
    found = result(douyin_read.handle_works, {})
    assert found["status"] == "not_connected"
    assert "去连接" in found["note"] and "密码" in found["note"]


# ---------------------------------------------------------------------------
# 4. What the model reads
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(("args", "expected"), [
    ({}, ["--count", "20"]),
    ({"count": 50}, ["--count", "30"]),
    ({"count": 0}, ["--count", "1"]),
    ({"count": "5"}, ["--count", "5"]),
    ({"count": True}, ["--count", "20"]),
    ({"count": 2.5}, ["--count", "20"]),
    ({"cursor": 1733399999000}, ["--count", "20", "--max-time", "1733399999000"]),
    ({"cursor": "1733"}, ["--count", "20", "--max-time", "1733"]),
    ({"cursor": -5}, ["--count", "20"]),
    ({"cursor": "１７３３"}, ["--count", "20"]),
    ({"cursor": "17; rm -rf /"}, ["--count", "20"]),
])
def test_count_and_cursor_become_the_clis_flags(args, expected):
    assert douyin_read.list_args(("video", "list"), args) == ["video", "list", *expected]


def test_works_come_back_as_rows_with_the_next_page(world):
    world.answer({"video list": page("AwemeList", [record(7001, title="早八", caption="正文")],
                                     has_more=True, cursor=1733399999000)})
    found = result(douyin_read.handle_works, {"count": 1})
    assert world.calls()[0]["args"] == ["video", "list", "--count", "1"]
    (row,) = found["videos"]
    assert row == {"id": "7001", "published": time.strftime("%Y-%m-%d %H:%M", time.localtime(1733400000)),
                   "title": "早八", "caption": "正文", "likes": 10, "comments": 2, "shares": 3, "collects": 4,
                   "link": "https://www.douyin.com/video/7001"}
    assert (found["status"], found["kind"], found["has_more"], found["cursor"]) == ("ok", "works", True, 1733399999000)
    assert found["read_on"] == time.strftime("%Y-%m-%d")
    assert "从用户连接的抖音账号读到的" in found["note"] and "cursor" in found["note"]


def test_favorites_name_each_videos_author(world):
    world.answer({"user favorites": page("Items", [record(9, "someone", nick="阿木")])})
    found = result(douyin_read.handle_favorites, {"cursor": 5})
    assert world.calls()[0]["args"] == ["user", "favorites", "--count", "20", "--max-time", "5"]
    (row,) = found["videos"]
    assert (row["author"], row["title"], found["kind"], found["cursor"]) == ("阿木", "", "favorites", None)
    assert "最后一页" in found["note"]


def test_the_text_of_an_own_video_comes_without_its_frame_links(world):
    world.answer({"video text": {"ok": True, "data": {"err_no": 0, "data": {
        "high_quality_text": "画面：窗边\nhttps://p9.example/a.jpg\n口播：大家好"}}}})
    found = result(douyin_read.handle_text, {"video_id": "7001"})
    assert world.calls()[0]["args"] == ["video", "text", "--video-id", "7001"]
    assert (found["status"], found["video_id"], found["text"]) == ("ok", "7001", "画面：窗边\n口播：大家好")
    assert found["links_dropped"] == 1 and "https://" not in json.dumps(found, ensure_ascii=False)


def test_a_long_text_is_cut_and_says_how_long_it_was(world):
    world.answer({"video text": {"ok": True, "data": {"err_no": 0, "data": {
        "high_quality_text": "字" * (douyin_read.TEXT_LIMIT + 10)}}}})
    found = result(douyin_read.handle_text, {"video_id": "7001"})
    assert len(found["text"]) == douyin_read.TEXT_LIMIT and found["chars"] == douyin_read.TEXT_LIMIT + 10
    assert f"全文 {douyin_read.TEXT_LIMIT + 10} 字" in found["note"]


def test_a_video_without_text_says_there_is_none(world):
    world.answer({"video text": {"ok": True, "data": {"err_no": 0, "data": {"high_quality_text": ""}}}})
    found = result(douyin_read.handle_text, {"video_id": "7001"})
    assert (found["status"], found["text"]) == ("ok", "")
    assert "没有给出" in found["note"]


@pytest.mark.parametrize("video_id", ["", "abc", "7001; rm -rf /", "７００１", None, "-1", "1" * 25])
def test_only_an_id_of_digits_reaches_the_cli(world, video_id):
    found = result(douyin_read.handle_text, {"video_id": video_id})
    assert (found["status"], found["code"]) == ("error", "BAD_ID")
    assert world.calls() == []


@pytest.mark.parametrize(("reply", "status", "said"), [
    (refused(28001007), "refused", "计费"),
    (refused(28001056), "refused", "28001056"),
    ({"ok": False, "error": {"code": "AUTH_REQUIRED"}}, "not_connected", "去连接"),
    ({"ok": False, "error": {"code": "HTTP_ERROR"}}, "error", "不要编数据"),
])
def test_every_failure_comes_back_as_a_plain_status(world, reply, status, said):
    world.answer({"video text": reply})
    found = result(douyin_read.handle_text, {"video_id": "7001"})
    assert found["status"] == status and said in found["note"]
    assert "device_id" not in json.dumps(found)


def test_a_result_never_carries_the_share_links_device_ids(world):
    world.answer({"video list": page("AwemeList", [record(7001)])})
    text = douyin_read.handle_works({})
    assert "did=" not in text and "iid=" not in text and "u_code" not in text and "iesdouyin" not in text


# ---------------------------------------------------------------------------
# 5. Never in the cloud
# ---------------------------------------------------------------------------

REPO = Path(__file__).resolve().parents[2]


def _cloud_image_files() -> list[Path]:
    """What a cloud image is built from: every tracked Dockerfile, and the docker/ folder the root one copies in."""
    listed = subprocess.run(
        ["git", "ls-files", "-z", "--", "Dockerfile", "*.Dockerfile", "**/Dockerfile", "**/*.Dockerfile", "docker"],
        cwd=REPO, capture_output=True, check=True, stdin=subprocess.DEVNULL, timeout=60,
    ).stdout.decode()
    return [REPO / name for name in listed.split("\0") if name]


def _build_lines(path: Path) -> list[str]:
    """A build file's lines as Docker or the shell reads them: comment lines dropped, continuations joined."""
    lines, pending = [], ""
    for raw in path.read_text(encoding="utf-8", errors="replace").splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if line.endswith("\\"):
            pending += line[:-1] + " "
            continue
        lines.append(pending + line)
        pending = ""
    return lines + ([pending] if pending else [])


def test_the_cloud_image_neither_fetches_douyins_cli_nor_turns_its_tools_on():
    """The three tools register only with the switch (section 2); this pins that no cloud image sets it, and that
    no build step fetches Douyin's CLI: a cloud container never has either."""
    files = _cloud_image_files()
    assert REPO / "Dockerfile" in files and REPO / "docker/entrypoint.sh" in files
    found = [
        f"{path.relative_to(REPO)}: {line}"
        for path in files
        for line in _build_lines(path)
        if douyin_read.SWITCH_ENV in line or douyin_read.EXECUTABLE in line or "douyinpic.com" in line
    ]
    assert found == []
