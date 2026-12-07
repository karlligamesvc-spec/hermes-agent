"""hc-1321: a job made from one of APEX's templates sees its previous report, and a blank field means
what the form says.

``apex_overlay.apex_blueprint_fill`` wraps ``cron.blueprint_catalog.fill_blueprint`` (Desktop's
定时运行 form and ``/blueprint <key> field=value``) and ``hermes_cli.blueprint_cmd.build_blueprint_seed``
(``/blueprint <key>`` asking the agent). Every test that exercises it installs the seam through its
own ``apply()`` (the ``seam`` fixture), first checks that the module attribute really is the seam (the
landing assertion), and puts the original functions back afterwards. APEX's templates come from the
real plugin, loaded by the real plugin loader where a test goes through the engine's own entry points.
"""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path

import pytest

import cron.blueprint_catalog as catalog
import hermes_cli.web_routers.cron as rt_cron
from apex_overlay import apex_blueprint_fill
from hermes_cli import blueprint_cmd, web_models
from cron.blueprint_plugins import build_plugin_blueprint
from tests.apex_overlay.conftest import run_plugin_register_with_stubbed_seams

REPO = Path(__file__).resolve().parents[2]
PLUGIN_DIR = REPO / "plugins" / "apexnodes-automation-blueprints"
PLUGIN = apex_blueprint_fill.TEMPLATES_PLUGIN
PEERS = f"{PLUGIN}:peer-account-updates"
LINK = "https://v.douyin.com/aaa111/"


def _load_templates():
    spec = importlib.util.spec_from_file_location("hc1321_seam_templates", PLUGIN_DIR / "__init__.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


TEMPLATES = _load_templates()


def _apex(key: str, language: str = "zh"):
    """An APEX template as the engine builds it from the plugin's registration arguments."""
    [fields] = [dict(s) for s in TEMPLATES.blueprint_specs(language) if s["key"] == key]
    return build_plugin_blueprint(PLUGIN, fields.pop("key"), **fields)


@pytest.fixture()
def seam(monkeypatch):
    monkeypatch.setattr(catalog, "fill_blueprint", catalog.fill_blueprint)
    monkeypatch.setattr(blueprint_cmd, "build_blueprint_seed", blueprint_cmd.build_blueprint_seed)
    assert apex_blueprint_fill.apply() is True
    assert getattr(catalog.fill_blueprint, apex_blueprint_fill._MARK, False), "fill seam not installed"
    assert getattr(blueprint_cmd.build_blueprint_seed, apex_blueprint_fill._MARK, False), "seed seam not installed"


@pytest.fixture()
def home(tmp_path, monkeypatch):
    """An isolated default profile whose config enables APEX's templates, with a fresh plugin manager."""
    from hermes_cli import profiles
    from hermes_cli.plugins import _reset_plugin_managers_for_tests

    home = tmp_path / ".hermes"
    (home / "cron").mkdir(parents=True)
    config = {"model": "test-model", "plugins": {"enabled": [PLUGIN]}}
    (home / "config.yaml").write_text(json.dumps(config), encoding="utf-8")  # JSON is valid YAML
    monkeypatch.setenv("HERMES_HOME", str(home))
    monkeypatch.delenv("HERMES_LANGUAGE", raising=False)
    monkeypatch.setattr(profiles, "_get_default_hermes_home", lambda: home)
    monkeypatch.setattr(profiles, "_get_profiles_root", lambda: home / "profiles")
    _reset_plugin_managers_for_tests()
    yield home
    _reset_plugin_managers_for_tests()


def _jobs(home: Path) -> list[dict]:
    return json.loads((home / "cron" / "jobs.json").read_text(encoding="utf-8"))["jobs"]


def test_the_overlay_plugin_applies_the_seam():
    assert "apex_blueprint_fill" in run_plugin_register_with_stubbed_seams("hc1321_overlay_plugin")


def test_the_seam_and_the_plugin_name_the_same_plugin_and_tag():
    assert TEMPLATES.PLUGIN_NAME == PLUGIN
    assert TEMPLATES.CONTINUITY_TAG == apex_blueprint_fill.CONTINUITY_TAG
    assert f"name: {PLUGIN}\n" in (PLUGIN_DIR / "plugin.yaml").read_text(encoding="utf-8")


@pytest.mark.asyncio
async def test_a_job_made_in_desktop_from_an_apex_template_sees_its_previous_report(seam, home):
    created = await rt_cron.instantiate_blueprint(
        web_models.AutomationBlueprintInstantiate(blueprint=PEERS, values={"account_links": LINK, "deliver": "local"}),
        profile="default",
    )

    [job] = [j for j in _jobs(home) if j["id"] == created["id"]]
    assert job["context_from"] == ["self"]
    assert job["name"] == "对标账号更新提醒"
    assert job["schedule"]["expr"] == "0 20 * * *"  # the time field's default
    assert LINK in job["prompt"]


def test_slash_blueprint_with_values_makes_the_same_job(seam, home):
    result = blueprint_cmd.handle_blueprint_command(f"peer-account-updates account_links={LINK} time=07:30 deliver=local")

    [job] = _jobs(home)
    assert result.agent_seed is None and "对标账号更新提醒" in result.text
    assert job["context_from"] == ["self"]
    assert job["schedule"]["expr"] == "30 7 * * *"
    assert LINK in job["prompt"]


def test_slash_blueprint_without_values_asks_the_agent_for_continuity_for_apex_templates_only(seam, home):
    apex = blueprint_cmd.handle_blueprint_command("peer-account-updates")
    builtin = blueprint_cmd.handle_blueprint_command("morning-brief")

    assert apex.agent_seed.endswith("\n" + apex_blueprint_fill.SEED_CONTINUITY_LINE)
    assert apex_blueprint_fill.SEED_CONTINUITY_LINE not in builtin.agent_seed
    assert builtin.agent_seed == blueprint_cmd.build_blueprint_seed.__wrapped__(catalog.get_blueprint("morning-brief"))


def test_upstream_templates_and_other_plugins_templates_fill_exactly_as_before(seam):
    other = build_plugin_blueprint(
        "someone-else", "watch", title="Watch", description="d", schedule_template="0 9 * * *",
        prompt_template="Check {target} ({note}).", tags=("continuity",),
        slots=[
            {"name": "target", "type": "text", "label": "Target"},
            {"name": "note", "type": "text", "label": "Note", "optional": True, "default": "none"},
        ],
    )
    original = catalog.fill_blueprint.__wrapped__

    for blueprint, values in [(catalog.get_blueprint("morning-brief"), {}), (other, {"target": "x", "note": "y"})]:
        assert catalog.fill_blueprint(blueprint, values) == original(blueprint, values)
        assert "context_from" not in catalog.fill_blueprint(blueprint, values)
    # Another plugin's blank optional field fails as upstream fails it: the fix is APEX's own.
    with pytest.raises(catalog.BlueprintFillError):
        catalog.fill_blueprint(other, {"target": "x", "note": ""})


@pytest.mark.parametrize("language", ["zh", "en"])
@pytest.mark.parametrize("cleared", ["", "   "])
def test_a_cleared_optional_field_means_its_default(seam, language, cleared):
    topics = _apex("daily-topic-ideas", language)
    [positioning] = [s for s in topics.slots if s.name == "positioning"]

    spec = catalog.fill_blueprint(topics, {"niche": "家居好物", "positioning": cleared})

    assert positioning.default in spec["prompt"]
    assert "真人出镜" in catalog.fill_blueprint(topics, {"niche": "家居好物", "positioning": "真人出镜"})["prompt"]
    if cleared == "":
        # What the form got before the seam: the whole form refused.
        with pytest.raises(catalog.BlueprintFillError):
            catalog.fill_blueprint.__wrapped__(topics, {"niche": "家居好物", "positioning": cleared})


@pytest.mark.parametrize("key, field", [("peer-account-updates", "account_links"), ("weekly-data-review", "account_link")])
def test_a_required_field_of_spaces_is_missing(seam, key, field):
    with pytest.raises(catalog.BlueprintFillError, match=field):
        catalog.fill_blueprint(_apex(key), {field: " \n "})
    # Upstream would have stored a job with nothing to watch.
    assert catalog.fill_blueprint.__wrapped__(_apex(key), {field: " \n "})["prompt"]


@pytest.fixture()
def cron_env(tmp_path, monkeypatch):
    """The scheduler's view: a temp job store and run archive (as tests/cron's context_from tests)."""
    import cron.jobs as jobs_mod

    hermes_home = tmp_path / ".hermes"
    (hermes_home / "cron" / "output").mkdir(parents=True)
    monkeypatch.setenv("HERMES_HOME", str(hermes_home))
    monkeypatch.setattr(jobs_mod, "HERMES_DIR", hermes_home)
    monkeypatch.setattr(jobs_mod, "CRON_DIR", hermes_home / "cron")
    monkeypatch.setattr(jobs_mod, "JOBS_FILE", hermes_home / "cron" / "jobs.json")
    monkeypatch.setattr(jobs_mod, "OUTPUT_DIR", hermes_home / "cron" / "output")
    return hermes_home


def _archive(job_id: str, answer: str) -> None:
    from cron.jobs import OUTPUT_DIR

    (OUTPUT_DIR / job_id).mkdir(parents=True, exist_ok=True)
    (OUTPUT_DIR / job_id / "2026-12-04_20-00-00.md").write_text(
        f"# Cron Job: 对标账号更新提醒\n\n## Prompt\n\n检查对标账号\n\n## Response\n\n{answer}\n", encoding="utf-8"
    )


def test_each_run_starts_from_the_previous_report(seam, cron_env):
    from cron.jobs import create_job
    from cron.scheduler import _build_job_prompt

    record = "- 《小户型收纳 3 步》，12-04 18:30 发布，点赞 1.2 万，评论 860\n本次检查时间：2026-12-04 20:00"
    values = {"account_links": LINK, "deliver": "local"}
    with_seam = create_job(**catalog.fill_blueprint(_apex("peer-account-updates"), values))
    without = create_job(**catalog.fill_blueprint.__wrapped__(_apex("peer-account-updates"), values))
    for job in (with_seam, without):
        _archive(job["id"], record)

    assert record in _build_job_prompt(with_seam)
    assert record not in _build_job_prompt(without)  # the same job without the seam: every run is the first


def test_apply_twice_wraps_once(seam):
    assert apex_blueprint_fill.apply() is True
    assert not getattr(catalog.fill_blueprint.__wrapped__, apex_blueprint_fill._MARK, False)
    assert not getattr(blueprint_cmd.build_blueprint_seed.__wrapped__, apex_blueprint_fill._MARK, False)
