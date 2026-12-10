"""ApexNodes hc-1370 入站账本: an IM message the platform already counts as delivered survives a restart.

What it fixes
=============
Feishu, Weixin and QQ Bot all treat a message as delivered the moment the adapter has it: the Feishu SDK
ACKs when its callback returns, Weixin advances the long-poll cursor right after dispatching the batch,
and QQ's gateway seq moves on receipt. From there until the turn writes its durable active-turn marker
(``GatewayRunner._mark_durable_active_turn``) the message lives only in memory: text-batch buffers, the
busy-session slot, a media download, Feishu's loop-down queue (dropped wholesale after 120 s). A process
exit in that window (deploy, restart, OOM) loses it silently, and no platform sends it again.

The rules (taken from deepseek-harness' experimental IM host: store first, done only when handled,
replay what is not):

* **Record before the platform's ACK.** Each adapter's receipt entry is called synchronously before the
  ACK goes out (Weixin ``_process_message_safe``, created before the cursor is saved; QQ ``_on_message``,
  created inside ``_dispatch_payload``; Feishu ``_on_message_event``, the SDK callback). The wrapper
  writes ``(platform, scope, message_id, raw payload)`` to ``<HERMES_HOME>/im_inbound_ledger.sqlite3``
  first. An id the ledger already holds is a platform re-delivery and is dropped (persistent dedup).
* **Done when its turn starts, or when it is explicitly finished.** A row is completed when the turn
  carrying it writes its active-turn marker (from then on a crash is the runner's resume work, which
  reports what was recovered and asks for the next step: a started turn is never redone here, so paid
  tools never run twice); when ``GatewayRunner._handle_message`` returns without leaving the message
  queued (slash commands, refusals, a steer into the running turn); when the adapter drops it before
  building an event (own message, policy, duplicate) or fails on it; and when the shutdown spool
  (``gateway.shutdown_flush``) wrote it, which then owns it. A turn that starts in a chat also closes
  that sender's older rows already handed to the pipeline there (a superseded busy-slot message).
* **Replay what never got that far.** After an adapter connects, its rows that are still pending, were
  received within :data:`REPLAY_MAX_AGE_SECONDS`, are not in flight in this process and were never
  replayed are fed back through the adapter's own processing, oldest first, one chat after another
  (Feishu's persistent seen-id entry is cleared first, or its 24 h dedup would refuse the replay). Each
  row is replayed at most once, so a message that crashes the gateway cannot crash it again.

Merges keep identity: a merged event carries every merged message's row (``absorb_turn_input`` is the
choke point every batch and busy-slot merge passes), and a rewritten copy is traced back through
``_rewritten_from``.

Switch: ``APEX_IM_INBOUND_LEDGER=1`` (default off). Off, every wrapper passes straight through.

Limits: an event built without the platform's ``message_id`` (Weixin sometimes omits it) is not recorded.
Rows are keyed by platform and message id; two accounts of one platform in one home sharing a message id
would share a row. A base-adapter drop after dispatch leaves the row pending, so a later restart within
the hour replays it once.
"""

from __future__ import annotations

import asyncio
import functools
import json
import logging
import os
import sqlite3
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Iterable, Optional

from apex_overlay import post_import

logger = logging.getLogger(__name__)

SWITCH_ENV = "APEX_IM_INBOUND_LEDGER"
LEDGER_FILE = "im_inbound_ledger.sqlite3"
REPLAY_MAX_AGE_SECONDS = 3600.0
KEEP_SECONDS = 86400.0

_MARK = "_apex_im_inbound_ledger"
_KEYS_ATTR = "_apex_inbound_keys"
_LEDGER_ATTR = "_apex_inbound_ledger"

_TARGET_REGISTRY_MODULE = "gateway.platform_registry"
_TARGET_REGISTRY_CLS = "PlatformRegistry"
_TARGET_FACTORY_METHOD = "create_adapter"
_TARGET_RUN_MODULE = "gateway.run"
_TARGET_RUNNER_CLS = "GatewayRunner"
_TARGET_RUNNER_METHODS = ("_handle_message", "_mark_durable_active_turn")
_TARGET_EVENT_MODULE = "gateway.platforms.event"
_TARGET_EVENT_CLS = "MessageEvent"
_TARGET_EVENT_METHOD = "absorb_turn_input"
_TARGET_FLUSH_MODULE = "gateway.shutdown_flush"
_TARGET_FLUSH_FUNCTIONS = ("flush_pending_to_file", "flush_overflow_to_file")


def enabled() -> bool:
    return os.getenv(SWITCH_ENV, "").strip().lower() in {"1", "true", "yes", "on"}


# ---------------------------------------------------------------------------------------------------------
# The ledger file
# ---------------------------------------------------------------------------------------------------------

class InboundLedger:
    """One SQLite file per HERMES_HOME. WAL with synchronous=NORMAL survives a process kill, the case this
    guards; every call takes the instance lock (Feishu records from the SDK's thread)."""

    def __init__(self, path: Path) -> None:
        self.path = Path(path)
        self._lock = threading.Lock()
        self.path.parent.mkdir(parents=True, exist_ok=True)
        # Created private first: SQLite gives the -wal and -shm files the database file's mode.
        os.close(os.open(self.path, os.O_RDWR | os.O_CREAT, 0o600))
        self._db = sqlite3.connect(str(self.path), timeout=5.0, isolation_level=None, check_same_thread=False)
        with self._lock:
            self._db.execute("PRAGMA journal_mode=WAL")
            self._db.execute("PRAGMA synchronous=NORMAL")
            self._db.execute(
                "CREATE TABLE IF NOT EXISTS inbound ("
                " seq INTEGER PRIMARY KEY AUTOINCREMENT, platform TEXT NOT NULL, scope TEXT NOT NULL,"
                " message_id TEXT NOT NULL, received_at REAL NOT NULL, payload TEXT NOT NULL,"
                " state TEXT NOT NULL DEFAULT 'pending', reason TEXT, attempts INTEGER NOT NULL DEFAULT 0,"
                " done_at REAL, UNIQUE(platform, message_id))")

    def record(self, platform: str, scope: str, message_id: str, payload: str, now: Optional[float] = None) -> Optional[int]:
        """The new row's seq, or None when the platform already delivered this message id."""
        with self._lock:
            cursor = self._db.execute(
                "INSERT OR IGNORE INTO inbound (platform, scope, message_id, received_at, payload)"
                " VALUES (?, ?, ?, ?, ?)", (platform, scope, message_id, time.time() if now is None else now, payload))
            return cursor.lastrowid if cursor.rowcount == 1 else None

    def complete(self, seqs: Iterable[int], reason: str) -> int:
        rows = [(reason, time.time(), seq) for seq in seqs]
        if not rows:
            return 0
        with self._lock:
            self._db.execute("BEGIN")
            try:
                changed = sum(self._db.execute(
                    "UPDATE inbound SET state = 'done', reason = ?, done_at = ? WHERE seq = ? AND state = 'pending'",
                    row).rowcount for row in rows)
                self._db.execute("COMMIT")
            except BaseException:
                self._db.execute("ROLLBACK")
                raise
        return changed

    def replayable(self, platform: str, scope: str, *, exclude: set[int], now: Optional[float] = None) -> list[tuple[int, str, str]]:
        """``(seq, message_id, payload)`` of this account's rows due for replay, oldest first. Pending rows
        older than :data:`REPLAY_MAX_AGE_SECONDS` are closed as ``expired``; finished rows older than
        :data:`KEEP_SECONDS` are deleted."""
        now = time.time() if now is None else now
        with self._lock:
            self._db.execute(
                "UPDATE inbound SET state = 'done', reason = 'expired', done_at = ?"
                " WHERE state = 'pending' AND received_at < ?", (now, now - REPLAY_MAX_AGE_SECONDS))
            self._db.execute("DELETE FROM inbound WHERE state = 'done' AND done_at < ?", (now - KEEP_SECONDS,))
            rows = self._db.execute(
                "SELECT seq, message_id, payload FROM inbound WHERE platform = ? AND scope = ?"
                " AND state = 'pending' AND attempts = 0 ORDER BY seq", (platform, scope)).fetchall()
        return [row for row in rows if row[0] not in exclude]

    def claim(self, seq: int) -> bool:
        """Spend the row's one replay; False when another pass already did."""
        with self._lock:
            return self._db.execute(
                "UPDATE inbound SET attempts = attempts + 1 WHERE seq = ? AND attempts = 0 AND state = 'pending'",
                (seq,)).rowcount == 1

    def row(self, seq: int) -> Optional[tuple]:
        with self._lock:
            return self._db.execute(
                "SELECT platform, message_id, state, reason, attempts FROM inbound WHERE seq = ?", (seq,)).fetchone()


_LEDGERS: dict[str, InboundLedger] = {}
_LEDGERS_LOCK = threading.Lock()


def ledger_at(home: Path) -> InboundLedger:
    path = str((Path(home) / LEDGER_FILE).resolve())
    with _LEDGERS_LOCK:
        ledger = _LEDGERS.get(path)
        if ledger is None:
            ledger = _LEDGERS[path] = InboundLedger(Path(path))
        return ledger


def _ledger_for(adapter: Any) -> InboundLedger:
    ledger = adapter.__dict__.get(_LEDGER_ATTR)
    if ledger is None:
        from hermes_constants import get_hermes_home
        ledger = ledger_at(get_hermes_home())
        adapter.__dict__[_LEDGER_ATTR] = ledger
    return ledger


# ---------------------------------------------------------------------------------------------------------
# What this process holds: rows recorded here and not finished yet
# ---------------------------------------------------------------------------------------------------------

@dataclass(eq=False)
class _Live:
    ledger: InboundLedger
    seq: int
    platform: str
    message_id: str
    adapter_id: int
    handed: bool = False      # an event carrying this row reached the pipeline (or a batch buffer)
    queued: bool = False      # Feishu: parked in the loop-down queue
    submitted: bool = False   # Feishu: its processing coroutine was created
    chat: Optional[tuple[str, str]] = None  # (chat_id, user_id) once handed, for the superseded sweep

    @property
    def key(self) -> tuple[str, int]:
        return (str(self.ledger.path), self.seq)


_LIVE: dict[tuple[str, str], _Live] = {}         # (platform, message_id) -> row
_BY_KEY: dict[tuple[str, int], _Live] = {}       # (ledger path, seq) -> row
_LIVE_LOCK = threading.Lock()
_DUPLICATE = object()


def _remember(live: _Live) -> None:
    with _LIVE_LOCK:
        _LIVE[(live.platform, live.message_id)] = live
        _BY_KEY[live.key] = live


def _forget(key: tuple[str, int]) -> Optional[_Live]:
    with _LIVE_LOCK:
        live = _BY_KEY.pop(key, None)
        if live is not None and _LIVE.get((live.platform, live.message_id)) is live:
            del _LIVE[(live.platform, live.message_id)]
        return live


def _complete(keys: Iterable[tuple[str, int]], reason: str) -> None:
    by_ledger: dict[str, list[int]] = {}
    for path, seq in keys:
        by_ledger.setdefault(path, []).append(seq)
        _forget((path, seq))
    for path, seqs in by_ledger.items():
        ledger = _LEDGERS.get(path)
        if ledger is None:
            continue
        try:
            ledger.complete(seqs, reason)
        except Exception:
            logger.warning("[inbound ledger] could not close %d row(s) (%s)", len(seqs), reason, exc_info=True)


def _platform_of(event: Any) -> str:
    platform = getattr(getattr(event, "source", None), "platform", None)
    return str(getattr(platform, "value", platform) or "")


def keys_of(event: Any) -> set[tuple[str, int]]:
    """The ledger rows an event carries: its own, every merged message's, and those of the event it was
    rewritten from."""
    keys: set[tuple[str, int]] = set()
    seen: set[int] = set()
    while event is not None and id(event) not in seen:
        seen.add(id(event))
        keys.update(event.__dict__.get(_KEYS_ATTR, ()) if hasattr(event, "__dict__") else ())
        message_id = getattr(event, "message_id", None)
        if message_id:
            with _LIVE_LOCK:
                live = _LIVE.get((_platform_of(event), str(message_id)))
            if live is not None:
                keys.add(live.key)
        event = getattr(event, "_rewritten_from", None)
    return keys


def _carry(event: Any, keys: set[tuple[str, int]]) -> None:
    if keys and hasattr(event, "__dict__"):
        event.__dict__[_KEYS_ATTR] = frozenset(keys)


def _hand(event: Any) -> set[tuple[str, int]]:
    """Mark the rows *event* carries as handed to the pipeline; returns them."""
    keys = keys_of(event)
    _carry(event, keys)
    source = getattr(event, "source", None)
    chat = (str(getattr(source, "chat_id", "") or ""), str(getattr(source, "user_id", "") or ""))
    with _LIVE_LOCK:
        for key in keys:
            live = _BY_KEY.get(key)
            if live is not None:
                live.handed = True
                live.chat = live.chat or chat
    return keys


def _queued_keys(runner: Any) -> set[tuple[str, int]]:
    """Rows still parked in the runner's or an adapter's queues (busy slot, FIFO tail, startup gate)."""
    events: list[Any] = []
    events.extend((getattr(runner, "_pending_messages", None) or {}).values())
    events.extend(getattr(runner, "_startup_restore_queue", None) or [])
    for state in list((runner.__dict__.get("_sessions") or {}).values()):
        events.extend(getattr(getattr(state, "conversation", None), "queued_events", None) or [])
    for adapter in list((getattr(runner, "adapters", None) or {}).values()):
        events.extend((getattr(adapter, "_pending_messages", None) or {}).values())
    keys: set[tuple[str, int]] = set()
    for event in events:
        if event is not None and not isinstance(event, str):
            keys |= keys_of(event)
    return keys


def _buffered_keys(adapter: Any) -> set[tuple[str, int]]:
    keys: set[tuple[str, int]] = set()
    for name in ("_pending_text_batches", "_pending_media_batches", "_pending_messages"):
        for event in list((getattr(adapter, name, None) or {}).values()):
            keys |= keys_of(event)
    return keys


# ---------------------------------------------------------------------------------------------------------
# Per-platform receipt and replay
# ---------------------------------------------------------------------------------------------------------

def _plain(value: Any, depth: int = 0) -> Any:
    """A JSON-safe copy of an SDK event object (attributes become keys)."""
    if depth > 40:
        return None
    if value is None or isinstance(value, (str, int, float, bool)):
        return value
    if isinstance(value, dict):
        return {str(key): _plain(item, depth + 1) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_plain(item, depth + 1) for item in value]
    attrs = getattr(value, "__dict__", None)
    if isinstance(attrs, dict):
        return {key: _plain(item, depth + 1) for key, item in attrs.items()
                if not key.startswith("_") and not callable(item)}
    return str(value)


@dataclass(frozen=True)
class _Spec:
    platform: str
    entry: str                                        # called synchronously at receipt
    scope: Callable[[Any], str]
    identify: Callable[..., Optional[tuple[str, Any]]]  # entry args -> (message_id, JSON payload)
    process: str = ""                                 # Feishu: the async per-message processor
    extra_methods: tuple[str, ...] = field(default=())


def _weixin_identify(message: Any) -> Optional[tuple[str, Any]]:
    message_id = str((message or {}).get("message_id") or "").strip() if isinstance(message, dict) else ""
    return (message_id, message) if message_id else None


def _qq_identify(event_type: Any, d: Any) -> Optional[tuple[str, Any]]:
    message_id = str(d.get("id") or "").strip() if isinstance(d, dict) else ""
    return (message_id, {"t": event_type, "d": d}) if message_id else None


def _feishu_identify(data: Any) -> Optional[tuple[str, Any]]:
    message = getattr(getattr(data, "event", None), "message", None)
    message_id = str(getattr(message, "message_id", "") or "").strip()
    return (message_id, _plain(data)) if message_id else None


SPECS: dict[str, _Spec] = {
    "weixin": _Spec("weixin", "_process_message_safe", lambda a: str(getattr(a, "_account_id", "") or ""),
                    _weixin_identify),
    "qqbot": _Spec("qqbot", "_on_message", lambda a: str(getattr(a, "_app_id", "") or ""), _qq_identify),
    "feishu": _Spec("feishu", "_on_message_event", lambda a: str(getattr(a, "_app_id", "") or ""),
                    _feishu_identify, process="_handle_message_event_data",
                    extra_methods=("_drain_pending_inbound_events", "_namespace_from_mapping")),
}


def _record(adapter: Any, spec: _Spec, args: tuple) -> Any:
    """``_Live`` for a newly recorded message, ``_DUPLICATE`` for a re-delivery, None when not recorded."""
    if not enabled():
        return None
    try:
        identified = spec.identify(*args)
    except Exception:  # an unexpected payload shape: let the adapter handle it unrecorded
        logger.warning("[inbound ledger] %s: could not read a message id", spec.platform, exc_info=True)
        identified = None
    if identified is None:
        return None
    message_id, payload = identified
    with _LIVE_LOCK:
        if (spec.platform, message_id) in _LIVE:
            return _DUPLICATE
    try:
        ledger = _ledger_for(adapter)
        seq = ledger.record(spec.platform, spec.scope(adapter), message_id,
                            json.dumps(payload, ensure_ascii=False, default=str))
    except Exception:
        logger.warning("[inbound ledger] %s: could not record %s; it runs unrecorded", spec.platform, message_id,
                       exc_info=True)
        return None
    if seq is None:
        logger.info("[inbound ledger] %s: dropped a re-delivery of %s", spec.platform, message_id)
        return _DUPLICATE
    live = _Live(ledger, seq, spec.platform, message_id, id(adapter))
    _remember(live)
    return live


async def _nothing() -> None:
    return None


async def _tracked(adapter: Any, live: _Live, coro: Any) -> Any:
    """Run one message's adapter processing; a message it dropped (no event handed on) is closed."""
    try:
        result = await coro
    except asyncio.CancelledError:
        raise  # shutdown: the row stays pending for the next start
    except Exception:
        _complete({live.key}, "adapter_error")
        raise
    if not live.handed and live.key not in _buffered_keys(adapter):
        _complete({live.key}, "dropped")
    elif not live.handed:
        _hand_buffered(adapter, live)
    return result


def _hand_buffered(adapter: Any, live: _Live) -> None:
    for name in ("_pending_text_batches", "_pending_media_batches", "_pending_messages"):
        for event in list((getattr(adapter, name, None) or {}).values()):
            if live.key in keys_of(event):
                _hand(event)
                return


def _wrap_entry(spec: _Spec, orig: Callable) -> Callable:
    if spec.process:  # Feishu: record in the SDK callback; tracking wraps the processor
        @functools.wraps(orig)
        def feishu_entry(self, *args):
            live = _record(self, spec, args)
            if live is _DUPLICATE:
                return None
            if live is not None and not self._loop_accepts_callbacks(self._loop):
                live.queued = True  # before the call: the drainer it starts may give up before it returns
            return orig(self, *args)
        setattr(feishu_entry, _MARK, True)
        return feishu_entry

    @functools.wraps(orig)
    def entry(self, *args):
        live = _record(self, spec, args)
        if live is _DUPLICATE:
            return _nothing()
        coro = orig(self, *args)
        return _tracked(self, live, coro) if live is not None else coro
    setattr(entry, _MARK, True)
    return entry


def _wrap_feishu_process(orig: Callable) -> Callable:
    @functools.wraps(orig)
    def process(self, data):
        coro = orig(self, data)
        identified = _feishu_identify(data) if enabled() else None
        if identified is None:
            return coro
        with _LIVE_LOCK:
            live = _LIVE.get(("feishu", identified[0]))
        if live is None:
            return coro
        live.submitted = True
        return _tracked(self, live, coro)
    setattr(process, _MARK, True)
    return process


def _wrap_feishu_drainer(orig: Callable) -> Callable:
    @functools.wraps(orig)
    def drain(self, *args, **kwargs):
        try:
            return orig(self, *args, **kwargs)
        finally:
            # Rows the drainer gave up on (loop down for 120 s, or shutdown) were never submitted: let the
            # next connect replay them.
            with _LIVE_LOCK:
                orphans = [live for live in _BY_KEY.values()
                           if live.adapter_id == id(self) and live.queued and not live.submitted]
            for live in orphans:
                _forget(live.key)
            if orphans:
                logger.warning("[inbound ledger] feishu: %d queued message(s) were dropped by the adapter; "
                               "the next connect replays them", len(orphans))
    setattr(drain, _MARK, True)
    return drain


def _wrap_handle_message(orig: Callable) -> Callable:
    @functools.wraps(orig)
    async def handle_message(self, event, *args, **kwargs):
        if enabled():
            _hand(event)
        return await orig(self, event, *args, **kwargs)
    setattr(handle_message, _MARK, True)
    return handle_message


def _wrap_connect(spec: _Spec, orig: Callable) -> Callable:
    @functools.wraps(orig)
    async def connect(self, *args, **kwargs):
        connected = await orig(self, *args, **kwargs)
        if connected and enabled():
            task = asyncio.get_running_loop().create_task(replay(self, spec))
            self.__dict__.setdefault("_apex_inbound_replays", set()).add(task)
            task.add_done_callback(self.__dict__["_apex_inbound_replays"].discard)
        return connected
    setattr(connect, _MARK, True)
    return connect


async def replay(adapter: Any, spec: _Spec) -> int:
    """Feed this account's unfinished rows back through the adapter's own processing; returns the count."""
    try:
        ledger = _ledger_for(adapter)
        scope = spec.scope(adapter)
        with _LIVE_LOCK:
            in_flight = {live.seq for live in _BY_KEY.values() if live.ledger is ledger}
        rows = await asyncio.to_thread(ledger.replayable, spec.platform, scope, exclude=in_flight)
    except Exception:
        logger.warning("[inbound ledger] %s: replay scan failed", spec.platform, exc_info=True)
        return 0
    replayed = 0
    for seq, message_id, payload in rows:
        if not await asyncio.to_thread(ledger.claim, seq):
            continue
        live = _Live(ledger, seq, spec.platform, message_id, id(adapter))
        _remember(live)
        try:
            data = json.loads(payload)
            if spec.platform == "weixin":
                coro = type(adapter)._apex_inbound_orig_entry(adapter, data)
            elif spec.platform == "qqbot":
                coro = type(adapter)._apex_inbound_orig_entry(adapter, data.get("t"), data.get("d"))
            else:
                _forget_feishu_seen(adapter, message_id)
                live.submitted = True
                coro = type(adapter)._apex_inbound_orig_process(adapter, adapter._namespace_from_mapping(data))
            logger.info("[inbound ledger] %s: replaying %s, received before the last stop", spec.platform, message_id)
            await _tracked(adapter, live, coro)
            replayed += 1
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.warning("[inbound ledger] %s: replay of %s failed", spec.platform, message_id, exc_info=True)
            _complete({live.key}, "replay_failed")
    return replayed


def _forget_feishu_seen(adapter: Any, message_id: str) -> None:
    """Feishu marks an id seen (persisted, 24 h) before processing; a replay must pass that gate once."""
    lock = getattr(adapter, "_dedup_lock", None)
    seen = getattr(adapter, "_seen_message_ids", None)
    if lock is None or not isinstance(seen, dict):
        return
    with lock:
        seen.pop(message_id, None)


# ---------------------------------------------------------------------------------------------------------
# Runner, event and shutdown-spool hooks
# ---------------------------------------------------------------------------------------------------------

def _wrap_mark_turn(orig: Callable) -> Callable:
    @functools.wraps(orig)
    async def mark(self, event, *args, **kwargs):
        result = await orig(self, event, *args, **kwargs)
        if enabled():
            keys = _hand(event)
            if keys:
                _complete(keys | _superseded(keys), "turn_started")
        return result
    setattr(mark, _MARK, True)
    return mark


def _superseded(keys: set[tuple[str, int]]) -> set[tuple[str, int]]:
    """Older rows of the same sender in the same chat, already handed on and now behind a started turn."""
    with _LIVE_LOCK:
        lives = [_BY_KEY[key] for key in keys if key in _BY_KEY]
        chats = {(str(live.ledger.path), live.platform, live.chat) for live in lives if live.chat}
        newest = max((live.seq for live in lives), default=0)
        return {live.key for live in _BY_KEY.values()
                if live.handed and live.seq < newest and live.chat
                and (str(live.ledger.path), live.platform, live.chat) in chats}


def _wrap_runner_handle_message(orig: Callable) -> Callable:
    def close(runner, event) -> None:
        if not enabled():
            return
        try:
            keys = keys_of(event) - _queued_keys(runner)
            if keys:
                _complete(keys, "handled")
        except Exception:
            logger.debug("[inbound ledger] could not close a handled message", exc_info=True)

    @functools.wraps(orig)
    async def handle_message(self, event, *args, **kwargs):
        try:
            result = await orig(self, event, *args, **kwargs)
        except asyncio.CancelledError:
            raise  # shutdown before the turn started: the row stays pending for the next start
        except Exception:
            close(self, event)
            raise
        close(self, event)
        return result
    setattr(handle_message, _MARK, True)
    return handle_message


def _wrap_absorb(orig: Callable) -> Callable:
    @functools.wraps(orig)
    def absorb_turn_input(self, other, *args, **kwargs):
        keys = keys_of(self) | keys_of(other) if enabled() else set()
        result = orig(self, other, *args, **kwargs)
        _carry(self, keys)
        return result
    setattr(absorb_turn_input, _MARK, True)
    return absorb_turn_input


def _wrap_flush(orig: Callable) -> Callable:
    """The shutdown spool takes over what it wrote: close those rows once every one was written."""
    @functools.wraps(orig)
    def flush(values, *args, **kwargs):
        written = orig(values, *args, **kwargs)
        if not enabled():
            return written
        try:
            events = [item for value in (values or {}).values()
                      for item in (value if isinstance(value, list) else [value]) if item is not None]
            keys: set[tuple[str, int]] = set()
            for event in events:
                if not isinstance(event, str):
                    keys |= keys_of(event)
            if keys and written == len(events):
                _complete(keys, "spooled")
        except Exception:
            logger.debug("[inbound ledger] could not close spooled rows", exc_info=True)
        return written
    setattr(flush, _MARK, True)
    return flush


# ---------------------------------------------------------------------------------------------------------
# Installation
# ---------------------------------------------------------------------------------------------------------

def instrument_adapter_class(cls: type, platform: str) -> bool:
    """Wrap one adapter class's receipt, hand-off and connect methods (idempotent)."""
    spec = SPECS[platform]
    if getattr(cls, _MARK, False):
        return True
    names = (spec.entry, "handle_message", "connect") + ((spec.process,) if spec.process else ()) + spec.extra_methods
    missing = [name for name in names if not callable(getattr(cls, name, None))]
    if missing:
        logger.error("[inbound ledger] %s adapter lacks %s; inbound ledger is NOT active for it", platform, missing)
        return False
    cls._apex_inbound_orig_entry = getattr(cls, spec.entry)
    setattr(cls, spec.entry, _wrap_entry(spec, getattr(cls, spec.entry)))
    if spec.process:
        cls._apex_inbound_orig_process = getattr(cls, spec.process)
        setattr(cls, spec.process, _wrap_feishu_process(getattr(cls, spec.process)))
        cls._drain_pending_inbound_events = _wrap_feishu_drainer(cls._drain_pending_inbound_events)
    cls.handle_message = _wrap_handle_message(cls.handle_message)
    cls.connect = _wrap_connect(spec, cls.connect)
    setattr(cls, _MARK, True)
    return True


def _install_registry(mod) -> bool:
    registry_cls = getattr(mod, _TARGET_REGISTRY_CLS, None)
    orig = getattr(registry_cls, _TARGET_FACTORY_METHOD, None)
    if orig is None:
        logger.error("[inbound ledger] %s.%s.%s missing; inbound ledger is NOT active",
                     _TARGET_REGISTRY_MODULE, _TARGET_REGISTRY_CLS, _TARGET_FACTORY_METHOD)
        return False
    if getattr(orig, _MARK, False):
        return True

    @functools.wraps(orig)
    def create_adapter(self, *args, **kwargs):
        adapter = orig(self, *args, **kwargs)
        platform = str(getattr(getattr(adapter, "platform", None), "value", "") or "")
        if adapter is not None and platform in SPECS:
            try:
                instrument_adapter_class(type(adapter), platform)
            except Exception:
                logger.warning("[inbound ledger] could not instrument the %s adapter", platform, exc_info=True)
        return adapter
    setattr(create_adapter, _MARK, True)
    setattr(registry_cls, _TARGET_FACTORY_METHOD, create_adapter)
    return True


def _install_runner(mod) -> bool:
    runner_cls = getattr(mod, _TARGET_RUNNER_CLS, None)
    wrappers = {"_handle_message": _wrap_runner_handle_message, "_mark_durable_active_turn": _wrap_mark_turn}
    for name in _TARGET_RUNNER_METHODS:
        orig = getattr(runner_cls, name, None)
        if orig is None:
            logger.error("[inbound ledger] %s.%s.%s missing; inbound ledger is NOT active",
                         _TARGET_RUN_MODULE, _TARGET_RUNNER_CLS, name)
            return False
        if not getattr(orig, _MARK, False):
            setattr(runner_cls, name, wrappers[name](orig))
    return True


def _install_event(mod) -> bool:
    event_cls = getattr(mod, _TARGET_EVENT_CLS, None)
    orig = getattr(event_cls, _TARGET_EVENT_METHOD, None)
    if orig is None:
        logger.error("[inbound ledger] %s.%s.%s missing; merged messages lose their rows",
                     _TARGET_EVENT_MODULE, _TARGET_EVENT_CLS, _TARGET_EVENT_METHOD)
        return False
    if not getattr(orig, _MARK, False):
        setattr(event_cls, _TARGET_EVENT_METHOD, _wrap_absorb(orig))
    return True


def _install_flush(mod) -> bool:
    for name in _TARGET_FLUSH_FUNCTIONS:
        orig = getattr(mod, name, None)
        if orig is None:
            logger.error("[inbound ledger] %s.%s missing; spooled messages would also be replayed",
                         _TARGET_FLUSH_MODULE, name)
            return False
        if not getattr(orig, _MARK, False):
            setattr(mod, name, _wrap_flush(orig))
    return True


def apply() -> bool:
    """Arm every hook (each runs once its module has imported). Idempotent; never raises."""
    try:
        armed = [
            post_import.when_imported(_TARGET_EVENT_MODULE, _install_event),
            post_import.when_imported(_TARGET_FLUSH_MODULE, _install_flush),
            post_import.when_imported(_TARGET_REGISTRY_MODULE, _install_registry),
            post_import.when_imported(_TARGET_RUN_MODULE, _install_runner),
        ]
    except Exception:
        logger.warning("[inbound ledger] could not arm its hooks", exc_info=True)
        return False
    return all(armed)
