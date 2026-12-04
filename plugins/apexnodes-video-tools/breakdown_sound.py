"""video_breakdown's sound column: what the source's audio holds, shot by shot (hc-1315).

Byte-identical in apex-nodes ``app/runtime_plugins/apexnodes-video-tools/`` and the hermes-agent
fork ``plugins/apexnodes-video-tools/``, beside ``breakdown.py``, which loads it by path. Each
plugin's ``__init__`` passes in ``sound_fn``, the one piece that differs: how the audio reaches the
platform. ``sound_fn`` returns the platform's answer, or None when the platform does not offer
this (switched off, or a server from before hc-1315); then the card has no sound column and says
nothing about it, as before.

The source's first 300 s of audio go up as 16 kHz mono AAC (every ffmpeg build has that encoder;
APEX Desktop's has no mp3 one). The platform answers in whole-file seconds: ``effects`` (short
sounds), ``music`` and ``ambience`` (spans), each ``{"start", "end", "what"}``, plus ``scene`` and
``mood``. Here they are put on the shots: an effect on the shot it starts in, music and ambience
on every shot they cover at least half of.
"""

from __future__ import annotations

import base64
import logging
import subprocess
import tempfile
from collections.abc import Callable
from pathlib import Path
from typing import Any

logger = logging.getLogger(__name__)

AUDIO_RATE = 16000
AUDIO_BITRATE = "48k"
WHAT_LIMIT = 30
COVER_SHARE = 0.5
_TIMEOUT = 300


def extract_audio(ffmpeg: str, path: str, seconds: float, out: Path) -> bool:
    """The first ``seconds`` of the first audio track as 16 kHz mono AAC; False when ffmpeg could not."""
    cmd = [ffmpeg, "-v", "error", "-nostdin", "-y", "-t", f"{seconds:.3f}", "-i", path, "-map", "0:a:0", "-vn",
           "-ac", "1", "-ar", str(AUDIO_RATE), "-c:a", "aac", "-b:a", AUDIO_BITRATE, str(out)]
    try:
        done = subprocess.run(cmd, capture_output=True, stdin=subprocess.DEVNULL, timeout=_TIMEOUT, check=False)
    except (OSError, subprocess.SubprocessError):
        logger.warning("video_breakdown: ffmpeg could not take the audio out", exc_info=True)
        return False
    return done.returncode == 0 and out.is_file() and out.stat().st_size > 0


def listen(sound_fn: Callable[[dict], dict | None], ffmpeg: str, path: str, seconds: float,
           has_audio: bool) -> tuple[dict | None, str | None]:
    """(the platform's answer, a note for the card). (None, None): not offered, nothing to say."""
    if not has_audio:
        return None, "原片没有声音轨，没听声音。"
    with tempfile.TemporaryDirectory(prefix="breakdown-sound-") as folder:
        audio = Path(folder) / "sound.m4a"
        if not extract_audio(ffmpeg, path, seconds, audio):
            return None, "ffmpeg 没能取出原片的声音，没听声音。"
        payload = {"audio": base64.b64encode(audio.read_bytes()).decode("ascii"), "format": "m4a",
                   "seconds": round(seconds, 2)}
    try:
        answer = sound_fn(payload)
    except Exception as exc:  # health: allow BLE001 -- the sound column is not worth the whole card; logged
        logger.warning("video_breakdown: sound request failed", exc_info=True)
        return None, f"听声音这一步没做：{exc}"
    if answer is None:
        return None, None
    if not isinstance(answer, dict):
        return None, "听声音的回答读不出来，没听声音。"
    return answer, None


def _number(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value)


def spans(answer: dict, key: str) -> list[dict]:
    """One list of the answer, kept only where it has a time and words."""
    out = []
    for item in answer.get(key) or []:
        if not isinstance(item, dict):
            continue
        start, end = _number(item.get("start")), _number(item.get("end"))
        what = str(item.get("what") or "").strip()[:WHAT_LIMIT]
        if start is None or not what:
            continue
        end = start if end is None or end < start else end
        out.append({"start": round(max(start, 0.0), 2), "end": round(max(end, 0.0), 2), "what": what})
    return sorted(out, key=lambda item: item["start"])


def _covers(item: dict, start: float, end: float) -> bool:
    overlap = min(item["end"], end) - max(item["start"], start)
    return end > start and overlap >= COVER_SHARE * (end - start)


def sound_for_shots(answer: dict, shot_spans: list[tuple[float, float]]) -> list[dict]:
    """Each shot's sound: the effects that start in it, whether music runs through it, and the
    ambience under it."""
    effects, music, ambience = (spans(answer, key) for key in ("effects", "music", "ambience"))
    last = len(shot_spans) - 1
    out = []
    for k, (start, end) in enumerate(shot_spans):
        inside = [e for e in effects if start <= e["start"] < end or (k == last and e["start"] == end)]
        out.append({
            "effects": [{"at": e["start"], "what": e["what"]} for e in inside],
            "music": any(_covers(m, start, end) for m in music),
            "ambience": list(dict.fromkeys(a["what"] for a in ambience if _covers(a, start, end))),
        })
    return out


def cell(sound: dict) -> str:
    """A shot's 声音 cell, 「—」 when nothing but speech was heard in it."""
    parts = []
    if sound.get("effects"):
        parts.append("音效：" + "、".join(f"{e['what']}({e['at']:.1f}s)" for e in sound["effects"]))
    if sound.get("music"):
        parts.append("配乐")
    if sound.get("ambience"):
        parts.append("环境声：" + "、".join(sound["ambience"]))
    return "；".join(parts) or "—"


def _when(items: list[dict]) -> str:
    """「轻快钢琴(28–78s、206–240s)」: a name that comes back is said once with all its times."""
    times: dict[str, list[str]] = {}
    for item in items:
        times.setdefault(item["what"], []).append(f"{item['start']:.0f}–{item['end']:.0f}s")
    return "、".join(f"{what}({'、'.join(spans)})" for what, spans in times.items())


def overview(answer: dict) -> dict:
    """The whole video's sound, for shots.json."""
    out: dict[str, Any] = {key: spans(answer, key) for key in ("music", "ambience", "effects")}
    for key in ("scene", "mood"):
        value = str(answer.get(key) or "").strip()[:60]
        if value:
            out[key] = value
    return out


def headline(sound: dict) -> str:
    """One line for the card's head: the music, the ambience and how many effects."""
    parts = []
    parts.append(f"配乐 {_when(sound['music'])}" if sound["music"] else "没听到配乐")
    if sound["ambience"]:
        parts.append(f"环境声 {_when(sound['ambience'])}")
    parts.append(f"音效 {len(sound['effects'])} 处(逐镜见「声音」列)" if sound["effects"] else "没听到音效")
    if sound.get("mood"):
        parts.append(f"整体情绪：{sound['mood']}")
    return "声音：" + "；".join(parts) + "。"
