"""hc-563 云桌插件双端契约测试(fork/desktop 侧)——工具面漂移在 CI 变红灯。

背景(hc-561 审计):fork ``plugins/apexnodes-*`` 与 hermes-cloud
``app/runtime_plugins/`` 是同一批 14 个工具的两份接线,07-05 对拍后曾单向漂移
12 天无人发现(hc-562 已回灌止血)。本契约把「两侧已对齐」锁进 CI:锁行为不锁字节。

⚠ 同步纪律(a 案:双仓副本 + 指纹;cloud 是私仓,本仓 CI 拉不到 → b 案否决):
  * 金样例:tests/contracts/plugin_tools_contract.json(本仓副本,byte-identical);
    单一事实源在 hermes-cloud 同路径(cloud 侧测试:tests/test_hc563_plugin_tools_contract.py)。
  * 两侧契约测试内嵌同一个 EXPECTED_CONTRACT_SHA256(sha256 of file bytes)。
  * 改契约 = contract_version+1 + 双仓成对 PR 同步 JSON+指纹(cloud 先行,
    fork 搭下一列引擎车)。单边改插件 → 本仓契约测试红;单边改契约 → 指纹红。
  * 跨仓核对一条命令:两个检出各跑 `shasum -a 256 tests/contracts/plugin_tools_contract.json`。

断言的三层(与金样例字段一一对应):
  * schema  —— 注册面参数名/类型/required/enum 的规范化投影(忽略 description 文案);
  * endpoints —— 每工具允许打的端点族;fork 双腿都跑:legacy(TOOLS_GATEWAY_DISABLED=1
    回退 master 内网端点)+ gateway(/tools/v1/* 公网网关,传输腿差异是合理适配);
  * behaviors —— 关键行为断言键;media_transcribe 的 asr_upload_modes 容纳
    multipart-file / json-media-url / presign-json 三形态(hc-560 大文件直传预留,
    不锁死单一形状);generate_video 的 no_foreign_paths_in_result 钉死 hc-562
    「master 本机路径绝不进桌面结果面」。
"""

from __future__ import annotations

import hashlib
import importlib.util
import io
import json
import os
import sys
import types
import urllib.error
from pathlib import Path

import pytest

from agent.display import _detect_tool_failure

REPO_ROOT = Path(__file__).resolve().parents[2]
CONTRACT_PATH = REPO_ROOT / "tests" / "contracts" / "plugin_tools_contract.json"

# 与 cloud 侧 tests/test_hc563_plugin_tools_contract.py 内嵌的是同一个值。
# v7(hc-926):media_transcribe 对无人声素材返回成功 + speech=false(no_speech_is_success)。
# v8(hc-929):media_transcribe 两条腿都把豆包时间轴落文件,结果面只给 segments_path + 摘要。
# v9(hc-948):generate_video 的 provider 枚举去掉 agnes(Kael:Agnes 从候选中全部去掉)。
# v10(hc-969):generate_video 生成前先读链路健康,两条腿各多一个只读检查端点
# (/tools/v1/check、/media/video/check)。
# v11(hc-1011):generate_video 接输入图(images、rights_confirmed),两条腿的端点族各加一个参考图
# 上传端点;三条新行为：带图转成 ref、服务端不声明支持就不发、上传失败绝不改成不带图。
# v12(hc-1000):generate_video 改成提交任务再轮询,网关腿端点族加 /tools/v1/video/jobs 和
# /tools/v1/video/jobs/{job_id},新增网关腿行为 submit_then_poll。
# v13(hc-1054):新增 video_highlights、video_moment_search(长视频挑段、按描述找画面),
# 两条腿都走 /tools/v1/video/{highlights,moments}/jobs;网关腿多一个直传签名端点。新行为：提交带
# Idempotency-Key 再跟进、结果文件本机可用、按描述只认英文、网关腿本机转 480p 小样直传。
# v14(hc-1143):新工具 social_api(TikHub 长尾接口按「平台 + 接口名 + 参数」聚合调用),端点族
# /data/social/api 与 /tools/v1/social/{platform}/api,行为沿用 platform_arg_required。
# v15(hc-1136):apexnodes-video-tools 加 video_breakdown(复刻卡),两条腿各一个看图端点
# (/media/shot-labels、/tools/v1/video/shot-labels)。
# v16(hc-1046):generate_video 的 model 不再列 id,按服务端下发的媒体模型目录查;两条新行为
# model_checked_against_served_catalog、hidden_picker_lets_the_assistant_pick(两条腿)。
# v17(hc-1189):media_transcribe 有人声时另写一份原文读回文件 transcript_text_path(<stem>.txt),
# 与同一次调用的 .docx、.segments.json 同名只差扩展名(transcript_readback_file,两条腿)。
# v18(hc-1222):generate_video 接参考音频(reference_audio,只有 MiniMax H3 收),两条腿的端点族各加一个
# 参考音频上传端点;三条新行为：带音频转成 ref、服务端不声明支持就不发、上传失败绝不改成不带音频。
# v19(hc-1248):新插件 apexnodes-writing-tools 的 write_draft(脚本、口播稿、分镜脚本表、平台文案交给
# 平台的写稿模型),两条腿都走 /tools/v1/writing/draft;两条行为:kind 和 brief 必填、没写成时把服务端的
# 原因和写作规则原样交给助手(not_written_passes_reason_and_rules)。
# v20(hc-1220):apexnodes-video-tools 加 find_music(内置配乐曲库),两条腿都走 /tools/v1/music/{pick,check};
# 新行为 music_verified_cache:按 SHA-256 存进 tool-cache/music,字节对不上就报错、不留文件，签名链接不进结果。
# v21(hc-1315):video_breakdown 听原片前 300 秒的声音(音效、配乐、环境声),两条腿各加一个
# 听声音端点(/media/audio-tags、/tools/v1/audio/tags);平台没开时 404,复刻卡照旧不带声音列。
# v22(hc-1376):新插件 apexnodes-image-translate 的 translate_image(图片里的字翻成另一种语言，版式不变),
# 两条腿都走 /tools/v1/image/translate/{check,jobs,jobs/{job_id}},外加各自的参考图上传端点;三条行为:
# image 和 target_lang 必填、提交后跟到任务结束(translate_job_follow)、只在平台开通时列出(listed_only_when_enabled)。
EXPECTED_CONTRACT_SHA256 = "df2197265e21aa277263212173ef7ae2461c487312a9cc0203e0084bf374881b"
EXPECTED_CONTRACT_VERSION = 22

CONTRACT = json.loads(CONTRACT_PATH.read_text(encoding="utf-8"))

LEGACY_BASE = "http://master.test/api/v1"
GATEWAY_BASE = "https://gw.test"
GATEWAY_KEY = "test-agent-key"
SHARE_URL = "https://v.douyin.com/hc563/"

# 各工具的最小合法调用参数(与 cloud 侧同表;gateway 腿个别工具在 harness 里以
# 本地临时文件替换,见 GatewayHarness.probe_args)。
PROBES: dict[str, dict] = {
    "social_download": {"url": SHARE_URL},
    "media_transcribe": {"url": SHARE_URL},
    "image_ocr": {"image_urls": ["https://cdn.example/a.jpg"]},
    "social_batch_submit": {"urls": [SHARE_URL]},
    "social_batch_status": {"job_id": "j1"},
    "social_content": {"platform": "douyin", "url": SHARE_URL},
    "social_search": {"platform": "douyin", "query": "咖啡"},
    "social_profile": {"platform": "douyin", "user_id": "u1"},
    "social_comments": {"platform": "douyin", "item_id": "i1"},
    "social_trending": {"platform": "douyin"},
    "social_posts": {"platform": "douyin", "user_id": "u1"},
    "social_captions": {"platform": "youtube", "url": "https://youtu.be/x"},
    "creator_top_posts": {"url": SHARE_URL, "min_likes": 100000},
    # hc-600 洞察族:入参是关键词/窗口/子意图,不是单个对象 id。
    "social_keyword_insight": {"platform": "douyin", "keyword": "猫粮"},
    "social_audience": {"platform": "douyin", "keyword": "猫粮"},
    "social_creator_discovery": {"platform": "douyin", "keyword": "猫粮"},
    "social_product": {"platform": "tiktok", "keyword": "cat food"},
    # hc-1143:聚合工具,平台 + 接口名 + 参数。
    "social_api": {"platform": "douyin", "endpoint": "app/v3/fetch_hashtag_detail", "params": {"ch_id": "1"}},
    "generate_video": {"prompt": "一只猫在弹钢琴"},
    # hc-1054: a media: handle (the legacy leg's source); GatewayHarness swaps in a local file.
    "video_highlights": {"source": "media:" + "b" * 32 + "/long.mp4"},
    "video_moment_search": {"source": "media:" + "b" * 32 + "/long.mp4", "query": "a red suitcase"},
    "video_breakdown": {"video_path": "/probe/原片.mp4"},
    "write_draft": {"kind": "voiceover", "brief": "30 秒介绍一款保温杯", "facts": ["容量 500ml"]},
    "find_music": {"platform": "douyin", "mood": "light", "scene": "food"},
    # hc-1376: a picture already in the media space (a media: handle passes as it is).
    "translate_image": {"image": "media:" + "d" * 32 + "/product.jpg", "target_lang": "en"},
}
ANALYSIS_TOOLS = ("video_highlights", "video_moment_search")

# A 1×1 JPEG: the keyframe a probe sends for labels.
_PROBE_JPEG = (
    "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAx"
    "NDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAI"
    "AQEAAD8AKp//2Q=="
)


def _probe_build(video_path, *, label_fn, sound_fn=None, **_kwargs):
    """video_breakdown's local steps (ffmpeg, files) stand still in the endpoint probes: only
    the labels and sound requests are the plugin's calls to the platform. tests/plugins/
    test_apexnodes_video_breakdown.py runs the real steps."""
    shot = {"n": 1, "start": 0.0, "end": 1.0, "speech": "", "frames": [_PROBE_JPEG]}
    answer = label_fn({"video": {"duration": 1.0, "shot_count": 1}, "shots": [shot]})
    heard = sound_fn({"audio": "AAAA", "format": "m4a", "seconds": 1.0}) if sound_fn else None
    return {"package_dir": "/probe/复刻包", "shot_count": 1, "labels_from": answer.get("labels_from") or "none",
            "sound_from": "server" if heard else "none"}


def stub_breakdown(monkeypatch, handler) -> None:
    """Make a video_breakdown handler's local steps stand still (see _probe_build)."""
    monkeypatch.setattr(handler.__globals__["_BREAKDOWN"], "build", _probe_build)


# ── 插件装载(PluginManager 命名约定;注册面经 FakeCtx 捕获)────────────────────


def _load_plugin(name: str):
    slug = name.replace("-", "_")
    module_name = f"hc563_contract.{slug}"
    plugin_dir = REPO_ROOT / "plugins" / name
    if "hc563_contract" not in sys.modules:
        namespace = types.ModuleType("hc563_contract")
        namespace.__path__ = []  # type: ignore[attr-defined]
        sys.modules["hc563_contract"] = namespace
    spec = importlib.util.spec_from_file_location(
        module_name,
        plugin_dir / "__init__.py",
        submodule_search_locations=[str(plugin_dir)],
    )
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    sys.modules[module_name] = module
    spec.loader.exec_module(module)
    return module


class FakeCtx:
    """记录 register(ctx) 的注册面:name → {schema, handler, check_fn}。"""

    def __init__(self):
        self.tools: dict[str, dict] = {}

    def register_tool(self, *, name, schema, handler, check_fn=None, **_kwargs):
        assert name not in self.tools, f"duplicate tool registration: {name}"
        self.tools[name] = {"schema": schema, "handler": handler, "check_fn": check_fn}


def _build_registry() -> dict[str, dict]:
    by_plugin: dict[str, dict] = {}
    for plugin_name in CONTRACT["plugins"]:
        ctx = FakeCtx()
        _load_plugin(plugin_name).register(ctx)
        by_plugin[plugin_name] = ctx.tools
    return by_plugin


REGISTRY_BY_PLUGIN = _build_registry()
REGISTRY: dict[str, dict] = {
    name: entry for tools in REGISTRY_BY_PLUGIN.values() for name, entry in tools.items()
}


def _gateway_module():
    import plugins.apexnodes_gateway as gateway_module

    return gateway_module


# ── 契约工具函数(投影 / 端点族匹配)——与 cloud 侧测试保持逐字一致 ────────────────


def project_schema(schema: dict) -> dict:
    """注册 schema → 契约投影:参数名/类型/enum/items.type + required(忽略 description)。"""
    parameters = schema.get("parameters") or {}
    props = parameters.get("properties") or {}
    projected: dict[str, dict] = {}
    for pname in sorted(props):
        spec = props[pname] or {}
        entry: dict = {"type": spec.get("type")}
        if "enum" in spec:
            entry["enum"] = list(spec["enum"])
        items = spec.get("items")
        if isinstance(items, dict) and items.get("type"):
            entry["items"] = {"type": items["type"]}
        projected[pname] = entry
    return {"params": projected, "required": sorted(parameters.get("required") or [])}


def endpoint_matches(pattern: str, path: str) -> bool:
    """端点族匹配:`{seg}` 占位一个非空路径段;尾部 `/*` 匹配 ≥1 个后续段。"""
    if pattern.endswith("/*"):
        prefix = pattern[:-2]
        return path.startswith(prefix + "/") and len(path) > len(prefix) + 1
    pattern_segments = pattern.strip("/").split("/")
    path_segments = path.strip("/").split("/")
    if len(pattern_segments) != len(path_segments):
        return False
    return all(
        expected == actual or (expected.startswith("{") and expected.endswith("}") and actual)
        for expected, actual in zip(pattern_segments, path_segments)
    )


def assert_paths_in_family(observed: list[str], family: list[str], tool_name: str) -> None:
    assert observed, f"{tool_name}: probe issued no call — probe args stale?"
    for path in observed:
        assert any(endpoint_matches(pattern, path) for pattern in family), (
            f"{tool_name}: called {path} outside contract endpoint family {family}"
        )


# ── 双腿 harness ──────────────────────────────────────────────────────────────


class RecordedCall:
    """统一的出网记录:legacy=urlopen(body=JSON 请求体);gateway=request_json
    (body=payload,files=multipart)。path 一律相对各自 base。"""

    def __init__(self, *, method: str, path: str, body=None, files=None, form_data=None, raw=None, headers=None):
        self.method = method
        self.path = path
        self.body = body
        self.files = files
        self.form_data = form_data
        self.headers = headers or {}
        # legacy multipart upload: the raw request bytes (the reference image).
        self.raw = raw


_TRANSLATE_PREFIX = "/tools/v1/image/translate/"
_TRANSLATED_REF = "media:" + "e" * 32 + "/product_en.jpg"


def _translate_answer(path: str, data: dict | None = None) -> dict:
    """hc-1376, the platform's wire shapes: check, a submit (running), then the job (done)."""
    if path.endswith("/check"):
        return {"ok": True, "image_translate": {"enabled": True, "configured": True, "per_minute": 1.0}}
    if path.endswith("/jobs"):
        return {"ok": True, "job_id": "t1", "status": "running", "elapsed_seconds": 0, "poll_after_seconds": 0,
                "starts_in_seconds": 0.0}
    done = data if data is not None else {
        "translated": True, "model": "qwen-mt-image-2.0", "source_lang": "auto", "target_lang": "en", "terms": 0,
        "keep_subject_text": True, "images_billed": 1, "queued_seconds": 0.0, "image_ref": _TRANSLATED_REF,
        "image_url": "https://apex.test/api/v1/media/image/tok", "file_name": "product_en.jpg", "width": 800,
        "height": 800, "file_size_bytes": 1,
    }
    return {"ok": True, "job_id": "t1", "status": "done", "elapsed_seconds": 3, "data": done}


class LegacyHarness:
    leg = "legacy"

    def __init__(self, monkeypatch, tmp_path):
        self.calls: list[RecordedCall] = []
        self.tmp_path = tmp_path
        self.monkeypatch = monkeypatch
        # hc-1054: the analysis tools wait between job reads; the probes never sleep.
        monkeypatch.setattr("time.sleep", lambda _seconds: None)
        monkeypatch.setenv("TOOLS_GATEWAY_DISABLED", "1")
        monkeypatch.delenv("TOOLS_GATEWAY_BASE", raising=False)
        monkeypatch.delenv("TOOLS_GATEWAY_KEY", raising=False)
        monkeypatch.setenv("HERMES_PLATFORM_API_BASE", LEGACY_BASE)
        monkeypatch.setenv("API_SERVER_KEY", "legacy-key")
        harness = self

        class _Response:
            def __init__(self, body: dict):
                self._body = json.dumps(body, ensure_ascii=False).encode("utf-8")

            def read(self):
                return self._body

            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False

        def _fake_urlopen(request, timeout=None):
            assert request.full_url.startswith(LEGACY_BASE), request.full_url
            path = request.full_url[len(LEGACY_BASE):]
            multipart = "multipart/form-data" in (request.get_header("Content-type") or "")
            body = json.loads(request.data.decode("utf-8")) if request.data and not multipart else None
            headers = dict(request.header_items())
            harness.calls.append(
                RecordedCall(method=request.get_method(), path=path, body=body, raw=request.data, headers=headers)
            )
            answer = harness._canned(path)
            if isinstance(answer, BaseException):
                raise answer
            return _Response(answer)

        monkeypatch.setattr("urllib.request.urlopen", _fake_urlopen)
        stub_breakdown(monkeypatch, REGISTRY["video_breakdown"]["handler"])

    @staticmethod
    def _canned(path: str) -> dict:
        if path.startswith(_VH_JOB_PATHS):
            return _analysis_answer(path)
        if path.startswith(_TRANSLATE_PREFIX):
            return _translate_answer(path)
        if "/media/batch/status/" in path:
            return {"ok": True, "job_id": "j1", "status": "completed", "product": None}
        if path.endswith("/media/batch/submit"):
            return {"ok": True, "job_id": "j1", "status": "queued"}
        if path.endswith("/media/transcribe"):
            return {"ok": True, "transcript": "", "title": ""}
        return {"ok": True}

    def probe_args(self, tool_name: str) -> dict:
        return dict(PROBES[tool_name])

    def invoke(self, tool_name: str, args: dict) -> tuple[dict, list[RecordedCall]]:
        before = len(self.calls)
        raw = REGISTRY[tool_name]["handler"](args)
        return json.loads(raw), self.calls[before:]

    def invoke_raw(self, tool_name: str, args: dict) -> tuple[str, list[RecordedCall]]:
        before = len(self.calls)
        raw = REGISTRY[tool_name]["handler"](args)
        return raw, self.calls[before:]


class GatewayHarness:
    leg = "gateway"

    def __init__(self, monkeypatch, tmp_path):
        self.calls: list[RecordedCall] = []
        self.tmp_path = tmp_path
        self.monkeypatch = monkeypatch
        self.download_media_fails = False
        # hc-1054: what the analysis tools did on this machine (the proxy, the direct upload).
        self.proxied: list[Path] = []
        self.puts: list[tuple[str, Path, int]] = []
        monkeypatch.delenv("TOOLS_GATEWAY_DISABLED", raising=False)
        monkeypatch.setenv("TOOLS_GATEWAY_BASE", GATEWAY_BASE)
        monkeypatch.setenv("TOOLS_GATEWAY_KEY", GATEWAY_KEY)
        gateway_module = _gateway_module()
        harness = self

        def _fake_request_json(method, path, payload=None, *, timeout=90, files=None, form_data=None, headers=None):
            harness.calls.append(
                RecordedCall(
                    method=method,
                    path=path,
                    body=payload,
                    files=files,
                    form_data=form_data,
                    headers=headers,
                )
            )
            answer = harness._canned(path)
            if isinstance(answer, BaseException):
                raise answer
            return answer

        def _fake_download_media(url, *, headers=None, timeout=600, filename_hint=""):
            if harness.download_media_fails:
                raise gateway_module.GatewayError("direct link fetch failed (test)")
            downloaded = harness.tmp_path / "downloaded.mp4"
            downloaded.write_bytes(b"fake-media")
            return downloaded

        monkeypatch.setattr(gateway_module, "request_json", _fake_request_json)
        monkeypatch.setattr(gateway_module, "download_media", _fake_download_media)
        monkeypatch.setattr(gateway_module.time, "sleep", lambda _s: None)  # hc-978 poll gaps
        # 桌面最保守形态:无 ffmpeg → 抽音轨失败 → 原文件上传(hc-560 已知语境)。
        monkeypatch.setattr(gateway_module, "extract_audio_for_asr", lambda _p, **_kw: None)
        self._install_analysis_fakes(monkeypatch, gateway_module)
        stub_breakdown(monkeypatch, REGISTRY["video_breakdown"]["handler"])

    def _install_analysis_fakes(self, monkeypatch, gateway_module):
        """hc-1054: the proxy and the PUT stand in for ffmpeg and storage; each records."""
        import plugins.apexnodes_video_analysis as analysis

        harness = self

        def _fake_make_proxy(_ffmpeg, source):
            assert any(c.path == "/tools/v1/video/analysis/check" for c in harness.calls), (
                "the account's limits are read before any transcoding"
            )
            harness.proxied.append(Path(source))
            proxy = harness.tmp_path / "proxy.mp4"
            proxy.write_bytes(b"proxy-bytes")
            return proxy

        def _fake_put(put_url, source, size, *, timeout):
            harness.puts.append((put_url, Path(source), size))

        monkeypatch.setattr(analysis, "bundled_ffmpeg", lambda: "/opt/apex/ffmpeg")
        monkeypatch.setattr(analysis, "duration_seconds", lambda _ffmpeg, _path: 3600.0)
        monkeypatch.setattr(analysis, "make_proxy", _fake_make_proxy)
        monkeypatch.setattr(gateway_module, "_put_presigned", _fake_put)
    @staticmethod
    def _canned(path: str) -> dict:
        if path.startswith(_VH_JOB_PATHS):
            return _analysis_answer(path)
        if path.startswith(_TRANSLATE_PREFIX):
            return _translate_answer(path)
        # 按服务端真实线形 can 响应(app/routers/tools_gateway.py):
        # /social/{p}/{action}、/video/generate = {ok, data, cost_cents} 信封;
        # /asr/transcribe、/social/batch/* = 平铺。hc-978:转写是 /asr/jobs 提交(running)
        # 加一次轮询(done,字段同 /asr/transcribe);视频同样是 /video/jobs 提交加轮询
        # (done 带 /video/generate 的 {data, cost_cents})。
        if path.startswith("/tools/v1/video/jobs"):
            return _video_answer(path, {"data": {"video_url": "https://cdn.example/o.mp4"}, "cost_cents": 40})
        if path.startswith("/tools/v1/image/jobs"):
            # hc-1190: the image job, the same wire (its first poll comes a second later).
            if path == "/tools/v1/image/jobs":
                return {"ok": True, "job_id": "j1", "status": "running", "poll_after_seconds": 0}
            return {"ok": True, "job_id": "j1", "status": "done", "data": {"image_url": "https://cdn.example/i.png"}, "cost_cents": 0}
        if path.startswith("/tools/v1/asr/"):
            return _asr_answer(path, {"ok": True, "text": "转写正文", "duration_seconds": 3.0, "cost_cents": 8})
        if path == "/tools/v1/social/batch/submit":
            return {"ok": True, "async_delivery": False, "job_id": "j1", "status": "queued"}
        if path.startswith("/tools/v1/social/batch/status/"):
            return {"ok": True, "job_id": "j1", "status": "completed", "product": None}
        if path.endswith("/download"):
            return {
                "ok": True,
                "data": {"title": "标题", "download_url": "https://cdn.example/v.mp4"},
                "cost_cents": 3,
            }
        if path == "/tools/v1/video/generate":
            return {
                "ok": True,
                "data": {"video_url": "https://cdn.example/o.mp4"},
                "cost_cents": 40,
            }
        return {"ok": True, "data": {"items": []}, "cost_cents": 1}

    def probe_args(self, tool_name: str) -> dict:
        if tool_name == "media_transcribe":
            # url 形态:一次探针同时走 download 解析 + ASR 上传两个端点族成员。
            return {"url": SHARE_URL}
        if tool_name in ANALYSIS_TOOLS:
            # hc-1054: the Desktop analyses a file on this computer.
            original = self.tmp_path / "long.mp4"
            original.write_bytes(b"original-bytes")
            return {**PROBES[tool_name], "source": str(original)}
        return dict(PROBES[tool_name])

    def invoke(self, tool_name: str, args: dict) -> tuple[dict, list[RecordedCall]]:
        before = len(self.calls)
        raw = REGISTRY[tool_name]["handler"](args)
        return json.loads(raw), self.calls[before:]

    def invoke_raw(self, tool_name: str, args: dict) -> tuple[str, list[RecordedCall]]:
        before = len(self.calls)
        raw = REGISTRY[tool_name]["handler"](args)
        return raw, self.calls[before:]


@pytest.fixture
def legacy(monkeypatch, tmp_path) -> LegacyHarness:
    return LegacyHarness(monkeypatch, tmp_path)


@pytest.fixture
def gateway(monkeypatch, tmp_path) -> GatewayHarness:
    return GatewayHarness(monkeypatch, tmp_path)


# ── ① 指纹 + 版本(同步纪律的机器面)───────────────────────────────────────────


def test_contract_fingerprint_and_version_pinned():
    digest = hashlib.sha256(CONTRACT_PATH.read_bytes()).hexdigest()
    assert digest == EXPECTED_CONTRACT_SHA256, (
        "契约金样例被修改但指纹未更新。同步纪律:bump contract_version,"
        "在 cloud 与 fork 两仓成对 PR 里同时更新 JSON 与 EXPECTED_CONTRACT_SHA256"
        f"(新指纹 {digest});单一事实源在 hermes-cloud。"
    )
    assert CONTRACT["contract_version"] == EXPECTED_CONTRACT_VERSION


# ── ② 注册面:插件 → 工具集合 ─────────────────────────────────────────────────


@pytest.mark.parametrize("plugin_name", sorted(CONTRACT["plugins"]))
def test_registered_tool_set_matches_contract(plugin_name):
    assert set(REGISTRY_BY_PLUGIN[plugin_name]) == set(CONTRACT["plugins"][plugin_name])


def test_contract_covers_exactly_the_shared_tool_surface():
    contract_tools = set(CONTRACT["tools"])
    assert contract_tools == set(REGISTRY)
    assert contract_tools == {t for tools in CONTRACT["plugins"].values() for t in tools}
    # hc-563 冻结在 14;hc-600 有意加入四个洞察工具(contract_version 3)。这个数字是
    # 漂移绊线,只能与 contract_version 一起动 —— 与 cloud 侧同一断言保持一致。
    # hc-1143 social_api (v14), hc-1136 video_breakdown (v15), write_draft (v19), hc-1220 find_music (v20),
    # hc-1376 translate_image (v22).
    assert len(contract_tools) == 25
    assert set(PROBES) == contract_tools


# ── ③ schema 投影 ─────────────────────────────────────────────────────────────


@pytest.mark.parametrize("tool_name", sorted(CONTRACT["tools"]))
def test_schema_projection_matches_contract(tool_name):
    projected = project_schema(REGISTRY[tool_name]["schema"])
    assert projected == CONTRACT["tools"][tool_name]["schema"], (
        f"{tool_name}: 注册 schema 投影偏离金样例——若是有意上新,"
        "走双仓契约同步 PR(见文件头纪律)。"
    )
    assert REGISTRY[tool_name]["schema"]["name"] == tool_name


# ── ④ 端点族(fork 双腿都锁)──────────────────────────────────────────────────


@pytest.mark.parametrize("tool_name", sorted(CONTRACT["tools"]))
def test_legacy_endpoints_stay_in_contract_family(legacy, tool_name):
    _result, calls = legacy.invoke(tool_name, legacy.probe_args(tool_name))
    assert_paths_in_family(
        [c.path for c in calls], CONTRACT["tools"][tool_name]["endpoints"]["legacy"], tool_name
    )


@pytest.mark.parametrize("tool_name", sorted(CONTRACT["tools"]))
def test_gateway_endpoints_stay_in_contract_family(gateway, tool_name):
    _result, calls = gateway.invoke(tool_name, gateway.probe_args(tool_name))
    assert_paths_in_family(
        [c.path for c in calls], CONTRACT["tools"][tool_name]["endpoints"]["gateway"], tool_name
    )


# ── ⑤ behaviors(每个行为键 × 契约声明的每条腿)────────────────────────────────


def _check_routed_intent_passthrough(h, tool_name, _spec):
    stamped = h.probe_args(tool_name)
    stamped["routed_intent"] = "hc563_probe"
    _result, calls = h.invoke(tool_name, stamped)
    assert calls and calls[-1].body["routed_intent"] == "hc563_probe"
    _result, plain_calls = h.invoke(tool_name, h.probe_args(tool_name))
    assert all("routed_intent" not in (c.body or {}) for c in plain_calls), (
        f"{tool_name}: 未命中路由时不得注入 routed_intent(缺省字段不补)"
    )


def _check_delivery_format_normalized_passthrough(h, tool_name, _spec):
    args = h.probe_args(tool_name)
    args["delivery_format"] = " XLSX "
    _result, calls = h.invoke(tool_name, args)
    assert calls[-1].body["delivery_format"] == "xlsx"  # 归一化小写后透传
    _result, plain_calls = h.invoke(tool_name, h.probe_args(tool_name))
    assert plain_calls[-1].body["delivery_format"] is None  # 显式 None,不造默认值


def _check_force_refresh_passthrough(h, tool_name, _spec):
    args = h.probe_args(tool_name)
    args["force_refresh"] = True
    _result, calls = h.invoke(tool_name, args)
    asr_call = next(call for call in reversed(calls) if _submits_transcription(call.path))
    if h.leg == "gateway" and asr_call.files is not None:
        assert asr_call.form_data == {"force_refresh": "true"}
    else:
        assert asr_call.body["force_refresh"] is True

    _result, plain_calls = h.invoke(tool_name, h.probe_args(tool_name))
    plain_asr = next(call for call in reversed(plain_calls) if _submits_transcription(call.path))
    assert "force_refresh" not in (plain_asr.body or {})
    assert not plain_asr.form_data


def _required_args_check(error_args: dict):
    def check(h, tool_name, _spec):
        result, calls = h.invoke(tool_name, dict(error_args))
        assert "error" in result, f"{tool_name}: 缺必要参数必须显式报错"
        assert not calls, f"{tool_name}: 缺必要参数不得出网"

    return check


def _check_instruction_decoration(h, tool_name, _spec):
    result, _calls = h.invoke(tool_name, h.probe_args(tool_name))
    assert "_instruction" in result  # 状态结果面带给模型的下一步指令


def _check_aspect_ratio_defaults_landscape(h, tool_name, _spec):
    _result, calls = h.invoke(tool_name, h.probe_args(tool_name))
    # The call that carries the generation (the gateway polls after it, without a body).
    generate = [c for c in calls if isinstance(c.body, dict)]
    assert generate[-1].body["aspect_ratio"] == "landscape"


def _check_asr_upload_modes(h, tool_name, spec):
    assert h.leg == "gateway"
    video = h.tmp_path / "clip.mp4"
    video.write_bytes(b"fake-bytes")
    _result, calls = h.invoke(tool_name, {"video_path": str(video)})
    asr_calls = [c for c in calls if c.path.startswith("/tools/v1/asr/")]
    assert asr_calls, f"{tool_name}: gateway 腿未发出任何 /tools/v1/asr/* 调用"
    call = asr_calls[0]
    if call.files is not None:
        mode = "multipart-file"
    elif isinstance(call.body, dict) and "media_url" in call.body:
        mode = "json-media-url"
    else:
        mode = "presign-json"
    assert mode in spec["allowed_modes"], (
        f"{tool_name}: ASR 上传形态 {mode} 不在契约允许集 {spec['allowed_modes']}"
    )


def _check_gateway_platform_fallback_douyin(h, tool_name, spec):
    assert h.leg == "gateway"
    _result, calls = h.invoke(tool_name, {"image_urls": ["https://cdn.example/a.jpg"]})
    assert calls[-1].path == f"/tools/v1/social/{spec['fallback_platform']}/image-ocr"


def _check_no_foreign_paths_in_result(h, tool_name, spec):
    assert h.leg == "gateway"
    poison = spec["poison_path"]

    def canned_with_poison(path: str) -> dict:
        if path.startswith("/tools/v1/video/jobs"):
            data = {"video_url": "https://cdn.example/o.mp4", "video_path": poison, "media_tag": f"MEDIA:{poison}"}
            return _video_answer(path, {"data": data, "cost_cents": 40})
        return GatewayHarness._canned(path)

    h._canned = canned_with_poison  # type: ignore[method-assign]
    # a) 直链本地落地成功:结果面只允许本机路径。
    raw, _calls = h.invoke_raw(tool_name, h.probe_args(tool_name))
    result = json.loads(raw)
    assert poison not in raw, f"{tool_name}: master 本机路径泄入桌面结果面"
    assert result["video_path"].startswith(str(h.tmp_path))
    assert result["media_tag"] == f"MEDIA:{result['video_path']}"
    # b) 本地落地失败:只保留 video_url,绝不回退到 master 路径。
    h.download_media_fails = True
    raw, _calls = h.invoke_raw(tool_name, h.probe_args(tool_name))
    result = json.loads(raw)
    assert poison not in raw
    assert "video_path" not in result and "media_tag" not in result
    assert result["video_url"] == "https://cdn.example/o.mp4"


class _GatewayHttpResponse:
    """Enough of an httpx.Response for the real _error_from_response mapping."""

    def __init__(self, status_code: int, body: dict):
        self.status_code = status_code
        self._body = body
        self.text = json.dumps(body, ensure_ascii=False)

    def json(self):
        return self._body


def _video_answer(path: str, result: dict) -> dict:
    """Gateway wire shape of a video job: the submit answers running, the poll answers
    done with /video/generate's ``{data, cost_cents}``."""
    if path == "/tools/v1/video/jobs":
        return {"ok": True, "job_id": "j1", "status": "running", "poll_after_seconds": 5}
    return {"ok": True, "job_id": "j1", "status": "done", **result}


def _submits_transcription(path: str) -> bool:
    """The call that carries the transcription's body: legacy /media/transcribe, the
    gateway's synchronous /asr/transcribe, or the hc-978 job submit."""
    return path.endswith("/transcribe") or path == "/tools/v1/asr/jobs"


def _answers_transcription(path: str) -> bool:
    """The call whose answer is the transcription: the hc-978 job poll on the gateway."""
    return path.endswith("/transcribe") or path.startswith("/tools/v1/asr/jobs/")


def _asr_answer(path: str, result: dict | None = None, *, failure: tuple[int, dict] | None = None) -> dict:
    """Gateway wire shape (hc-978): the submit answers running, the poll answers done
    with ``result`` or failed with what /asr/transcribe would have answered."""
    if path == "/tools/v1/asr/jobs":
        return {"ok": True, "job_id": "j1", "status": "running", "poll_after_seconds": 5, "max_wait_seconds": 1800}
    if not path.startswith("/tools/v1/asr/jobs/"):
        return dict(result or {})
    if failure is not None:
        status, body = failure
        return {"ok": False, "job_id": "j1", "status": "failed", "error": {"status_code": status, "detail": body.get("detail")}}
    return {"job_id": "j1", "status": "done", **(result or {})}


def _transcribe_http_error(h, path: str, status: int, body: dict) -> Exception:
    """The error each leg's transport raises for an HTTP status on the transcribe call."""
    if h.leg == "legacy":
        raw = io.BytesIO(json.dumps(body, ensure_ascii=False).encode("utf-8"))
        return urllib.error.HTTPError(LEGACY_BASE + path, status, "error", {}, raw)
    # Gateway: the real HTTP → GatewayError mapping, not a hand-built exception.
    return _gateway_module()._error_from_response(_GatewayHttpResponse(status, body), path=path)


def _check_no_speech_is_success(h, tool_name, _spec):
    no_speech = {"detail": {"code": "asr_no_speech", "message": "音频中未检测到人声（45000003）",
                            "terminal_fallback_allowed": False}}

    def answer_with(status: int, body: dict):
        def canned(path: str):
            if path.endswith("/transcribe"):
                raise _transcribe_http_error(h, path, status, body)
            if path.startswith("/tools/v1/asr/jobs"):  # hc-978: the verdict comes back on the poll
                return _asr_answer(path, failure=(status, body))
            return type(h)._canned(path)
        return canned

    h._canned = answer_with(422, no_speech)  # type: ignore[method-assign]
    raw, calls = h.invoke_raw(tool_name, h.probe_args(tool_name))
    result = json.loads(raw)
    assert calls and _answers_transcription(calls[-1].path)
    assert "error" not in result
    assert (result["ok"], result["speech"], result["transcript"]) == (True, False, "")
    assert result["speech_note"]
    assert _detect_tool_failure(tool_name, raw) == (False, "")

    h._canned = answer_with(422, {"detail": {"code": "unsupported_audio_format", "message": "格式不支持"}})  # type: ignore[method-assign]
    assert "error" in h.invoke(tool_name, h.probe_args(tool_name))[0]

    h._canned = type(h)._canned  # type: ignore[method-assign]
    if h.leg == "gateway":  # the gateway's canned ASR answer carries text; legacy's is empty
        assert h.invoke(tool_name, h.probe_args(tool_name))[0]["speech"] is True


_TIMED_SEGMENTS = [
    {"text": "大家好", "start_time": 320, "end_time": 1180,
     "words": [{"text": "大家", "start_time": 320, "end_time": 800}, {"text": "好", "start_time": 800, "end_time": 1180}]},
    {"text": "开始吧", "start_time": 1500, "end_time": 2600, "words": []},
]


def _check_segments_file_handoff(h, tool_name, _spec):
    def answer_with(segments):
        def canned(path: str):
            if not (path.endswith("/transcribe") or path.startswith("/tools/v1/asr/jobs")):
                return type(h)._canned(path)
            if h.leg == "legacy":  # master /media/transcribe body
                return {"ok": True, "transcript": "大家好开始吧", "title": "", "segments": segments}
            return _asr_answer(path, {"ok": True, "text": "大家好开始吧", "duration_seconds": 2.6, "segments": segments})
        return canned

    h._canned = answer_with(_TIMED_SEGMENTS)  # type: ignore[method-assign]
    raw, calls = h.invoke_raw(tool_name, h.probe_args(tool_name))
    result = json.loads(raw)
    assert calls and _answers_transcription(calls[-1].path)
    assert "segments" not in result, "timing must not ride inline in the result"
    assert result["segments_summary"] == {"count": 2, "word_count": 2, "first_start_ms": 320, "last_end_ms": 2600}
    segments_path = Path(result["segments_path"])
    assert segments_path.parent == Path(os.environ["HERMES_HOME"]) / "cache" / "documents"
    assert json.loads(segments_path.read_text(encoding="utf-8")) == _TIMED_SEGMENTS

    for absent in (None, []):
        h._canned = answer_with(absent)  # type: ignore[method-assign]
        result = h.invoke(tool_name, h.probe_args(tool_name))[0]
        assert result["segments_summary"] == {"count": 0}
        assert "segments_path" not in result and "segments" not in result


def _check_transcript_readback_file(h, tool_name, _spec):
    """hc-1189: two calls in a row (A, then B); each call's .txt holds its own text and shares
    its stem with that call's .segments.json and .docx, so the file the user could not open
    leads back to the same call. The .docx half needs python-docx (CI installs it)."""
    h.monkeypatch.setenv("WEIXIN_TOKEN", "wx-entry")  # a non-Feishu IM entry renders the .docx
    renders_docx = importlib.util.find_spec("docx") is not None

    def answer_with(text):
        def canned(path: str):
            if not (path.endswith("/transcribe") or path.startswith("/tools/v1/asr/jobs")):
                return type(h)._canned(path)
            if h.leg == "legacy":  # master /media/transcribe body
                return {"ok": True, "transcript": text, "title": "", "segments": _TIMED_SEGMENTS}
            return _asr_answer(path, {"ok": True, "text": text, "duration_seconds": 2.6, "segments": _TIMED_SEGMENTS})
        return canned

    answers = {"A": "第一条视频的原话。说完了。", "B": "第二条视频的原话，换了个话题。也说完了。"}
    results = {}
    for name, text in answers.items():
        h._canned = answer_with(text)  # type: ignore[method-assign]
        results[name] = h.invoke(tool_name, h.probe_args(tool_name))[0]
    for name, text in answers.items():
        result = results[name]
        text_path = Path(result["transcript_text_path"])
        assert text_path.parent == Path(os.environ["HERMES_HOME"]) / "cache" / "documents"
        assert Path(result["segments_path"]).name == text_path.stem + ".segments.json"
        assert "".join(text_path.read_text(encoding="utf-8").split()) == "".join(text.split())
        if renders_docx:
            assert text_path == Path(result["transcript_doc_path"]).with_suffix(".txt")
    assert results["A"]["transcript_text_path"] != results["B"]["transcript_text_path"]

    h._canned = answer_with("")  # type: ignore[method-assign]
    assert "transcript_text_path" not in h.invoke(tool_name, h.probe_args(tool_name))[0]


_REF_A = "media:" + "a" * 32 + "/image_1.png"
_REF_UPLOADED = "media:" + "f" * 32 + "/ref_1.png"
_UPLOAD_PATHS = {"legacy": "/media/reference-upload", "gateway": "/tools/v1/media/reference-upload"}
# The call that carries the generation's body: the gateway's job submit.
_GENERATE_PATHS = {"legacy": "/media/video-generate", "gateway": "/tools/v1/video/jobs"}


def _images_answers(h, *, supported: bool = True, upload: object = None):
    """Canned answers for a call with input images on this leg: the check (with or
    without ``input_images.supported``) and the reference upload."""

    def canned(path: str):
        if path.endswith("/check"):
            section = {"configured": True, "serving": True, "legs": {}}
            if supported:
                section["input_images"] = {"supported": True}
            # gateway: /tools/v1/check carries the video section; legacy: the section itself.
            return {"ok": True, "video": section} if h.leg == "gateway" else {"ok": True, **section}
        if path == _UPLOAD_PATHS[h.leg]:
            if upload is not None:
                return upload
            ref = {"image_ref": _REF_UPLOADED}
            return {"ok": True, "data": ref} if h.leg == "gateway" else {"ok": True, **ref}
        return type(h)._canned(path)

    return canned


def _upload_error(h, status: int, message: str) -> Exception:
    body = {"detail": {"code": "x", "message": message}}
    if h.leg == "legacy":
        raw = io.BytesIO(json.dumps(body, ensure_ascii=False).encode("utf-8"))
        return urllib.error.HTTPError(LEGACY_BASE + _UPLOAD_PATHS["legacy"], status, "error", {}, raw)
    return _gateway_module()._error_from_response(_GatewayHttpResponse(status, body), path=_UPLOAD_PATHS["gateway"])


def _uploaded_bytes(call) -> bytes:
    if call.raw is not None:
        return call.raw
    return call.files["file"][1]


def _check_images_forwarded_as_refs(h, tool_name, _spec):
    h._canned = _images_answers(h)  # type: ignore[method-assign]
    shot = h.tmp_path / "shot.png"
    shot.write_bytes(b"\x89PNG-local-shot")
    args = {
        "prompt": "x",
        "images": [
            {"source": _REF_A, "role": "reference", "kind": "person"},
            {"source": str(shot), "role": "reference"},
        ],
    }
    _result, calls = h.invoke(tool_name, args)
    uploads = [c for c in calls if c.path == _UPLOAD_PATHS[h.leg]]
    assert len(uploads) == 1 and b"\x89PNG-local-shot" in _uploaded_bytes(uploads[0]), "the local file goes up as bytes"
    generate = [c for c in calls if c.path == _GENERATE_PATHS[h.leg]]
    assert len(generate) == 1
    assert generate[0].body["images"] == [
        {"ref": _REF_A, "role": "reference", "kind": "person"},
        {"ref": _REF_UPLOADED, "role": "reference"},
    ]
    assert generate[0].body["rights_confirmed"] is False, "only an explicit true confirms"
    h._canned = type(h)._canned  # type: ignore[method-assign]
    _result, plain_calls = h.invoke(tool_name, h.probe_args(tool_name))
    plain = next(c for c in plain_calls if c.path == _GENERATE_PATHS[h.leg])
    assert "images" not in plain.body and "rights_confirmed" not in plain.body


def _check_images_require_server_support(h, tool_name, _spec):
    h._canned = _images_answers(h, supported=False)  # type: ignore[method-assign]
    result, calls = h.invoke(tool_name, {"prompt": "x", "images": [{"source": _REF_A, "role": "first_frame"}]})
    assert "error" in result
    assert all(c.method == "GET" for c in calls), "no upload and no generate call without confirmed support"


def _check_submit_then_poll(h, tool_name, _spec):
    """hc-1000: no single request waits for the render; an old gateway without
    /video/jobs still gets the synchronous call."""
    assert h.leg == "gateway"
    result, calls = h.invoke(tool_name, h.probe_args(tool_name))
    assert result["video_url"] == "https://cdn.example/o.mp4"
    sent = [(c.method, c.path) for c in calls]
    assert ("POST", "/tools/v1/video/generate") not in sent, "a single request waits for the render"
    (submit,) = [c for c in calls if (c.method, c.path) == ("POST", "/tools/v1/video/jobs")]
    assert submit.headers.get("Idempotency-Key"), "every generation is named, so a resend never renders twice"
    assert ("GET", "/tools/v1/video/jobs/j1") in sent

    not_found = _gateway_module().GatewayError("HTTP 404", status=404)

    def old_gateway(path: str):
        if path == "/tools/v1/video/jobs":
            return not_found
        if path == "/tools/v1/video/generate":
            return {"ok": True, "data": {"video_url": "https://cdn.example/o.mp4"}, "cost_cents": 40}
        return type(h)._canned(path)

    h._canned = old_gateway  # type: ignore[method-assign]
    result, calls = h.invoke(tool_name, h.probe_args(tool_name))
    h._canned = type(h)._canned  # type: ignore[method-assign]
    assert result["video_url"] == "https://cdn.example/o.mp4"
    assert [c.path for c in calls if c.method == "POST"] == ["/tools/v1/video/jobs", "/tools/v1/video/generate"]


def _check_images_never_dropped_on_upload_failure(h, tool_name, _spec):
    h._canned = _images_answers(h, upload=_upload_error(h, 503, "上传通道不可用"))  # type: ignore[method-assign]
    shot = h.tmp_path / "shot.png"
    shot.write_bytes(b"\x89PNG")
    result, calls = h.invoke(tool_name, {"prompt": "x", "images": [{"source": str(shot), "role": "first_frame"}]})
    assert "error" in result and "上传通道不可用" in result["error"]
    assert not [c for c in calls if c.path == _GENERATE_PATHS[h.leg]], "never generated without the image"


_AUDIO_REF = "media:" + "b" * 32 + "/ref_audio_1.mp3"
_AUDIO_UPLOADED = "media:" + "e" * 32 + "/ref_audio_1.mp3"
_AUDIO_UPLOAD_PATHS = {"legacy": "/media/reference-audio-upload", "gateway": "/tools/v1/media/reference-audio-upload"}


def _audio_answers(h, *, supported: bool = True, upload: object = None):
    """hc-1222: canned answers for a call with reference audio on this leg: the check (with
    or without ``reference_audio.supported``) and the reference-audio upload."""

    def canned(path: str):
        if path.endswith("/check"):
            section = {"configured": True, "serving": True, "legs": {}}
            if supported:
                section["reference_audio"] = {"supported": True}
            return {"ok": True, "video": section} if h.leg == "gateway" else {"ok": True, **section}
        if path == _AUDIO_UPLOAD_PATHS[h.leg]:
            if upload is not None:
                return upload
            ref = {"audio_ref": _AUDIO_UPLOADED}
            return {"ok": True, "data": ref} if h.leg == "gateway" else {"ok": True, **ref}
        return type(h)._canned(path)

    return canned


def _audio_upload_error(h, status: int, message: str) -> Exception:
    body = {"detail": {"code": "x", "message": message}}
    path = _AUDIO_UPLOAD_PATHS[h.leg]
    if h.leg == "legacy":
        raw = io.BytesIO(json.dumps(body, ensure_ascii=False).encode("utf-8"))
        return urllib.error.HTTPError(LEGACY_BASE + path, status, "error", {}, raw)
    return _gateway_module()._error_from_response(_GatewayHttpResponse(status, body), path=path)


def _local_voice(h) -> Path:
    """text_to_speech's file on this computer: it goes up as bytes."""
    clip = h.tmp_path / "audio_cache" / "tts_1.mp3"
    clip.parent.mkdir(parents=True, exist_ok=True)
    clip.write_bytes(b"ID3-local-voice")
    return clip


def _check_reference_audio_forwarded_as_refs(h, tool_name, _spec):
    h._canned = _audio_answers(h)  # type: ignore[method-assign]
    clip = _local_voice(h)
    args = {"prompt": "x", "model": "MiniMax-H3", "reference_audio": [{"source": _AUDIO_REF}, {"source": f"MEDIA:{clip}"}]}
    _result, calls = h.invoke(tool_name, args)
    uploads = [c for c in calls if c.path == _AUDIO_UPLOAD_PATHS[h.leg]]
    assert len(uploads) == 1 and b"ID3-local-voice" in _uploaded_bytes(uploads[0]), "the local clip goes up as bytes"
    generate = [c for c in calls if c.path == _GENERATE_PATHS[h.leg]]
    assert len(generate) == 1
    assert generate[0].body["reference_audio"] == [{"ref": _AUDIO_REF}, {"ref": _AUDIO_UPLOADED}]
    h._canned = type(h)._canned  # type: ignore[method-assign]
    _result, plain_calls = h.invoke(tool_name, h.probe_args(tool_name))
    plain = next(c for c in plain_calls if c.path == _GENERATE_PATHS[h.leg])
    assert "reference_audio" not in plain.body


def _check_reference_audio_requires_server_support(h, tool_name, _spec):
    h._canned = _audio_answers(h, supported=False)  # type: ignore[method-assign]
    result, calls = h.invoke(tool_name, {"prompt": "x", "reference_audio": [{"source": _AUDIO_REF}]})
    h._canned = type(h)._canned  # type: ignore[method-assign]
    assert "error" in result
    assert all(c.method == "GET" for c in calls), "no upload and no generate call without confirmed support"


def _check_reference_audio_never_dropped_on_upload_failure(h, tool_name, _spec):
    h._canned = _audio_answers(h, upload=_audio_upload_error(h, 503, "上传通道不可用"))  # type: ignore[method-assign]
    clip = _local_voice(h)
    result, calls = h.invoke(tool_name, {"prompt": "x", "reference_audio": [{"source": str(clip)}]})
    h._canned = type(h)._canned  # type: ignore[method-assign]
    assert "error" in result and "上传通道不可用" in result["error"]
    assert not [c for c in calls if c.path == _GENERATE_PATHS[h.leg]], "never generated without the voice"


_VH_DIR = "media:" + "c" * 32
_VH_JOB_PATHS = ("/tools/v1/video/highlights/", "/tools/v1/video/moments/", "/tools/v1/video/analysis/")


def _analysis_answer(path: str, *, eta: float = 10_000, preview_path: str | None = None, enabled: bool = True) -> dict:
    """hc-1054, the platform's wire shapes (apex-nodes docs/TOOLS-GATEWAY-API.md §4.7). A
    submit answers queued with ``eta``: past the tool's wait by default, so a probe submits
    once; a small ``eta`` makes the tool read the job, which has succeeded."""
    if path.endswith("/video/analysis/check"):
        view = {"enabled": enabled, "direct_upload_available": True, "max_source_minutes": 120, "source_max_bytes": 1 << 30}
        return {"ok": True, "video_analysis": view}
    if path.endswith("/video/analysis/upload-url"):
        return {"ok": True, "upload_id": "u1.mp4", "put_url": "https://cos.test/put", "expires_in": 3600}
    kind = "moments" if "/moments/" in path else "highlights"
    if path.endswith("/cancel"):
        error = {"status_code": 409, "detail": {"code": "video_analysis_cancelled", "message": "这个任务已取消。"}}
        return {"ok": False, "job_id": "j1", "kind": kind, "status": "cancelled", "error": error}
    if path.endswith("/jobs"):
        return {"ok": True, "job_id": "j1", "kind": kind, "status": "queued", "queue_position": 0, "eta_seconds": eta,
                "poll_after_seconds": 10, "async_delivery": False}
    report = {"matches": [{"timestamp": 12.5, "score": 0.31}]} if kind == "moments" else {
        "segments": [{"start": 12.0, "end": 20.0, "duration": 8.0, "score": 0.8}]}
    thumb = "moment_01.jpg" if kind == "moments" else "thumb_01.jpg"
    data = {
        "kind": kind,
        "report": report,
        "report_ref": f"{_VH_DIR}/{'moments' if kind == 'moments' else 'report'}.json",
        "thumbnails": [{"name": thumb, "ref": f"{_VH_DIR}/{thumb}", "url": f"https://apex.test/api/v1/media/image/{thumb}"}],
        "preview": None,
    }
    if preview_path:
        data["preview"] = {"ref": f"{_VH_DIR}/preview.mp4", "url": "https://apex.test/api/v1/media/video/p1",
                           "path": preview_path, "media_tag": f"MEDIA:{preview_path}"}
        data["preview_notice"] = "预览片可能会卡。"
    return {"ok": True, "job_id": "j1", "kind": kind, "status": "succeeded",
            "source": {"name": "long.mp4", "seconds": 3600.0, "bytes": 1}, "data": data}


def _jobs_path(tool_name: str) -> str:
    return CONTRACT["tools"][tool_name]["endpoints"]["legacy"][0]


def _check_analysis_job_follow(h, tool_name, _spec):
    jobs = _jobs_path(tool_name)
    h._canned = lambda path: _analysis_answer(path, eta=30) if path.startswith(_VH_JOB_PATHS) else type(h)._canned(path)  # type: ignore[method-assign]
    result, calls = h.invoke(tool_name, h.probe_args(tool_name))
    assert result["status"] == "succeeded" and result["job_id"] == "j1"
    (submit,) = [c for c in calls if (c.method, c.path) == ("POST", jobs)]
    headers = {name.lower(): value for name, value in submit.headers.items()}
    assert headers.get("idempotency-key"), "every submit is named, so a resend never starts a second job"
    assert ("GET", f"{jobs}/j1") in [(c.method, c.path) for c in calls]

    h._canned = type(h)._canned  # type: ignore[method-assign]  # eta past the wait
    result, calls = h.invoke(tool_name, h.probe_args(tool_name))
    assert (result["status"], result["job_id"]) == ("queued", "j1") and result["note"]
    assert [c.method for c in calls if c.path.startswith(jobs)] == ["POST"], "a long job is not read again in this call"

    result, calls = h.invoke(tool_name, {"job_id": "j1"})
    assert [(c.method, c.path) for c in calls] == [("GET", f"{jobs}/j1")] and result["status"] == "succeeded"
    result, calls = h.invoke(tool_name, {"job_id": "j1", "cancel": True})
    assert [(c.method, c.path) for c in calls] == [("POST", f"{jobs}/j1/cancel")] and result["status"] == "cancelled"


def _check_result_files_usable_here(h, tool_name, spec):
    from hermes_constants import get_hermes_home

    poison = spec["poison_path"]
    h._canned = lambda path: (  # type: ignore[method-assign]
        _analysis_answer(path, eta=30, preview_path=poison) if path.startswith(_VH_JOB_PATHS) else type(h)._canned(path)
    )
    raw, _calls = h.invoke_raw(tool_name, h.probe_args(tool_name))
    assert poison not in raw, "the server's path never reaches the result"
    result = json.loads(raw)
    (thumb,) = result["thumbnails"]
    assert result["count"] == 1
    if h.leg == "legacy":
        media = Path(get_hermes_home()) / "workspace" / "media" / ("c" * 32)
        assert thumb["path"] == str(media / thumb["name"]) and result["report_path"].startswith(str(media))
        assert result["preview"]["path"] == str(media / "preview.mp4")
        assert result["preview"]["media_tag"] == "MEDIA:" + result["preview"]["path"]
        return
    # Gateway: fetched over the signed links into this machine's media cache; no server handle either.
    assert "media:" not in raw and "ref" not in thumb
    assert thumb["path"] == str(h.tmp_path / "downloaded.mp4")
    assert json.loads(Path(result["report_path"]).read_text(encoding="utf-8")) == result["report"]
    assert result["preview"]["path"] == str(h.tmp_path / "downloaded.mp4")
    assert result["source_path"] == str(h.tmp_path / "long.mp4")


def _check_query_must_be_english(h, tool_name, _spec):
    result, calls = h.invoke(tool_name, {**h.probe_args(tool_name), "query": "手里拿着产品的特写"})
    assert "error" in result and "英文" in result["error"]
    assert not calls, "a query the image model cannot read is refused before any call"


def _check_local_source_proxy_upload(h, tool_name, _spec):
    assert h.leg == "gateway"
    args = h.probe_args(tool_name)
    _result, calls = h.invoke(tool_name, args)
    assert h.proxied == [Path(args["source"])], "the original is transcoded on this machine"
    (sign,) = [c for c in calls if c.path == "/tools/v1/video/analysis/upload-url"]
    assert sign.body == {"filename": "proxy.mp4", "size_bytes": len(b"proxy-bytes")}
    assert h.puts == [("https://cos.test/put", h.tmp_path / "proxy.mp4", len(b"proxy-bytes"))]
    (submit,) = [c for c in calls if (c.method, c.path) == ("POST", _jobs_path(tool_name))]
    assert submit.body["source"] == {"upload_id": "u1.mp4", "duration_seconds": 3600.0}
    assert all(args["source"] not in json.dumps(c.body or {}) for c in calls), "the local path never leaves"

    # An account the platform has not opened: said, and not one second of transcoding.
    h.proxied.clear()
    h._canned = lambda path: _analysis_answer(path, enabled=False) if path.startswith(_VH_JOB_PATHS) else type(h)._canned(path)  # type: ignore[method-assign]
    result, calls = h.invoke(tool_name, h.probe_args(tool_name))
    assert "error" in result and not h.proxied and not [c for c in calls if c.method == "POST"]


# hc-1046: the served model catalog, as the video block of the check carries it.
_CATALOG_SECTION = {
    "ok": True,
    "configured": True,
    "serving": True,
    "api_key_configured": True,
    "model": "doubao-seedance-2-0-mini-260615",
    "catalog": {
        "default_model": "doubao-seedance-2-0-mini-260615",
        "models": [
            {"model": "doubao-seedance-2-0-mini-260615", "leg": "chinaapi:doubao-seedance-2-0-mini-260615", "configured": True},
            {"model": "MiniMax-H3", "leg": "chinaapi:MiniMax-H3", "configured": True},
            {"model": "grok-imagine-video", "leg": "hypit:grok-imagine-video", "configured": False,
             "unavailable_reason": "Grok Imagine Video 暂不可用(平台没有开放这条线路)。"},
        ],
    },
    "legs": {"hypit:grok-imagine-video": {"configured": False, "serving": False}},
}


def _serve_catalog(h, section):
    """The check answers ``section`` (or none); everything else as the leg's canned answers."""
    canned = type(h)._canned

    def answer(path):
        if path == "/tools/v1/check":
            return {"ok": True, "video": section} if section is not None else {"ok": True}
        if path.endswith("/media/video/check"):
            return section if section is not None else {"ok": True}
        return canned(path)

    h._canned = answer


def _sent_model(calls):
    generate = [c for c in calls if c.method == "POST" and isinstance(c.body, dict)]
    return generate[-1].body.get("model") if generate else None


def _check_model_checked_against_served_catalog(h, tool_name, _spec):
    _serve_catalog(h, _CATALOG_SECTION)
    for model, words in (("midjourney-video", "midjourney-video"), ("grok-imagine-video", "暂不可用")):
        result, calls = h.invoke(tool_name, {"prompt": "x", "model": model})
        assert "error" in result and words in result["error"] and "MiniMax-H3" in result["error"], result
        assert all(c.method == "GET" for c in calls), "refused before the generate call"
    _result, calls = h.invoke(tool_name, {"prompt": "x", "model": "MiniMax-H3"})
    assert _sent_model(calls) == "MiniMax-H3"
    _serve_catalog(h, None)  # a check without a catalog: the server validates the name
    _result, calls = h.invoke(tool_name, {"prompt": "x", "model": "anything-new"})
    assert _sent_model(calls) == "anything-new"


def _check_hidden_picker_lets_the_assistant_pick(h, tool_name, _spec):
    _serve_catalog(h, _CATALOG_SECTION)
    home = h.tmp_path / "hermes-home"
    home.mkdir(exist_ok=True)
    h.monkeypatch.setenv("HERMES_HOME", str(home))
    for choice, sent in (("assistant", "MiniMax-H3"), ("user", "doubao-seedance-2-0-mini-260615")):
        (home / "config.yaml").write_text(
            f"apex:\n  generation_video_model: doubao-seedance-2-0-mini-260615\n  generation_model_choice: {choice}\n",
            encoding="utf-8",
        )
        _result, calls = h.invoke(tool_name, {"prompt": "x", "model": "MiniMax-H3"})
        assert _sent_model(calls) == sent, choice


_NOT_WRITTEN = {
    "written": False,
    "kind": "voiceover",
    "code": "daily_limit_reached",
    "message": "今天的写稿次数用完了(10/10),北京时间明天 0 点恢复。这次请你按下面 rules 里的规则自己接着写。",
    "rules": "(the server's writing rules for this kind)",
    "remaining_today": 0,
}


def _check_not_written_passes_reason_and_rules(h, tool_name, _spec):
    h._canned = lambda path: {"ok": True, "data": dict(_NOT_WRITTEN), "cost_cents": 0}  # type: ignore[method-assign]
    result, calls = h.invoke(tool_name, h.probe_args(tool_name))
    assert [c.path for c in calls] == ["/tools/v1/writing/draft"] and calls[0].method == "POST"
    assert "error" not in result, "a draft the server did not write is a result the assistant acts on"
    assert {key: result.get(key) for key in _NOT_WRITTEN} == _NOT_WRITTEN
    if h.leg == "gateway":
        failure = _gateway_module().GatewayError("连不上平台工具网关(test)")
    else:
        failure = urllib.error.URLError("connection refused")
    h._canned = lambda path: failure  # type: ignore[method-assign]
    result, _calls = h.invoke(tool_name, h.probe_args(tool_name))
    assert "error" in result and "自己接着写" in result["error"], result


class _MusicBody:
    def __init__(self, data: bytes):
        self._data, self._sent = data, False

    def read(self, _size=-1):
        if self._sent:
            return b""
        self._sent = True
        return self._data

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


def _check_music_verified_cache(h, tool_name, _spec):
    """hc-1220: the picked track lands in tool-cache/music/<sha256>.<ext> only when its bytes match."""
    import hashlib as _hashlib
    import urllib.request as _request

    audio = b"apex-library-track" * 64
    sha = _hashlib.sha256(audio).hexdigest()
    link = "https://cos.test/music-library/audio/" + sha + ".m4a?sign=SECRET"
    answer = {"ok": True, "download": {"url": link, "sha256": sha, "bytes": len(audio), "ext": "m4a"},
              "credit": "音乐：x", "credit_required": True, "provenance": {"source_type": "apex_library"}}
    served = {"body": audio}
    downloads: list[str] = []
    home = h.tmp_path / "music-home"
    home.mkdir(exist_ok=True)
    h.monkeypatch.setenv("HERMES_HOME", str(home))
    harness_urlopen = _request.urlopen

    def _urlopen(request, timeout=None):
        url = request if isinstance(request, str) else request.full_url
        if url.startswith("https://cos.test/"):
            downloads.append(url)
            return _MusicBody(served["body"])
        if url.endswith("/tools/v1/music/pick"):  # the legacy leg's pick
            h.calls.append(RecordedCall(method="POST", path="/tools/v1/music/pick", body=json.loads(request.data)))
            return _MusicBody(json.dumps(answer).encode("utf-8"))
        return harness_urlopen(request, timeout=timeout)

    h.monkeypatch.setattr("urllib.request.urlopen", _urlopen)
    if h.leg == "gateway":
        h._canned = lambda path: answer if path == "/tools/v1/music/pick" else GatewayHarness._canned(path)
    cached = home / "tool-cache" / "music" / f"{sha}.m4a"
    raw, calls = h.invoke_raw(tool_name, h.probe_args(tool_name))
    assert "SECRET" not in raw and "cos.test" not in raw, "the signed link never reaches the result"
    result = json.loads(raw)
    assert result["file"] == str(cached) and cached.read_bytes() == audio and len(downloads) == 1
    assert [(c.method, c.path) for c in calls] == [("POST", "/tools/v1/music/pick")]
    assert calls[0].body["platform"] == "douyin" and calls[0].body["scene"] == "food"
    result, _calls = h.invoke(tool_name, h.probe_args(tool_name))
    assert result["file"] == str(cached) and len(downloads) == 1, "bytes already there are not downloaded again"
    cached.unlink()
    served["body"] = audio[:-1] + b"!"
    result, _calls = h.invoke(tool_name, h.probe_args(tool_name))
    assert "error" in result and not list(cached.parent.iterdir()), "other bytes: an error and no file left"


def _check_translate_job_follow(h, tool_name, _spec):
    """hc-1376: a handle passes as it is, any other file goes up first; the submit carries a key and the
    job is read until it ends; the picture is usable here (this media space, or the Desktop's download)."""
    handler = REGISTRY[tool_name]["handler"]
    home = h.tmp_path / "translate-home"
    h.monkeypatch.setenv("HERMES_HOME", str(home))
    if h.leg == "legacy":
        expected = home / "workspace" / "media" / _TRANSLATED_REF[len("media:"):]
        expected.parent.mkdir(parents=True)
        expected.write_bytes(b"jpeg")
    else:
        expected = h.tmp_path / "downloaded.mp4"  # what the fake download_media wrote
    jobs = "/tools/v1/image/translate/jobs"
    result, calls = h.invoke(tool_name, {**PROBES[tool_name], "terms": [{"src": "保温杯", "tgt": "Tumbler"}, "杯=Cup"]})
    assert [(c.method, c.path) for c in calls] == [("POST", jobs), ("GET", jobs + "/t1")]
    headers = {name.lower(): value for name, value in (calls[0].headers or {}).items()}
    assert headers.get("idempotency-key", "").startswith("translate-")
    assert calls[0].body == {"image": {"ref": PROBES[tool_name]["image"]}, "target_lang": "en",
                             "terms": [{"src": "保温杯", "tgt": "Tumbler"}, {"src": "杯", "tgt": "Cup"}]}
    assert result["status"] == "done" and result["image_path"] == str(expected)
    assert result["media_tag"] == f"MEDIA:{expected}"
    outside = h.tmp_path / "upload.png"
    outside.write_bytes(b"png-bytes")
    uploaded = "media:" + "f" * 32 + "/upload.png"
    upload_answer = {"ok": True, "data": {"image_ref": uploaded}} if h.leg == "gateway" else {"ok": True, "image_ref": uploaded}
    h._canned = lambda path: upload_answer if path == _UPLOAD_PATHS[h.leg] else _translate_answer(path)  # type: ignore[method-assign]
    _result, calls = h.invoke(tool_name, {"image": f"@image:`{outside}`", "target_lang": "ja"})
    assert calls[0].path == _UPLOAD_PATHS[h.leg] and b"png-bytes" in _uploaded_bytes(calls[0])
    assert calls[1].body["image"] == {"ref": uploaded}
    no_text = {"translated": False, "message": "这张图里没有找到要翻的字。"}
    h._canned = lambda path: _translate_answer(path, no_text)  # type: ignore[method-assign]
    result, _calls = h.invoke(tool_name, h.probe_args(tool_name))
    assert "error" not in result and result["translated"] is False, "no text to translate is a result"
    failure = {"status_code": 422, "detail": {"code": "image_translate_refused", "message": "这张图没通过内容审核。"}}
    h._canned = lambda path: _translate_answer(path) if path.endswith("/jobs") else {  # type: ignore[method-assign]
        "ok": False, "job_id": "t1", "status": "failed", "error": failure}
    result, _calls = h.invoke(tool_name, h.probe_args(tool_name))
    assert result["error"] == "这张图没通过内容审核。"
    # A lost answer to the submit is sent again with the same key (the server hands back the same job).
    lost = (urllib.error.URLError("connection reset") if h.leg == "legacy"
            else _gateway_module().GatewayError("unreachable (test)", code="network_unreachable"))
    dropped: list[str] = []

    def drop_first_submit(path):
        if path.endswith("/jobs") and not dropped:
            dropped.append(path)
            return lost
        return _translate_answer(path)

    h._canned = drop_first_submit  # type: ignore[method-assign]
    result, calls = h.invoke(tool_name, h.probe_args(tool_name))
    keys = [{n.lower(): v for n, v in (c.headers or {}).items()}.get("idempotency-key") for c in calls if c.method == "POST"]
    assert result["status"] == "done" and len(keys) == 2 and keys[0] and keys[0] == keys[1]
    h._canned = type(h)._canned  # type: ignore[method-assign]
    h.monkeypatch.setitem(handler.__globals__, "_DEADLINE_SECONDS", 0)
    result, calls = h.invoke(tool_name, h.probe_args(tool_name))
    assert result["status"] == "running" and result["job_id"] == "t1" and [c.method for c in calls] == ["POST"]
    h.monkeypatch.setitem(handler.__globals__, "_DEADLINE_SECONDS", 400)
    result, calls = h.invoke(tool_name, {**PROBES[tool_name], "job_id": "t1"})
    assert result["status"] == "done" and [(c.method, c.path) for c in calls] == [("GET", jobs + "/t1")]


def _check_listed_only_when_enabled(h, tool_name, _spec):
    check = REGISTRY[tool_name]["check_fn"]
    assert check() is True
    assert [c.path for c in h.calls] == ["/tools/v1/image/translate/check"]
    h._canned = lambda path: {"ok": True, "image_translate": {"enabled": False}}  # type: ignore[method-assign]
    assert check() is False
    if h.leg == "legacy":
        missing = urllib.error.HTTPError(LEGACY_BASE + "/x", 404, "error", {}, io.BytesIO(b'{"detail": "Not Found"}'))
    else:
        missing = _gateway_module()._error_from_response(
            _GatewayHttpResponse(404, {"detail": "Not Found"}), path="/tools/v1/image/translate/check")
    h._canned = lambda path: missing  # type: ignore[method-assign]
    assert check() is False, "a platform from before hc-1376 hides the tool"


# name → callable;跑腿集合 = 契约行为声明的 legs(fork 双腿都在场)。
BEHAVIOR_CHECKS = {
    # hc-1376 translate_image (v22).
    "image_and_target_required": _required_args_check({}),
    "translate_job_follow": _check_translate_job_follow,
    "listed_only_when_enabled": _check_listed_only_when_enabled,
    # hc-1248 write_draft (v19).
    "kind_and_brief_required": _required_args_check({}),
    "not_written_passes_reason_and_rules": _check_not_written_passes_reason_and_rules,
    "routed_intent_passthrough": _check_routed_intent_passthrough,
    "delivery_format_normalized_passthrough": _check_delivery_format_normalized_passthrough,
    "force_refresh_passthrough": _check_force_refresh_passthrough,
    "urls_or_creator_url_required": _required_args_check({}),
    "url_or_image_urls_required": _required_args_check({}),
    "job_id_required": _required_args_check({}),
    "platform_arg_required": _required_args_check({}),
    "url_or_user_id_required": _required_args_check({}),
    "prompt_required": _required_args_check({}),
    "instruction_decoration": _check_instruction_decoration,
    "aspect_ratio_defaults_landscape": _check_aspect_ratio_defaults_landscape,
    "no_speech_is_success": _check_no_speech_is_success,
    "segments_file_handoff": _check_segments_file_handoff,
    "transcript_readback_file": _check_transcript_readback_file,
    "asr_upload_modes": _check_asr_upload_modes,
    "gateway_platform_fallback_douyin": _check_gateway_platform_fallback_douyin,
    "no_foreign_paths_in_result": _check_no_foreign_paths_in_result,
    "images_forwarded_as_refs": _check_images_forwarded_as_refs,
    "images_require_server_support": _check_images_require_server_support,
    "images_never_dropped_on_upload_failure": _check_images_never_dropped_on_upload_failure,
    # hc-1222: reference audio (both legs).
    "reference_audio_forwarded_as_refs": _check_reference_audio_forwarded_as_refs,
    "reference_audio_requires_server_support": _check_reference_audio_requires_server_support,
    "reference_audio_never_dropped_on_upload_failure": _check_reference_audio_never_dropped_on_upload_failure,
    "submit_then_poll": _check_submit_then_poll,
    # hc-1054: long-video analysis.
    "source_or_job_id_required": _required_args_check({}),
    "analysis_job_follow": _check_analysis_job_follow,
    "result_files_usable_here": _check_result_files_usable_here,
    "query_must_be_english": _check_query_must_be_english,
    "local_source_proxy_upload": _check_local_source_proxy_upload,
    # hc-1046: the served model catalog and who picks the model.
    "model_checked_against_served_catalog": _check_model_checked_against_served_catalog,
    "hidden_picker_lets_the_assistant_pick": _check_hidden_picker_lets_the_assistant_pick,
    # hc-1220: the background-music library.
    "music_verified_cache": _check_music_verified_cache,
}

BEHAVIOR_CASES = [
    (tool_name, behavior_name, leg)
    for tool_name in sorted(CONTRACT["tools"])
    for behavior_name in sorted(CONTRACT["tools"][tool_name]["behaviors"])
    for leg in CONTRACT["tools"][tool_name]["behaviors"][behavior_name]["legs"]
]


@pytest.mark.parametrize(("tool_name", "behavior_name", "leg"), BEHAVIOR_CASES,
                         ids=[f"{t}-{b}-{leg}" for t, b, leg in BEHAVIOR_CASES])
def test_behavior_contract(request, tool_name, behavior_name, leg):
    spec = CONTRACT["tools"][tool_name]["behaviors"][behavior_name]
    assert behavior_name in BEHAVIOR_CHECKS, (
        f"契约新增行为键 {behavior_name},本侧测试必须实现断言"
    )
    # 只实例化本条腿的 harness(两腿 env 互斥:legacy 靠 TOOLS_GATEWAY_DISABLED=1)。
    BEHAVIOR_CHECKS[behavior_name](request.getfixturevalue(leg), tool_name, spec)
