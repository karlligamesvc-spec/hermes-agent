"""hc-1329: reading the replies of Douyin's official CLI (``douyin-open-cli`` 1.0.12) on APEX Desktop.

Pure functions, no I/O: ``douyin_read`` runs the CLI and hands each JSON reply here.

The CLI answers ``{"ok": true, "data": {"err_no": 0, "data": {...}}}``. Works come under
``AwemeList``, favorites under ``Items``; both lists hold the same record shape, and
``Cursor`` is the next page's ``--max-time`` in the unit the same command takes.
``CreateTime`` is in seconds.

The share link the API gives carries device and install identifiers (``did``, ``iid``,
``u_code``, ``share_track_info``), so it is never kept: the public page
``https://www.douyin.com/video/<Id>`` is built from the id instead (the share link's path
carried that same id on all 22 records of the 2026-12-06/07 test).

A refused call is ``{"ok": false, "error": {"code": ...}, "data": {"err_no": ...,
"err_msg": ...}}``; ``error.details`` carries the request URL and response headers, which
never leave this module.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

OFFLINE_ERR_NO = 28001056  # Douyin withdrew this read (12-05)
OWN_ONLY_ERR_NO = 28001007  # 「只能查自己的视频」, also an unknown id or a bad count

_ID = re.compile(r"[0-9]{1,24}")
_LINK = re.compile(r"https?://\S+")
_LEFTOVER = " \t:：-—·•|[]()（）【】"
_LABEL_ONLY = re.compile(r"^\s*[^\s:：]{1,8}\s*[:：][\s:：\-—·•|,，、]*$")  # 「帧：」 left after its links went


@dataclass(frozen=True)
class Video:
    id: str
    title: str
    caption: str
    created_at: int
    likes: int
    comments: int
    shares: int
    collects: int
    link: str
    author: str
    author_open_id: str


@dataclass(frozen=True)
class Page:
    videos: tuple[Video, ...]
    cursor: int
    has_more: bool


@dataclass(frozen=True)
class Failure:
    """Why a call gave no data. ``kind`` is one of: auth, offline, own_only, other."""

    kind: str
    code: str
    message: str


def payload(reply: dict) -> dict:
    """The API's own object: ``data.data`` when nested, else ``data``."""
    data = reply.get("data")
    if not isinstance(data, dict):
        return {}
    inner = data.get("data")
    return inner if isinstance(inner, dict) else data


def failure(reply: dict) -> Failure | None:
    """None when the call succeeded, else what went wrong."""
    data = reply.get("data") if isinstance(reply.get("data"), dict) else {}
    err_no = data.get("err_no")
    if reply.get("ok") is True and err_no in (None, 0):
        return None
    error = reply.get("error") if isinstance(reply.get("error"), dict) else {}
    code = str(error.get("code") or "")
    if code.startswith("AUTH_"):
        kind = "auth"
    elif err_no == OFFLINE_ERR_NO:
        kind = "offline"
    elif err_no == OWN_ONLY_ERR_NO:
        kind = "own_only"
    else:
        kind = "other"
    shown = str(err_no) if err_no not in (None, 0) else (code or "UNKNOWN")
    return Failure(kind=kind, code=shown, message=str(data.get("err_msg") or "")[:120])


def _count(value) -> int:
    return value if isinstance(value, int) and not isinstance(value, bool) and value >= 0 else 0


def _text(value) -> str:
    return value.strip() if isinstance(value, str) else ""


def video_from(record: dict) -> Video | None:
    info = record.get("ItemInfo") if isinstance(record.get("ItemInfo"), dict) else {}
    base = info.get("BaseInfo") if isinstance(info.get("BaseInfo"), dict) else {}
    if base.get("Id") in (None, ""):
        return None
    stats = info.get("StatisticsInfo") if isinstance(info.get("StatisticsInfo"), dict) else {}
    owner = _text(base.get("OpenUserId"))
    related = record.get("RelatedUserInfo")
    author = ""
    for user in related.values() if isinstance(related, dict) else ():
        user_base = user.get("BaseInfo") if isinstance(user, dict) else None
        if owner and isinstance(user_base, dict) and user_base.get("OpenId") == owner:
            author = _text(user_base.get("Nickname"))
            break
    video_id = str(base["Id"])
    return Video(
        id=video_id,
        title=_text(base.get("ItemTitle")),
        caption=_text(base.get("Caption")) or _text(base.get("Desc")),
        created_at=_count(base.get("CreateTime")),
        likes=_count(stats.get("DiggCountI64")),
        comments=_count(stats.get("CommentCountI64")),
        shares=_count(stats.get("ShareCountI64")),
        collects=_count(stats.get("CollectCount")),
        link=f"https://www.douyin.com/video/{video_id}" if _ID.fullmatch(video_id) else "",
        author=author,
        author_open_id=owner,
    )


def page_from(reply: dict, list_key: str) -> Page:
    """``list_key`` is ``AwemeList`` for works and ``Items`` for favorites."""
    data = payload(reply)
    records = data.get(list_key) if isinstance(data.get(list_key), list) else []
    videos = tuple(v for v in (video_from(r) for r in records if isinstance(r, dict)) if v is not None)
    has_more = data.get("HasMore") is True
    return Page(videos=videos, cursor=_count(data.get("Cursor")) if has_more else 0, has_more=has_more)


def video_text(reply: dict) -> str:
    """The text ``video text`` returned, as Douyin wrote it (links included)."""
    return _text(payload(reply).get("high_quality_text"))


def clean_text(text: str) -> tuple[str, int]:
    """The video text without its frame-image links, and how many links were dropped.

    Those links point at Douyin's internal image hosts and take 65–89 % of a long text.
    Lines left with nothing but punctuation go too.
    """
    dropped = 0
    kept = []
    for line in text.splitlines():
        found = len(_LINK.findall(line))
        rest = _LINK.sub("", line)
        dropped += found
        if not rest.strip(_LEFTOVER) or (found and _LABEL_ONLY.match(rest)):
            continue
        kept.append(rest.rstrip())
    return "\n".join(kept).strip(), dropped
