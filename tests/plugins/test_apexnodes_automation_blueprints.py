"""hc-1321: APEX's three automation templates (``plugins/apexnodes-automation-blueprints``).

Contracts:
* the real plugin loader registers exactly the three templates, keyed ``apexnodes-automation-blueprints:<key>``
  (the marker Desktop's product mode filters on), and only when ``plugins.enabled`` lists the plugin;
* they are Chinese unless the user's language is English, and the Chinese and English versions are the
  same templates (fields, schedules, skills, tags, prompt fields);
* every template fills into a job whose schedule the engine's own parser reads, whose prompt carries
  each field and passes the cron prompt scanner;
* the prompts name only tools the fork registers, and each ends by telling the model not to open the browser
  (Desktop shows its browser as a window on the user's screen), with no other mention of it; user-facing
  copy has no engine words;
* the plugin agrees with ``apps/desktop/shared/apex-automation-template-cases.json``, which Desktop's
  side checks too: the plugin name (the key namespace), the templates in the order the engine lists them,
  their fields, and which ones are multi-link ``*_links`` fields Desktop draws as text areas.
"""

from __future__ import annotations

import importlib.util
import json
import re
import string
from pathlib import Path

import pytest
import hermes_yaml as yaml

import hermes_cli.web_routers.cron as _rt_cron
from cron.blueprint_catalog import fill_blueprint
from cron.blueprint_plugins import build_plugin_blueprint
from cron.jobs import parse_schedule
from cron.prompt_scan import _scan_cron_prompt

REPO = Path(__file__).resolve().parents[2]
PLUGIN_DIR = REPO / "plugins" / "apexnodes-automation-blueprints"
CASES = json.loads((REPO / "apps" / "desktop" / "shared" / "apex-automation-template-cases.json").read_text("utf-8"))
PLUGIN = CASES["plugin"]
KEYS = tuple(t["key"] for t in CASES["templates"])
ZH_TITLES = [t["zh"] for t in CASES["templates"]]
EN_TITLES = [t["en"] for t in CASES["templates"]]
SAMPLE_VALUES = {
    "niche": "家居好物",
    "account_links": "https://v.douyin.com/aaa111/\nhttps://v.douyin.com/bbb222/",
    "account_link": "https://v.douyin.com/me333/",
}
CJK = re.compile(r"[一-鿿]")


def _load(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


TEMPLATES = _load("hc1321_apex_templates", PLUGIN_DIR / "__init__.py")


def _built(language: str, key: str):
    """The template as the engine builds it from the plugin's registration arguments."""
    [fields] = [dict(s) for s in TEMPLATES.blueprint_specs(language) if s["key"] == key]
    return build_plugin_blueprint(PLUGIN, fields.pop("key"), **fields)


def _placeholders(template: str) -> set[str]:
    return {name for _, name, _, _ in string.Formatter().parse(template) if name}


@pytest.fixture()
def home(tmp_path, monkeypatch):
    """An isolated default profile home, with a fresh plugin manager."""
    from hermes_cli import profiles
    from hermes_cli.plugins import _reset_plugin_managers_for_tests

    home = tmp_path / ".hermes"
    (home / "cron").mkdir(parents=True)
    monkeypatch.setenv("HERMES_HOME", str(home))
    monkeypatch.delenv("HERMES_LANGUAGE", raising=False)
    monkeypatch.setattr(profiles, "_get_default_hermes_home", lambda: home)
    monkeypatch.setattr(profiles, "_get_profiles_root", lambda: home / "profiles")
    _reset_plugin_managers_for_tests()
    yield home
    _reset_plugin_managers_for_tests()


def _write_config(home: Path, *, language: str | None = None, enabled: bool = True) -> None:
    config: dict = {"model": "test-model", "plugins": {"enabled": [PLUGIN] if enabled else []}}
    if language is not None:
        config["display"] = {"language": language}
    (home / "config.yaml").write_text(json.dumps(config), encoding="utf-8")  # JSON is valid YAML


async def _apex_entries() -> dict:
    listed = await _rt_cron.list_cron_blueprints(profile="default")
    return {e["key"]: e for e in listed["blueprints"] if e["key"].startswith(f"{PLUGIN}:")}


@pytest.mark.asyncio
async def test_the_plugin_loader_registers_the_three_templates_under_the_apex_namespace(home):
    _write_config(home)

    entries = await _apex_entries()

    assert list(entries) == [f"{PLUGIN}:{key}" for key in KEYS]
    assert [e["title"] for e in entries.values()] == ZH_TITLES
    assert all(e["source"] == "plugin" and e["plugin"] == PLUGIN for e in entries.values())
    assert [[[f["name"], f["type"]] for f in e["fields"]] for e in entries.values()] == [
        t["fields"] for t in CASES["templates"]
    ]


@pytest.mark.asyncio
async def test_nothing_registers_while_plugins_enabled_does_not_list_the_plugin(home):
    _write_config(home, enabled=False)

    assert await _apex_entries() == {}


@pytest.mark.asyncio
async def test_an_english_user_gets_the_english_templates(home):
    _write_config(home, language="en")

    entries = await _apex_entries()

    assert [e["title"] for e in entries.values()] == EN_TITLES
    assert not CJK.search(json.dumps(list(entries.values()), ensure_ascii=False))


@pytest.mark.parametrize(
    "env, display, expected",
    [
        (None, None, "zh"),  # nothing set: the APEX default
        (None, "zh", "zh"),
        (None, "zh-hant", "zh"),
        (None, "ja", "zh"),
        (None, "en", "en"),
        (None, "en-US", "en"),
        ("en", "zh", "en"),  # HERMES_LANGUAGE wins over config.yaml
        ("zh", "en", "zh"),
    ],
)
def test_language_is_chinese_unless_the_user_reads_english(home, monkeypatch, env, display, expected):
    _write_config(home, language=display)
    if env:
        monkeypatch.setenv("HERMES_LANGUAGE", env)

    assert TEMPLATES.ui_language() == expected


def test_the_chinese_and_english_versions_are_the_same_templates():
    def shape(spec):
        return (
            spec["key"], spec["category"], spec["schedule_template"], tuple(spec.get("skills", ())),
            tuple(spec["tags"]), sorted(_placeholders(spec["prompt_template"])),
            [(s["name"], s["type"], s.get("optional", False), s.get("strict", True), len(s.get("options", ())))
             for s in spec["slots"]],
        )

    zh, en = TEMPLATES.blueprint_specs("zh"), TEMPLATES.blueprint_specs("en")
    assert [s["key"] for s in zh] == list(KEYS)
    assert [shape(s) for s in zh] == [shape(s) for s in en]
    for zh_spec, en_spec in zip(zh, en):
        assert CJK.search(zh_spec["title"]) and CJK.search(zh_spec["prompt_template"])
        assert not CJK.search(json.dumps(en_spec, ensure_ascii=False))
        for zh_slot, en_slot in zip(zh_spec["slots"], en_spec["slots"]):
            assert CJK.search(zh_slot["label"])
            if zh_slot["type"] == "time":
                assert zh_slot["default"] == en_slot["default"]
            if zh_slot["type"] == "enum" and zh_slot.get("strict", True):
                assert zh_slot["default"] in zh_slot["options"] and en_slot["default"] in en_slot["options"]


@pytest.mark.parametrize("language", ["zh", "en"])
@pytest.mark.parametrize(
    "key, default_cron, at_0730",
    [
        ("daily-topic-ideas", "0 9 * * *", "30 7 * * *"),
        ("peer-account-updates", "0 20 * * *", "30 7 * * *"),
        ("weekly-data-review", "0 10 * * 1", "30 7 * * 1"),
    ],
)
def test_each_template_fills_a_job_the_engine_can_schedule(language, key, default_cron, at_0730):
    blueprint = _built(language, key)
    values = {s.name: SAMPLE_VALUES[s.name] for s in blueprint.slots if s.name in SAMPLE_VALUES}

    spec = fill_blueprint(blueprint, values)

    assert parse_schedule(spec["schedule"]) == {"kind": "cron", "expr": default_cron, "display": default_cron}
    assert parse_schedule(fill_blueprint(blueprint, {**values, "time": "07:30"})["schedule"])["expr"] == at_0730
    assert spec["name"] == blueprint.title
    assert all(value in spec["prompt"] for value in values.values())
    assert spec["prompt"].endswith(getattr(TEMPLATES.NO_BROWSER_LINE, language))  # the stored job keeps it
    assert _scan_cron_prompt(spec["prompt"]) == ""
    assert "continuity" in blueprint.tags


def test_the_topic_template_loads_the_topic_research_skill_and_the_others_none():
    for language in ("zh", "en"):
        assert {s["key"]: tuple(s.get("skills", ())) for s in TEMPLATES.blueprint_specs(language)} == {
            "daily-topic-ideas": ("topic-research",), "peer-account-updates": (), "weekly-data-review": (),
        }


def _task(spec: dict, language: str) -> str:
    """A template's prompt without its closing no-browser line (which it must end with)."""
    line = "\n\n" + getattr(TEMPLATES.NO_BROWSER_LINE, language)
    assert spec["prompt_template"].endswith(line), (language, spec["key"])
    return spec["prompt_template"][: -len(line)]


def test_the_prompts_name_only_tools_the_fork_registers():
    from tools.browser_use_cli import BROWSER_EXEC_SCHEMA

    social = _load("hc1321_social_tools", REPO / "plugins" / "apexnodes-social-tools" / "__init__.py")
    registered = (
        set(social.SCHEMAS) | set(social.INSIGHT_SCHEMAS)
        | {social.CREATOR_TOP_POSTS_SCHEMA["name"], BROWSER_EXEC_SCHEMA["name"]}
    )
    tool_name = re.compile(r"\b(?:social_[a-z_]+|creator_top_posts|browser_exec)\b")
    named = {
        name
        for language in ("zh", "en")
        for spec in TEMPLATES.blueprint_specs(language)
        for name in tool_name.findall(_task(spec, language))
    }

    assert named == {"creator_top_posts", "social_keyword_insight", "social_search", "social_trending"}
    assert named <= registered
    # The closing line names the browser tool the way the fork registers it, so the model knows which one.
    for line in TEMPLATES.NO_BROWSER_LINE:
        assert tool_name.findall(line) == [BROWSER_EXEC_SCHEMA["name"]]


def test_every_prompt_ends_by_ruling_out_the_browser_and_mentions_it_nowhere_else():
    # APEX Desktop shows its browser as a window on the user's screen (browser.headed), so a scheduled run
    # that opens it pops a window up unasked; 每天 3 个选题 loads topic-research, whose SKILL.md suggests
    # browser_exec for reference pages.
    browser = re.compile(r"browser|浏览器", re.IGNORECASE)
    specs = [(language, spec) for language in ("zh", "en") for spec in TEMPLATES.blueprint_specs(language)]

    assert len(specs) == 6  # landing: three templates in two languages
    for language, spec in specs:
        assert browser.search(getattr(TEMPLATES.NO_BROWSER_LINE, language))
        assert not browser.search(_task(spec, language)), (language, spec["key"])


def test_user_facing_copy_has_no_engine_words():
    engine_words = re.compile(r"skill|blueprint|cron|hermes|gateway|slash|技能|蓝图|智能体", re.IGNORECASE)
    for language in ("zh", "en"):
        for spec in TEMPLATES.blueprint_specs(language):
            shown = [spec["title"], spec["description"]]
            for slot in spec["slots"]:
                shown += [slot["label"], slot.get("help", "")]
                if slot["type"] == "text" and isinstance(slot.get("default"), str):
                    shown.append(slot["default"])
            assert not [text for text in shown if engine_words.search(text)], spec["key"]


def test_a_time_field_gives_an_example_and_names_no_clock_format():
    # Desktop draws the field as a time picker in the system's clock format, which can read "08:00 PM";
    # a help line saying 24-hour under it contradicts what the user sees (hc-1321 screenshots).
    clock_format = re.compile(r"24|小时制|hour", re.IGNORECASE)
    time_slots = [
        (language, spec["key"], slot)
        for language in ("zh", "en")
        for spec in TEMPLATES.blueprint_specs(language)
        for slot in spec["slots"]
        if slot["type"] == "time"
    ]

    assert len(time_slots) == 6  # landing: three templates with a time of day, in two languages
    for language, key, slot in time_slots:
        assert slot["default"] in slot["help"], (language, key)
        assert not clock_format.search(slot["help"]), (language, key, slot["help"])


def test_the_multi_link_fields_are_the_ones_desktop_draws_as_text_areas():
    assert TEMPLATES.LINKS_FIELD_SUFFIX == CASES["links_field_suffix"]
    for language in ("zh", "en"):
        link_fields = [
            [slot["name"] for slot in spec["slots"]
             if slot["type"] == "text" and slot["name"].endswith(TEMPLATES.LINKS_FIELD_SUFFIX)]
            for spec in TEMPLATES.blueprint_specs(language)
        ]
        assert link_fields == [t["link_fields"] for t in CASES["templates"]]
        assert any(link_fields), "no template takes several links"


def test_the_manifest_name_is_the_namespace_and_the_desktop_example_enables_it():
    manifest = yaml.safe_load((PLUGIN_DIR / "plugin.yaml").read_text(encoding="utf-8"))
    example = yaml.safe_load((REPO / "cli-config.yaml.example").read_text(encoding="utf-8"))

    assert manifest["name"] == TEMPLATES.PLUGIN_NAME == PLUGIN
    assert PLUGIN in example["plugins"]["enabled"]
