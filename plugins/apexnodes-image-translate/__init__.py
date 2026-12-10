"""translate_image: the text in a product picture or a detail page in another language, layout kept.

The server (``POST /tools/v1/image/translate/jobs``, hc-1376) does the work on the platform's
account: one platform-wide queue that starts only a few pictures a minute, then the vendor, then the
result downloaded into this assistant's media space. This side only names the picture, submits it
with an ``Idempotency-Key`` and reads the job until it ends.

* The picture: an ``image_ref`` (``media:…``) or a link the platform signed passes as it is; on a
  cloud container a file in this assistant's own media space is named by its handle; any other file
  or link is uploaded to the platform first (``/media/reference-upload``).
* The result: on a cloud container the file is already in this media space (``image_path``); on
  APEX Desktop it is downloaded to this computer.
* The tool is listed only when the platform opened it for this account
  (``GET /tools/v1/image/translate/check`` answers ``enabled``).

One file for both sides (byte-identical to the hermes-agent fork copy): APEX Desktop goes through the
tools gateway client (``plugins/apexnodes_gateway.py``), a cloud container through the Scheduler at its
platform base, which already ends in ``/api/v1``.
"""

from __future__ import annotations

import json
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path
from typing import Any

from tools.registry import tool_error, tool_result

try:  # the Desktop's tools gateway client; a cloud copy without it takes the Scheduler path
    from plugins import apexnodes_gateway as _gateway
except ImportError:  # pragma: no cover - a bare copy keeps the cloud path
    _gateway = None  # type: ignore[assignment]

CHECK_PATH = "/tools/v1/image/translate/check"
JOBS_PATH = "/tools/v1/image/translate/jobs"
UPLOAD_PATH = "/media/reference-upload"
GATEWAY_UPLOAD_PATH = "/tools/v1/media/reference-upload"
_SIGNED_IMAGE_MARKER = "/api/v1/media/image/"
_INPUT_MAX_BYTES = 20 * 1024 * 1024
_REQUEST_TIMEOUT = 30
_CHECK_TIMEOUT = 5
# Uploading the picture (at most 20 MB) and, on APEX Desktop, downloading the result.
_TRANSFER_TIMEOUT = 60
# The whole call, from the upload to the local copy, stays under the engine's 420 s tool deadline
# (a hosted register() takes no execution_timeout, so the limit is kept here). The server's queue
# refuses a wait past 180 s, the vendor takes up to 90 s and the result download up to 60 s, so a
# job nearly always ends inside it; one that does not is read later with its job_id.
_DEADLINE_SECONDS = 400
_POLL_SECONDS = 5

_MESSAGES = {
    "args_not_object": ("translate_image 的参数必须是 JSON 对象。", "translate_image takes a JSON object."),
    "image_required": (
        "请在 image 里给要翻的图：image_ref（media:…）、图片链接或本机文件路径。",
        "Give the picture in image: an image_ref (media:…), a link, or a file path.",
    ),
    "target_required": (
        "请在 target_lang 里给目标语言代码，例如 en、ja、ko、de、es、fr。",
        "Give the target language code in target_lang, e.g. en, ja, ko, de, es, fr.",
    ),
    "terms_invalid": (
        "terms 要是列表，每一项是 {{src, tgt}} 或「原文=译文」。",
        "terms must be a list of {{src, tgt}} objects or \"source=target\" strings.",
    ),
    "image_missing": ("找不到这张图：{source}。这次没有翻。", "This picture was not found: {source}. Nothing was translated."),
    "image_too_large": (
        "这张图超过 {mb} MB，没有上传，这次没有翻。",
        "The picture is over {mb} MB and was not uploaded; nothing was translated.",
    ),
    "download_failed": (
        "这张图的链接下载不下来（{reason}），这次没有翻。",
        "The picture's link could not be downloaded ({reason}); nothing was translated.",
    ),
    "upload_failed": (
        "这张图上传失败：{reason}。这次没有翻。",
        "The picture could not be uploaded: {reason}. Nothing was translated.",
    ),
    "unreachable": (
        "连不上平台的图片翻译接口：{reason}。这次没有翻。",
        "The platform's picture translation could not be reached: {reason}. Nothing was translated.",
    ),
    "unreadable": (
        "平台的图片翻译接口没有给出能读的回答。",
        "The platform's picture translation gave no answer that could be read.",
    ),
    "not_offered": (
        "平台这会儿没有图片翻译，这次没有翻。",
        "The platform does not offer picture translation right now; nothing was translated.",
    ),
    "status_error": ("平台图片翻译接口出错（HTTP {status}）。", "The platform's picture translation failed (HTTP {status})."),
    "missing_key": (
        "这个助手没有平台凭据，图片翻译用不了：请给容器注入 TOOLS_GATEWAY_KEY 后重启",
        "This assistant has no platform credential, so picture translation cannot run: inject "
        "TOOLS_GATEWAY_KEY into the container and restart it",
    ),
    "still_running": (
        "这张图还在平台上排队或翻译（job_id {job_id}）。过一两分钟用这个 job_id 再调一次 translate_image 读结果，不要重新提交。",
        "The picture is still queued or being translated on the platform (job_id {job_id}). In a minute or "
        "two call translate_image again with this job_id to read the result; do not submit it again.",
    ),
    "local_copy_failed": (
        "翻好的图在平台的媒体空间里，但没下载到这台电脑（{reason}）；可以用 image_url 打开。",
        "The translated picture is in the platform's media space but was not downloaded here ({reason}); "
        "open it with image_url.",
    ),
}

TRANSLATE_IMAGE_SCHEMA: dict[str, Any] = {
    "name": "translate_image",
    "description": (
        "图片翻译：把商品图、详情页、海报里的文字翻成另一种语言，版式和画面不变（跨境上架、做外语详情页用）。"
        "一次一张图。全平台排队，每分钟只开始很少几张：整套详情图要一张一张交，等上一张回来再交下一张，"
        "不要一口气全交；排不上时照返回的话告诉用户等多久。"
        "默认不翻人身上和商品上的字（包装、logo）；要连它们一起翻，设 keep_subject_text=false。"
        "品牌名、型号、卖点词的固定译法放 terms。"
        "返回 translated=true：image_path 是翻好的图，发给用户用 media_tag；translated=false：图里没有要翻的字。"
        "返回 status=running：照 message 过一两分钟带 job_id 再调一次读结果。"
    ),
    "parameters": {
        "type": "object",
        "properties": {
            "image": {
                "type": "string",
                "description": "要翻的图：image_ref（media:…）、平台图片链接、聊天里的图片附件或本机文件路径、网上的图片链接。",
            },
            "target_lang": {
                "type": "string",
                "description": "翻成什么语言，用语言代码：en 英语、ja 日语、ko 韩语、de 德语、es 西班牙语、fr 法语、"
                "pt 葡萄牙语、it 意大利语、ru 俄语、th 泰语、vi 越南语、id 印尼语、ms 马来语、ar 阿拉伯语、zh-tw 繁体中文等。",
            },
            "source_lang": {"type": "string", "description": "原图文字的语言代码；不给就自动识别。"},
            "terms": {
                "type": "array",
                "items": {"type": "object", "properties": {"src": {"type": "string"}, "tgt": {"type": "string"}}},
                "description": "固定译法，一条一个：{\"src\": \"原文\", \"tgt\": \"译文\"}，也可以写成「原文=译文」。最多 50 条。",
            },
            "keep_subject_text": {
                "type": "boolean",
                "description": "true（默认）：人身上和商品上的字（包装、logo）保持原样；false：连它们一起翻。",
            },
            "job_id": {
                "type": "string",
                "description": "上一次返回 status=running 时给的 job_id：只读那张图的结果，不重新提交。",
            },
        },
        "required": ["image", "target_lang"],
    },
}


class _Failure(RuntimeError):
    pass


class _Lost(_Failure):
    """The request may have arrived, but no answer did."""


def _language() -> str:
    """The Desktop's display language; a cloud container speaks Chinese, as its server does."""
    return "en" if _gateway is not None and _gateway.ui_language() == "en" else "zh"


def _say(key: str, **fields: Any) -> str:
    zh, en = _MESSAGES[key]
    return (en if _language() == "en" else zh).format(**fields)


def _api_base() -> str:
    base = (
        os.getenv("HERMES_PLATFORM_API_BASE")
        or os.getenv("HERMES_MASTER_API_BASE")
        or os.getenv("HERMES_SCHEDULER_API_BASE")
        or "http://host.docker.internal:8000/api/v1"
    )
    return base.rstrip("/")


def _agent_api_key() -> str:
    """One credential resolution: the gateway client's, else a cloud container's env."""
    if _gateway is not None:
        return _gateway.agent_api_key()
    return (os.getenv("API_SERVER_KEY") or os.getenv("MODEL_API_KEY") or "").strip()


def _missing_credential_message() -> str:
    """No platform credential at all: what to do about it, never "expired, sign in again"."""
    if _gateway is not None:
        return str(_gateway.missing_credential_error())
    return _say("missing_key")


def _use_gateway() -> bool:
    return _gateway is not None and _gateway.use_gateway()


def _home() -> Path:
    try:
        from hermes_constants import get_hermes_home

        return Path(get_hermes_home())
    except ImportError:
        return Path(os.getenv("HERMES_HOME") or Path.home() / ".hermes")


# ── talking to the platform ───────────────────────────────────────────────────


def _error_message(raw: str, status: int) -> str:
    try:
        body = json.loads(raw)
    except ValueError:
        body = None
    detail = body.get("detail") if isinstance(body, dict) else None
    code = detail.get("code") if isinstance(detail, dict) else None
    if status == 404 and not str(code or "").startswith("image_translate"):
        return _say("not_offered")  # a platform from before hc-1376 has no such route
    if isinstance(detail, dict) and detail.get("message"):
        return str(detail["message"]).strip()
    if isinstance(detail, str) and detail.strip():
        return detail.strip()
    return _say("status_error", status=status)


def _request(method: str, path: str, payload: dict[str, Any] | None = None, *,
             headers: dict[str, str] | None = None, timeout: float = _REQUEST_TIMEOUT) -> dict[str, Any]:
    if _use_gateway():
        try:
            return _gateway.request_json(method, path, payload, timeout=timeout, headers=headers)
        except _gateway.GatewayError as exc:
            if exc.code == "network_unreachable":
                raise _Lost(str(exc)) from exc
            if exc.status == 404 and not str(exc.code or "").startswith("image_translate"):
                raise _Failure(_say("not_offered")) from exc
            raise _Failure(str(exc)) from exc
    key = _agent_api_key()
    if not key:
        raise _Failure(_missing_credential_message())
    request_headers = {**(headers or {}), "Authorization": f"Bearer {key}"}
    data = None
    if payload is not None:
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        request_headers["Content-Type"] = "application/json"
    request = urllib.request.Request(f"{_api_base()}{path}", data=data, headers=request_headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            raw = response.read().decode("utf-8", errors="replace")
    except urllib.error.HTTPError as exc:
        raise _Failure(_error_message(exc.read().decode("utf-8", errors="replace"), exc.code)) from exc
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise _Lost(_say("unreachable", reason=getattr(exc, "reason", None) or exc)) from exc
    try:
        body = json.loads(raw)
    except ValueError as exc:
        raise _Failure(_say("unreadable")) from exc
    if not isinstance(body, dict):
        raise _Failure(_say("unreadable"))
    return body


# ── the picture ───────────────────────────────────────────────────────────────

# hc-939: a chat attachment as the conversation shows it (``@image:`<path>```, the runtime's
# ``[Image attached at: <path>]`` hint, a ``file://`` link) names its file.
_ATTACHMENT_RE = re.compile(r"^(?:\[Image attached at:\s*(?P<hint>.+?)\s*\]|@(?:image|file):(?P<token>.+))$", re.DOTALL)


def _attachment_path(source: str) -> str:
    match = _ATTACHMENT_RE.match(source)
    if match:
        source = (match.group("hint") or match.group("token")).strip()
        if len(source) >= 2 and source[0] == source[-1] and source[0] in "`\"'":
            source = source[1:-1]
    if source.lower().startswith("file://"):
        source = urllib.parse.unquote(urllib.parse.urlsplit(source).path)
        if re.match(r"^/[A-Za-z]:/", source):
            source = source[1:]
    return source


def _media_space_ref(path: Path) -> str | None:
    """``media:<job>/<file>`` for a file in this assistant's own media space (a cloud container's)."""
    try:
        relative = path.resolve().relative_to((_home() / "workspace" / "media").resolve())
    except (OSError, ValueError):
        return None
    return f"media:{relative.parts[0]}/{relative.parts[1]}" if len(relative.parts) == 2 else None


def _container_path(ref: Any) -> Path | None:
    if not isinstance(ref, str) or not ref.startswith("media:"):
        return None
    return _home() / "workspace" / "media" / ref[len("media:"):]


def _too_large() -> _Failure:
    return _Failure(_say("image_too_large", mb=_INPUT_MAX_BYTES // (1024 * 1024)))


def _download_input(url: str) -> bytes:
    request = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (compatible; APEX)"})
    try:
        with urllib.request.urlopen(request, timeout=_REQUEST_TIMEOUT) as response:
            data = response.read(_INPUT_MAX_BYTES + 1)
    except (urllib.error.URLError, OSError, ValueError) as exc:
        raise _Failure(_say("download_failed", reason=getattr(exc, "reason", None) or exc)) from exc
    if len(data) > _INPUT_MAX_BYTES:
        raise _too_large()
    return data


def _upload(data: bytes, filename: str) -> str:
    """The picture up to the platform's media space; its ``image_ref``."""
    if len(data) > _INPUT_MAX_BYTES:
        raise _too_large()
    safe_name = re.sub(r"[^A-Za-z0-9._-]", "_", filename)[-64:] or "image"
    if _use_gateway():
        try:
            answer = _gateway.unwrap(_gateway.request_json(
                "POST", GATEWAY_UPLOAD_PATH, files={"file": (safe_name, data, "application/octet-stream")},
                timeout=_TRANSFER_TIMEOUT,
            ))
        except _gateway.GatewayError as exc:
            raise _Failure(_say("upload_failed", reason=exc)) from exc
    else:
        key = _agent_api_key()
        if not key:
            raise _Failure(_missing_credential_message())
        boundary = f"apexnodes-{uuid.uuid4().hex}"
        head = (
            f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{safe_name}\"\r\n"
            "Content-Type: application/octet-stream\r\n\r\n"
        ).encode()
        request = urllib.request.Request(
            f"{_api_base()}{UPLOAD_PATH}",
            data=head + data + f"\r\n--{boundary}--\r\n".encode(),
            headers={"Authorization": f"Bearer {key}", "Content-Type": f"multipart/form-data; boundary={boundary}"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(request, timeout=_TRANSFER_TIMEOUT) as response:
                answer = json.loads(response.read().decode("utf-8", errors="replace"))
        except urllib.error.HTTPError as exc:
            reason = _error_message(exc.read().decode("utf-8", errors="replace"), exc.code)
            raise _Failure(_say("upload_failed", reason=reason)) from exc
        except (urllib.error.URLError, OSError, ValueError) as exc:
            raise _Failure(_say("upload_failed", reason=getattr(exc, "reason", None) or exc)) from exc
    ref = answer.get("image_ref") if isinstance(answer, dict) else None
    if not isinstance(ref, str) or not ref.startswith("media:"):
        raise _Failure(_say("upload_failed", reason="no image_ref"))
    return ref


def _image_item(source: str) -> dict[str, str]:
    """What the platform takes for the picture: ``{ref}``, ``{url}`` or ``{path}``."""
    source = _attachment_path(source)
    if source.startswith("media:"):
        return {"ref": source}
    if source.lower().startswith(("http://", "https://")):
        link_path = urllib.parse.urlsplit(source).path
        if _SIGNED_IMAGE_MARKER in link_path:
            return {"url": source}
        return {"ref": _upload(_download_input(source), Path(link_path).name or "image")}
    local = Path(source).expanduser()
    if local.is_file():
        ref = None if _use_gateway() else _media_space_ref(local)
        if ref:
            return {"ref": ref}
        try:
            if local.stat().st_size > _INPUT_MAX_BYTES:
                raise _too_large()
            data = local.read_bytes()
        except OSError as exc:
            raise _Failure(_say("upload_failed", reason=exc)) from exc
        return {"ref": _upload(data, local.name)}
    if not _use_gateway() and source.startswith("/"):
        # Not a file here: a server path from an earlier result; the platform checks it is ours.
        return {"path": source}
    shown = source if len(source) <= 120 else "…" + source[-119:]
    raise _Failure(_say("image_missing", source=shown))


def _terms(raw: Any) -> list[dict[str, str]]:
    if raw in (None, "", []):
        return []
    if not isinstance(raw, list):
        raise _Failure(_say("terms_invalid"))
    terms: list[dict[str, str]] = []
    for entry in raw:
        if isinstance(entry, str) and "=" in entry:
            src, tgt = entry.split("=", 1)
        elif isinstance(entry, dict):
            src, tgt = str(entry.get("src") or ""), str(entry.get("tgt") or "")
        else:
            raise _Failure(_say("terms_invalid"))
        if src.strip() and tgt.strip():
            terms.append({"src": src.strip(), "tgt": tgt.strip()})
    return terms


# ── the job ───────────────────────────────────────────────────────────────────


def _submit(payload: dict[str, Any]) -> dict[str, Any]:
    """Submit once; a lost answer is sent again with the same key, which the server answers with
    the same job (``reused``), never a second translation."""
    headers = {"Idempotency-Key": f"translate-{uuid.uuid4().hex}"}
    try:
        return _request("POST", JOBS_PATH, payload, headers=headers)
    except _Lost:
        return _request("POST", JOBS_PATH, payload, headers=headers)


def _follow(answer: dict[str, Any], deadline: float) -> dict[str, Any]:
    """Read the job until it ends or the call's time is up; the last answer read. Room is kept
    for one more read and the local copy."""
    job_id = str(answer.get("job_id") or "")
    if not job_id:
        raise _Failure(_say("unreadable"))
    stop = deadline - _REQUEST_TIMEOUT - _TRANSFER_TIMEOUT
    while answer.get("status") == "running":
        if time.monotonic() >= stop:
            return answer
        wait = answer.get("poll_after_seconds")
        time.sleep(min(max(float(wait), 1.0), 15.0) if isinstance(wait, (int, float)) else _POLL_SECONDS)
        try:
            answer = _request("GET", f"{JOBS_PATH}/{urllib.parse.quote(job_id, safe='')}")
        except _Lost:
            continue  # a lost read is just the next read
        answer.setdefault("job_id", job_id)
    return answer


def _failed_message(answer: dict[str, Any]) -> str:
    error = answer.get("error") if isinstance(answer.get("error"), dict) else {}
    detail = error.get("detail")
    if isinstance(detail, dict) and detail.get("message"):
        return str(detail["message"]).strip()
    if isinstance(detail, str) and detail.strip():
        return detail.strip()
    return _say("status_error", status=error.get("status_code") or "?")


def _deliver(data: dict[str, Any]) -> dict[str, Any]:
    """The translated picture where this side can use it: ``image_path`` and ``media_tag``."""
    out = dict(data)
    if not out.get("translated"):
        return out
    local = _container_path(out.get("image_ref"))
    if local is not None and local.is_file():
        out.update(image_path=str(local), media_tag=f"MEDIA:{local}")
        return out
    url = str(out.get("image_url") or "")
    if not url or not _use_gateway():
        return out  # the image_url still opens it
    try:
        stem = Path(str(out.get("file_name") or "translated")).stem
        saved = _gateway.download_media(url, timeout=_TRANSFER_TIMEOUT, filename_hint=stem)
    except (_gateway.GatewayError, OSError, ValueError) as exc:  # the picture is on the platform: say so
        out["note"] = _say("local_copy_failed", reason=exc)
        return out
    out.update(image_path=str(saved), media_tag=f"MEDIA:{saved}")
    return out


def _handle_translate_image(args: dict, **_kwargs) -> str:
    if not isinstance(args, dict):
        return tool_error(_say("args_not_object"))
    deadline = time.monotonic() + _DEADLINE_SECONDS
    job_id = str(args.get("job_id") or "").strip()
    try:
        if job_id:
            answer = _follow({"job_id": job_id, "status": "running", "poll_after_seconds": 0}, deadline)
        else:
            image = str(args.get("image") or "").strip()
            if not image:
                return tool_error(_say("image_required"))
            target = str(args.get("target_lang") or "").strip()
            if not target:
                return tool_error(_say("target_required"))
            payload: dict[str, Any] = {"target_lang": target, "terms": _terms(args.get("terms"))}
            source_lang = str(args.get("source_lang") or "").strip()
            if source_lang:
                payload["source_lang"] = source_lang
            if isinstance(args.get("keep_subject_text"), bool):
                payload["keep_subject_text"] = args["keep_subject_text"]
            payload["image"] = _image_item(image)
            answer = _follow(_submit(payload), deadline)
    except _Failure as exc:
        return tool_error(str(exc))
    status = answer.get("status")
    if status == "running":
        job = str(answer.get("job_id") or "")
        return tool_result(status="running", job_id=job, message=_say("still_running", job_id=job))
    if status != "done":
        return tool_error(_failed_message(answer))
    data = answer.get("data")
    if not isinstance(data, dict):
        return tool_error(_say("unreadable"))
    return tool_result(**{**_deliver(data), "status": "done", "job_id": answer.get("job_id")})


def _check() -> bool:
    """Listed only for an assistant the platform opened it for (default off)."""
    if not _agent_api_key():
        return False
    try:
        view = _request("GET", CHECK_PATH, timeout=_CHECK_TIMEOUT).get("image_translate")
    except (_Failure, OSError, ValueError):  # an unreadable check hides the tool
        return False
    return bool(isinstance(view, dict) and view.get("enabled"))


def register(ctx):
    ctx.register_tool(
        name="translate_image",
        toolset="skills",
        schema=TRANSLATE_IMAGE_SCHEMA,
        handler=_handle_translate_image,
        check_fn=_check,
        requires_env=[],
        description=TRANSLATE_IMAGE_SCHEMA["description"],
        emoji="🈯",
    )
