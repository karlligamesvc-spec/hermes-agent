"""hc-903 fence over v1.0.4's key-level config writers (hc-1400).

Upstream v1.0.1-v1.0.4 write config.yaml key by key (``ConfigStore.patch_keys`` / ``set_key``, and the
callers it took over: ``write_platform_config_field``, the plugin settings helper) through
``config_backend.write_changes``, not through ``save_config``. A Desktop request's write must still land
only while its receipt is current, be acknowledged only once it is on disk, and wait for the journal
before it takes a config lock (the dashboard's model routes take the journal, then
``CONFIG_MUTATION_LOCK``). The journal, receipts and YAML writers are real; nothing is served over HTTP.
"""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import contextlib

import pytest

AUTHORITY = "90300000-0000-4000-8000-000000000021"
OTHER_AUTHORITY = "90300000-0000-4000-8000-000000000022"
ORIGINAL = "model:\n  default: original\n  provider: custom\ndisplay:\n  skin: default\n"


@pytest.fixture
def home(tmp_path, monkeypatch):
    home = tmp_path / "home"
    home.mkdir()
    (home / "config.yaml").write_text(ORIGINAL, encoding="utf-8")
    monkeypatch.setenv("HERMES_HOME", str(home))
    return home.resolve()


@contextlib.contextmanager
def tagged(home, authority=AUTHORITY, revision=1):
    """Run as a Desktop request whose receipt was admitted (what the dashboard dependency does)."""
    from hermes_cli import web_model_mutations as mutations

    target = mutations.mutation_capabilities(None)["target_id"]
    receipt = mutations.MutationContext(home, authority, revision, target)
    mutations._admit(receipt)
    token = mutations._context.set(receipt)
    try:
        yield receipt
    finally:
        mutations._context.reset(token)


def _supersede(receipt):
    """A newer request from the same Desktop owner is admitted while this one is still working."""
    from hermes_cli import web_model_mutations as mutations

    mutations._admit(mutations.MutationContext(receipt.home, receipt.authority, receipt.revision + 1, receipt.target_id))


def _store_set_key():
    from hermes_cli.config_store import ConfigStore
    ConfigStore.active().set_key("display.skin", "late")


def _store_patch_keys():
    from hermes_cli.config_store import ConfigStore
    ConfigStore.active().patch_keys(set_keys={"display.skin": "late"}, unset_keys=("model.provider",))


def _backend_write_config_key():
    from hermes_cli.config import get_config_path
    from hermes_cli.config_backend import write_config_key
    write_config_key(get_config_path(), "display.skin", "late")


def _backend_write_changes():
    from hermes_cli.config import get_config_path
    from hermes_cli.config_backend import Changes, write_changes
    write_changes(get_config_path(), Changes(set={"display.skin": "late"}))


def _platform_field():
    from hermes_cli.config import write_platform_config_field
    write_platform_config_field("telegram", "enabled", True)


def _plugin_setting():
    from hermes_cli.plugins_cmd import _write_config_value
    _write_config_value("context", "engine", "late")


WRITERS = {
    "ConfigStore.set_key": _store_set_key,
    "ConfigStore.patch_keys": _store_patch_keys,
    "write_config_key": _backend_write_config_key,
    "write_changes": _backend_write_changes,
    "write_platform_config_field": _platform_field,
    "plugins_cmd._write_config_value": _plugin_setting,
}


@pytest.mark.parametrize("writer", WRITERS.values(), ids=WRITERS.keys())
def test_superseded_desktop_request_cannot_land_a_key_level_write(home, writer):
    from fastapi import HTTPException

    before = (home / "config.yaml").read_bytes()
    with tagged(home) as receipt:
        _supersede(receipt)
        with pytest.raises(HTTPException) as refused:
            writer()
    assert refused.value.status_code == 409
    assert refused.value.detail == {"code": "model_mutation_superseded"}
    assert (home / "config.yaml").read_bytes() == before


@pytest.mark.parametrize("writer", WRITERS.values(), ids=WRITERS.keys())
def test_key_level_write_is_acknowledged_only_once_written(home, writer):
    from hermes_cli import web_model_mutations as mutations

    before = (home / "config.yaml").read_bytes()
    with tagged(home) as receipt:
        assert mutations.model_mutation_ack() == {}
        writer()
        assert (home / "config.yaml").read_bytes() != before
        assert mutations.model_mutation_ack() == {
            "model_mutation": {"target_id": receipt.target_id, "revision": receipt.revision}}


def test_exclusive_create_is_fenced_too(home):
    from fastapi import HTTPException
    from hermes_cli import web_model_mutations as mutations
    from hermes_cli.config_backend import create_config_if_absent

    (home / "config.yaml").unlink()
    with tagged(home) as receipt:
        _supersede(receipt)
        with pytest.raises(HTTPException) as refused:
            create_config_if_absent(home / "config.yaml", {"display": {"skin": "late"}})
        assert refused.value.status_code == 409
        assert not (home / "config.yaml").exists()
    with tagged(home, revision=3) as receipt:
        assert create_config_if_absent(home / "config.yaml", {"display": {"skin": "late"}}) is True
        assert mutations.model_mutation_ack()["model_mutation"]["revision"] == 3


def test_key_level_write_waits_for_the_journal_before_any_config_lock(home, monkeypatch):
    """A Desktop model commit holds the journal and then takes CONFIG_MUTATION_LOCK. A tagged key write that
    arrives meanwhile must wait for the journal holding no config lock, or the commit waits on that lock for
    the journal's whole busy timeout while the key write waits on the commit's journal."""
    from hermes_cli import web_model_mutations as mutations
    from hermes_cli.config_backend import CONFIG_MUTATION_LOCK
    from hermes_cli.config_store import ConfigStore
    import threading

    target = mutations.mutation_capabilities(None)["target_id"]
    desktop = mutations.MutationContext(home, AUTHORITY, 1, target)
    side = mutations.MutationContext(home, OTHER_AUTHORITY, 1, target)
    mutations._admit(desktop)
    mutations._admit(side)
    journal_held, side_waiting = threading.Event(), threading.Event()
    original_journal = mutations._journal

    def journal(path):
        if mutations._context.get() is side:
            side_waiting.set()  # the key write is about to wait for the journal the commit holds
        return original_journal(path)

    monkeypatch.setattr(mutations, "_journal", journal)

    def commit():
        token = mutations._context.set(desktop)
        try:
            with mutations.model_mutation_commit():
                journal_held.set()
                assert side_waiting.wait(10), "key write never reached the journal"
                took = CONFIG_MUTATION_LOCK.acquire(timeout=5)
                if took:
                    CONFIG_MUTATION_LOCK.release()
                return took
        finally:
            mutations._context.reset(token)

    def key_write():
        token = mutations._context.set(side)
        try:
            ConfigStore.active().set_key("display.skin", "side")
        finally:
            mutations._context.reset(token)

    with ThreadPoolExecutor(max_workers=2) as pool:
        committed = pool.submit(commit)
        assert journal_held.wait(10)
        written = pool.submit(key_write)
        assert committed.result(timeout=30) is True, "the key write held CONFIG_MUTATION_LOCK while waiting for the journal"
        written.result(timeout=60)
    assert "skin: side" in (home / "config.yaml").read_text(encoding="utf-8")
