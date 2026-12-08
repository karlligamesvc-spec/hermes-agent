"""``GatewayOwner.close`` leaves nothing running on its loop (hc-1337).

A session-open delivery whose gate a test never fired stayed pending on the owner's loop, kept alive
by ``gateway.session_open._PENDING``. It was destroyed only in interpreter finalization, where
logging "Task was destroyed but it is pending!" imports, and an import there can wait forever on
the import lock of a daemon thread frozen mid-import (tests/hermes_cli/test_cli_backtrack.py).
"""
import asyncio
import threading

from tests.fixtures.gateway_owner import GatewayOwner


def test_close_cancels_what_still_runs_on_its_loop_and_closes_the_loop(tmp_path, monkeypatch):
    owner = GatewayOwner(tmp_path, monkeypatch)
    waiting = threading.Event()

    async def waits_on_a_gate_nobody_fires():
        waiting.set()
        await asyncio.get_running_loop().create_future()

    pending = asyncio.run_coroutine_threadsafe(waits_on_a_gate_nobody_fires(), owner.loop)
    assert waiting.wait(5)  # landing: the task runs on the owner's loop before close()

    owner.close()

    assert pending.cancelled()
    assert owner.loop.is_closed()
