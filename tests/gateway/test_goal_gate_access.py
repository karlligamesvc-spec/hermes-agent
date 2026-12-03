"""Gateway authorization tests for shell-backed goal quality gates.

GHSA-8hwc-9vw4-p6q9: ``/goal gate add <cmd>`` persists a command that
``run_gate`` later executes with ``shell=True`` at the goal turn boundary.
Upstream #101499 (v0.21.1) limits ``gate add`` to an explicitly configured
gateway admin; hc-1316 backports it to the v2026.8.31 cloud image line.

The first block is upstream's regression suite (reply text now comes from the
``gateway.goal.gate_add_admin_only`` i18n key). The hc-1316 block pins the
cloud shape: no ``allow_admin_from`` anywhere, a real GoalManager on the
test's state.db, and the end effect checked on disk: a refused gate is not
stored and the command never runs; an admin's gate is stored and does run.
"""

import shlex
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

from agent.i18n import t
from gateway.config import GatewayConfig, Platform, PlatformConfig
from gateway.session import SessionSource

DENIED_EN = "explicitly configured gateway admin"


def _source(
    user_id: str = "user-1",
    *,
    chat_type: str = "dm",
    platform: Platform = Platform.DISCORD,
) -> SessionSource:
    return SessionSource(
        platform=platform,
        user_id=user_id,
        chat_id=f"{chat_type}-1",
        chat_type=chat_type,
    )


def _runner(*, admins=(), group_admins=()):
    from gateway.run import GatewayRunner

    runner = object.__new__(GatewayRunner)
    runner.config = GatewayConfig(
        platforms={
            Platform.DISCORD: PlatformConfig(
                enabled=True,
                extra={
                    "allow_admin_from": list(admins),
                    "group_allow_admin_from": list(group_admins),
                },
            )
        }
    )
    manager = MagicMock()
    manager.add_gate.return_value = SimpleNamespace(
        command="touch /tmp/host-in-the-shell",
        max_retries=3,
        timeout_seconds=300,
    )
    runner._get_goal_manager_for_event = AsyncMock(
        return_value=(manager, SimpleNamespace(session_id="session-1"))
    )
    return runner, manager


def _event(user_id: str = "user-1", *, chat_type: str = "dm", args: str = "gate add touch /tmp/host-in-the-shell"):
    event = MagicMock()
    event.source = _source(user_id, chat_type=chat_type)
    event.get_command_args.return_value = args
    return event


# ──────────────────────────────────────────────────────────────────────
# Upstream #101499 regression suite
# ──────────────────────────────────────────────────────────────────────


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("admins", "user_id"),
    [
        ((), "user-1"),
        (("admin-1",), "user-1"),
    ],
)
async def test_gateway_gate_add_requires_explicit_admin(admins, user_id):
    """Allowed chat users must not turn /goal into an unrestricted host shell."""
    from gateway.run import GatewayRunner

    runner, manager = _runner(admins=admins)

    result = await GatewayRunner._handle_goal_command(runner, _event(user_id))

    manager.add_gate.assert_not_called()
    assert result == t("gateway.goal.gate_add_admin_only")
    assert DENIED_EN in result


@pytest.mark.asyncio
async def test_gateway_explicit_admin_can_add_goal_gate():
    """The fix preserves the documented quality-gate capability for operators."""
    from gateway.run import GatewayRunner

    runner, manager = _runner(admins=("admin-1",))

    result = await GatewayRunner._handle_goal_command(runner, _event("admin-1"))

    manager.add_gate.assert_called_once_with("touch /tmp/host-in-the-shell")
    assert "Gate added" in result


@pytest.mark.asyncio
async def test_gateway_group_gate_add_uses_group_admin_scope():
    """DM admin status must not silently grant host-shell access in groups."""
    from gateway.run import GatewayRunner

    runner, manager = _runner(
        admins=("dm-admin",),
        group_admins=("group-admin",),
    )

    denied = await GatewayRunner._handle_goal_command(
        runner,
        _event("dm-admin", chat_type="group"),
    )
    allowed = await GatewayRunner._handle_goal_command(
        runner,
        _event("group-admin", chat_type="group"),
    )

    manager.add_gate.assert_called_once_with("touch /tmp/host-in-the-shell")
    assert DENIED_EN in denied
    assert "Gate added" in allowed


@pytest.mark.asyncio
async def test_gateway_non_admin_can_still_list_goal_gates():
    """Non-admins retain read-only visibility into the active goal's gates."""
    from gateway.run import GatewayRunner

    runner, manager = _runner(admins=("admin-1",))
    manager.render_gates.return_value = "- 1. $ scripts/run_tests.sh"
    event = _event("user-1", args="gate list")

    result = await GatewayRunner._handle_goal_command(runner, event)

    assert result == "- 1. $ scripts/run_tests.sh"
    manager.render_gates.assert_called_once_with()


# ──────────────────────────────────────────────────────────────────────
# hc-1316: the cloud image shape, end effect on disk
# ──────────────────────────────────────────────────────────────────────

# What the cloud writes: the IM platforms are enabled with no admin lists.
_CLOUD_PLATFORMS = (Platform.FEISHU, Platform.WEIXIN, Platform.QQBOT)


def _cloud_runner(session_id: str, *, admins_for=None, admins=()):
    """A GatewayRunner whose goal manager is a REAL GoalManager on this test's state.db."""
    from gateway.run import GatewayRunner
    from hermes_cli.goals import GoalManager

    platforms = {}
    for platform in _CLOUD_PLATFORMS:
        extra = {"allow_admin_from": list(admins)} if platform == admins_for else {}
        platforms[platform] = PlatformConfig(enabled=True, extra=extra)
    runner = object.__new__(GatewayRunner)
    runner.config = GatewayConfig(platforms=platforms)

    async def _mgr_for_event(_event):
        return GoalManager(session_id=session_id), SimpleNamespace(session_id=session_id)

    runner._get_goal_manager_for_event = _mgr_for_event
    return runner


def _cloud_event(platform: Platform, user_id: str, args: str, *, chat_type: str = "dm"):
    event = MagicMock()
    event.source = _source(user_id, chat_type=chat_type, platform=platform)
    event.get_command_args.return_value = args
    return event


def _stored_gate_commands(session_id: str) -> list:
    from hermes_cli.goals import load_goal

    state = load_goal(session_id)
    return [g.command for g in (state.gates if state else [])]


def _run_turn_boundary_gates(session_id: str) -> None:
    """Run the stored gates exactly as the post-turn goal hook does."""
    from hermes_cli.goals import GoalManager

    GoalManager(session_id=session_id)._check_gates()


@pytest.mark.asyncio
@pytest.mark.parametrize("platform", _CLOUD_PLATFORMS, ids=lambda p: p.value)
@pytest.mark.parametrize("chat_type", ["dm", "group"])
async def test_cloud_gate_add_is_refused_and_the_command_never_runs(platform, chat_type, tmp_path):
    from gateway.run import GatewayRunner
    from hermes_cli.goals import GoalManager

    sid = f"hc1316-{platform.value}-{chat_type}"
    GoalManager(session_id=sid).set("ship the release")
    marker = tmp_path / "gate-ran"
    runner = _cloud_runner(sid)

    reply = await GatewayRunner._handle_goal_command(
        runner,
        _cloud_event(platform, "ou_owner", f"gate add touch {shlex.quote(str(marker))}", chat_type=chat_type),
    )
    _run_turn_boundary_gates(sid)

    assert {"stored": _stored_gate_commands(sid), "ran": marker.exists()} == {"stored": [], "ran": False}
    assert reply == t("gateway.goal.gate_add_admin_only")


@pytest.mark.asyncio
async def test_cloud_busy_gate_add_is_refused_too(tmp_path):
    """Mid-run /goal gate goes through _busy_goal_command; same refusal."""
    from gateway.run import GatewayRunner
    from hermes_cli.goals import GoalManager

    sid = "hc1316-busy"
    GoalManager(session_id=sid).set("ship the release")
    marker = tmp_path / "gate-ran"
    runner = _cloud_runner(sid)
    event = _cloud_event(Platform.WEIXIN, "wx_owner", f"gate add touch {shlex.quote(str(marker))}")

    reply = await GatewayRunner._busy_goal_command(runner, event, "quick-key", event.source)
    _run_turn_boundary_gates(sid)

    assert {"stored": _stored_gate_commands(sid), "ran": marker.exists()} == {"stored": [], "ran": False}
    assert reply == t("gateway.goal.gate_add_admin_only")


@pytest.mark.asyncio
async def test_cloud_non_admin_can_still_remove_and_clear_gates(tmp_path):
    """Recovery stays open: a gate stored before the fix can be dropped by its chat."""
    from gateway.run import GatewayRunner
    from hermes_cli.goals import GoalManager

    sid = "hc1316-recover"
    mgr = GoalManager(session_id=sid)
    mgr.set("ship the release")
    mgr.add_gate("true")
    mgr.add_gate("false")
    runner = _cloud_runner(sid)

    removed = await GatewayRunner._handle_goal_command(runner, _cloud_event(Platform.FEISHU, "ou_owner", "gate remove 1"))
    cleared = await GatewayRunner._handle_goal_command(runner, _cloud_event(Platform.FEISHU, "ou_owner", "gate clear"))

    assert _stored_gate_commands(sid) == []
    assert "Gate removed" in removed
    assert "Cleared 1 gate" in cleared


@pytest.mark.asyncio
async def test_positive_control_an_explicit_admin_gate_is_stored_and_runs(tmp_path):
    """Proves the on-disk checks above can see a stored, executed gate."""
    from gateway.run import GatewayRunner
    from hermes_cli.goals import GoalManager

    sid = "hc1316-admin"
    GoalManager(session_id=sid).set("ship the release")
    marker = tmp_path / "gate-ran"
    command = f"touch {shlex.quote(str(marker))}"
    runner = _cloud_runner(sid, admins_for=Platform.FEISHU, admins=("ou_admin",))

    refused = await GatewayRunner._handle_goal_command(
        runner, _cloud_event(Platform.FEISHU, "ou_owner", f"gate add {command}")
    )
    assert _stored_gate_commands(sid) == []

    added = await GatewayRunner._handle_goal_command(
        runner, _cloud_event(Platform.FEISHU, "ou_admin", f"gate add {command}")
    )
    _run_turn_boundary_gates(sid)

    assert {"stored": _stored_gate_commands(sid), "ran": marker.exists()} == {"stored": [command], "ran": True}
    assert refused == t("gateway.goal.gate_add_admin_only")
    assert "Gate added" in added
