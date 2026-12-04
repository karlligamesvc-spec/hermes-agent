"""ApexNodes hc-1321: Chinese recurrence words never become a schedule by themselves.

APEX Desktop's 定时执行 pill fires on Chinese phrases (``apps/desktop/src/store/suggestion-providers/
cron-zh.ts``) and only puts 「将此设置为定时任务:」 in front of the draft; after sending, the model turns
the words into a cron expression, an interval or a time. If it passed the words through instead, the
schedule parser refuses them and the cronjob tool creates no job, so nothing runs at a time nobody chose.
"""

from __future__ import annotations

import json

import pytest

from cron.jobs import load_jobs, parse_schedule
from tools import cronjob_tools

# What the pill fires on, as a model might wrongly hand it over.
PHRASES = ["每天", "每天早上9点", "天天", "每周一", "每个周末", "工作日", "每月1号", "每小时", "每隔2小时", "每10分钟"]


@pytest.fixture()
def job_store(tmp_path, monkeypatch):
    monkeypatch.setattr("cron.jobs.CRON_DIR", tmp_path / "cron")
    monkeypatch.setattr("cron.jobs.JOBS_FILE", tmp_path / "cron" / "jobs.json")
    monkeypatch.setattr("cron.jobs.OUTPUT_DIR", tmp_path / "cron" / "output")


@pytest.mark.parametrize("phrase", PHRASES)
def test_the_schedule_parser_refuses_chinese_words(phrase):
    with pytest.raises(ValueError):
        parse_schedule(phrase)


@pytest.mark.parametrize("phrase", PHRASES)
def test_the_cronjob_tool_creates_no_job_from_chinese_words(job_store, phrase):
    refused = json.loads(cronjob_tools.cronjob(action="create", prompt="给我 3 个选题", schedule=phrase, name="选题"))

    assert refused["success"] is False and "schedule" in refused["error"].lower()
    assert load_jobs() == []
    # The same call with a schedule the model built does create the job (this harness reaches create).
    created = json.loads(cronjob_tools.cronjob(action="create", prompt="给我 3 个选题", schedule="0 9 * * *", name="选题"))
    assert created["success"] is True
    assert [job["schedule"]["expr"] for job in load_jobs()] == ["0 9 * * *"]
