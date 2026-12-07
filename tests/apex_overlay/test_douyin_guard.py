"""hc-1329: the Douyin login kept on this computer stays out of the assistant's reach (apex_overlay/douyin_guard.py).

The file tools refuse to read the login folder, under the active home and under the root its assistants
share, and a terminal command that runs Douyin's CLI or names its folder asks first. Every test applies the
seam to private copies of the two upstream tables, so nothing leaks into later test files.
"""

from __future__ import annotations

import pytest

from agent import file_safety
from apex_overlay import douyin_guard
from approval.detection import patterns as detection

ACCOUNT = "0123456789abcdef0123456789abcdef"
ASKS = douyin_guard.COMMAND_DESCRIPTION


@pytest.fixture
def root(tmp_path, monkeypatch):
    root = tmp_path / "apexnodes"
    (root / "profiles" / "apex-bot-2").mkdir(parents=True)
    (root / "config.yaml").write_text("{}\n", encoding="utf-8")
    monkeypatch.setattr(file_safety, "_hermes_root_path", lambda: root)
    monkeypatch.setattr(file_safety, "_hermes_home_path", lambda: root / "profiles" / "apex-bot-2")
    monkeypatch.setattr(file_safety, "_READ_DENIED_DIRS", file_safety._READ_DENIED_DIRS)
    monkeypatch.setattr(detection, "DANGEROUS_PATTERNS_COMPILED", list(detection.DANGEROUS_PATTERNS_COMPILED))
    return root


@pytest.fixture
def guarded(root):
    assert douyin_guard.apply() is True
    return root


def _login_file(root):
    path = root / "apex" / "douyin" / "accounts" / ACCOUNT / "auth" / "credentials.json"
    path.parent.mkdir(parents=True)
    path.write_text("{}", encoding="utf-8")
    return path


def test_without_the_seam_the_file_tools_read_the_login(root):
    """The gap this seam closes."""
    assert file_safety.get_read_block_error(str(_login_file(root))) is None


def test_the_file_tools_refuse_the_login_and_its_folder(guarded):
    login = _login_file(guarded)
    assert "Douyin login directory" in file_safety.get_read_block_error(str(login))
    assert "Douyin login directory" in file_safety.get_read_block_error(str(login.parent.parent))


def test_the_profile_homes_own_copy_of_the_path_is_refused_too(guarded):
    login = guarded / "profiles" / "apex-bot-2" / "apex" / "douyin" / "accounts" / ACCOUNT / "auth" / "x.json"
    login.parent.mkdir(parents=True)
    login.write_text("{}", encoding="utf-8")
    assert file_safety.get_read_block_error(str(login)) is not None


@pytest.mark.parametrize("relative", [
    "apex/douyin/cli/1.0.12/douyin-open-cli",
    "apex/user-profile-prompt.md",
    "apex/douyin-notes.md",
])
def test_the_rest_of_the_apex_folder_stays_readable(guarded, relative):
    path = guarded / relative
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("x", encoding="utf-8")
    assert file_safety.get_read_block_error(str(path)) is None


def test_the_engine_alone_runs_the_cli_without_asking(root):
    assert detection.detect_dangerous_command("douyin-open-cli auth status") == (False, None, None)


@pytest.mark.parametrize("command", [
    "douyin-open-cli auth status",
    "/Users/me/.apexnodes/apex/douyin/cli/1.0.12/douyin-open-cli video list --count 30",
    f"cat ~/.apexnodes/apex/douyin/accounts/{ACCOUNT}/auth/credentials.json",
    "ls -la ~/.apexnodes/apex/douyin",
    "cd ~/.apexnodes && tar czf out.tgz apex/douyin/accounts",
    "DOUYIN-OPEN-CLI auth logout",
])
def test_commands_that_touch_the_cli_or_its_folder_ask(guarded, command):
    assert detection.detect_dangerous_command(command) == (True, ASKS, ASKS)


@pytest.mark.parametrize("command", [
    "echo 抖音",
    "grep -rn douyin notes.md",
    "ls ~/.apexnodes/apex",
    "cat ~/.apexnodes/apex/douyinx.md",
])
def test_other_commands_stay_unprompted(guarded, command):
    assert detection.detect_dangerous_command(command)[1] != ASKS


def test_apply_adds_each_guard_once(guarded):
    assert douyin_guard.apply() is True
    assert [entry[0] for entry in file_safety._READ_DENIED_DIRS].count(douyin_guard.DENIED_SUBDIR) == 1
    assert [description for _, description in detection.DANGEROUS_PATTERNS_COMPILED].count(ASKS) == 1
