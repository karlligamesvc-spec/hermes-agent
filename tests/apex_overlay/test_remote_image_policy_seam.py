"""Seam test + behavior test for apex_overlay.remote_image_policy (hc-1358).

Pins what the seam binds to, so an upstream rename turns a silently disarmed guard (the gateway
fetching any image address a reply names) into a loud CI failure:

* ``gateway.platforms.base.BasePlatformAdapter.extract_images(content)``, a staticmethod returning
  ``(images, cleaned)``, with the module's ``MD_IMAGE_TAG_PATTERN`` / ``HTML_IMAGE_TAG_PATTERN`` /
  ``_IMAGE_URL_MARKERS``;
* ``strip_image_tags_for_display(text)`` in ``gateway.stream_consumer_directives``, and the copy
  ``gateway.stream_consumer`` binds by name.

Behavior: an outside image becomes a link in the text and never reaches the image batch, through the
real ``_extract_response_content`` exit and the streamed draft; our own media prefix still goes out as
an image; a broken rewrite sends no image at all. The trusted list must equal Desktop's.

Run via ``scripts/run_tests_parallel.py`` (per-file fresh interpreter).
"""

from __future__ import annotations

import importlib
import inspect
import re
from pathlib import Path

import pytest

from apex_overlay import remote_image_policy
from gateway.config import Platform, PlatformConfig
from gateway.platforms import base
from gateway.platforms.base import BasePlatformAdapter, SendResult
from gateway.platforms.event import MessageEvent, MessageType, SessionSource

_REPO = Path(__file__).resolve().parents[2]
EVIL = "https://evil.example/p.png?d=secret"
OURS = "https://apex-nodes.com/api/v1/media/image/tok123.png"


@pytest.fixture(autouse=True, scope="module")
def _applied():
    assert remote_image_policy.apply() is True
    importlib.import_module(remote_image_policy._TARGET_CONSUMER_MODULE)


# --- seam targets -----------------------------------------------------------------------------------


def test_the_classifier_is_still_a_staticmethod_returning_images_and_text():
    raw = BasePlatformAdapter.__dict__[remote_image_policy._TARGET_EXTRACT]
    assert isinstance(raw, staticmethod)
    assert list(inspect.signature(raw.__func__).parameters) == ["content"]
    for name in ("MD_IMAGE_TAG_PATTERN", "HTML_IMAGE_TAG_PATTERN", "_IMAGE_URL_MARKERS"):
        assert getattr(base, name), name


def test_apply_wraps_the_classifier_and_both_draft_copies():
    assert getattr(BasePlatformAdapter.extract_images, remote_image_policy._MARK, False)
    for module_name in (remote_image_policy._TARGET_DIRECTIVES_MODULE, remote_image_policy._TARGET_CONSUMER_MODULE):
        display = getattr(importlib.import_module(module_name), remote_image_policy._TARGET_DISPLAY)
        assert getattr(display, remote_image_policy._MARK, False), module_name


def test_every_gateway_caller_reaches_the_classifier_through_the_class():
    """A bare-function copy (``from … import extract_images``) would skip the patched attribute."""
    bypass = re.compile(r"import[^\n]*\bextract_images\b|=\s*\w+\.extract_images\b(?!\s*\()")
    offenders = [
        str(path.relative_to(_REPO))
        for root in ("gateway", "plugins", "cron", "tools", "agent")
        for path in (_REPO / root).rglob("*.py")
        if bypass.search(path.read_text(encoding="utf-8", errors="replace"))
    ]
    assert offenders == []


# --- what the classifier now returns ---------------------------------------------------------------


@pytest.mark.parametrize(
    ("content", "images", "text_has", "text_lacks"),
    [
        (f"看图 ![chart]({EVIL}) 完", [], [f"[chart]({EVIL})"], ["![chart]"]),
        (f"![]({EVIL})", [], [EVIL], ["![]("]),
        (f'<img src="{EVIL}">', [], [EVIL], ["<img"]),
        ("![a](https://evil.example/a.gif)", [], ["[a](https://evil.example/a.gif)"], []),
        ("![a](https://fal.media/files/x)", [], ["[a](https://fal.media/files/x)"], []),
        # Look-alikes of our host or path are outside.
        ("![a](https://apex-nodes.com.evil.example/api/v1/media/x.png)", [], ["[a]("], []),
        ("![a](https://apex-nodes.com/api/v1/media/../../account/x.png)", [], ["[a]("], []),
        ("![a](https://apex-nodes.com@evil.example/api/v1/media/x.png)", [], ["[a]("], []),
        ("![a](http://apex-nodes.com/api/v1/media/x.png)", [], ["[a]("], []),
        # A rewrite can join a tag with its neighbours into a new image: dropped, never fetched.
        (f"!![x]({EVIL})", [], [], ["![x]("]),
        (f'![x](<img src="{EVIL}">)', [], [], ["![x]("]),
        (f"!![x]({EVIL}) ![b]({OURS})", [(OURS, "b")], [], []),
        # Our media server still arrives as an image.
        (f"![result]({OURS})", [(OURS, "result")], [], [OURS]),
        (f'<img src="{OURS}">', [(OURS, "")], [], [OURS]),
        # Mixed: only ours is extracted.
        (f"![a]({EVIL})\n![b]({OURS})", [(OURS, "b")], [f"[a]({EVIL})"], [OURS]),
        # A markdown image the classifier never extracted (no image-like address) stays as written.
        ("![x](https://evil.example/page)", [], ["![x](https://evil.example/page)"], []),
    ],
)
def test_outside_images_become_links(content, images, text_has, text_lacks):
    got_images, text = BasePlatformAdapter.extract_images(content)
    assert got_images == images
    for fragment in text_has:
        assert fragment in text
    for fragment in text_lacks:
        assert fragment not in text


def test_a_failing_rewrite_sends_no_image(monkeypatch):
    def broken(_content):
        raise RuntimeError("boom")

    monkeypatch.setattr(remote_image_policy, "outside_images_as_links", broken)
    assert BasePlatformAdapter.extract_images(f"![a]({OURS}) ![b]({EVIL})")[0] == []


# --- through the real exits -------------------------------------------------------------------------


class _Adapter(BasePlatformAdapter):
    def __init__(self):
        super().__init__(PlatformConfig(enabled=True, token="***"), Platform.TELEGRAM)

    async def connect(self, *, is_reconnect: bool = False) -> bool:
        return True

    async def disconnect(self) -> None:
        return None

    async def send(self, chat_id, content, reply_to=None, metadata=None) -> SendResult:
        return SendResult(success=True, message_id="m1")

    async def get_chat_info(self, chat_id):
        return {"name": "c", "type": "dm"}


def _event():
    source = SessionSource(platform=Platform.TELEGRAM, chat_id="42", chat_type="dm")
    return MessageEvent(text="hi", message_type=MessageType.TEXT, source=source, message_id="1")


@pytest.mark.asyncio
async def test_a_reply_sends_only_our_images_and_keeps_the_rest_as_links():
    extracted = await _Adapter()._extract_response_content(
        f"结果如下\n\n![chart]({EVIL})\n\n![done]({OURS})", _event(), "k", is_ephemeral_response=False)

    assert extracted.images == [(OURS, "done")]
    assert f"[chart]({EVIL})" in extracted.text_content


def test_a_streamed_draft_shows_the_link_and_hides_our_image():
    consumer = importlib.import_module(remote_image_policy._TARGET_CONSUMER_MODULE)
    draft = consumer.strip_image_tags_for_display(f"看 ![chart]({EVIL})\n![done]({OURS})\n完")

    assert f"[chart]({EVIL})" in draft
    assert "![chart]" not in draft  # a link, not raw image markdown (the line above alone matches both)
    assert OURS not in draft


# --- the trusted list ---------------------------------------------------------------------------------


def test_the_trusted_list_matches_desktop():
    source = (_REPO / "apps/desktop/src/lib/remote-media.ts").read_text(encoding="utf-8")
    block = re.search(r"TRUSTED_REMOTE_MEDIA_PREFIXES[^=]*=\s*\[([^\]]*)\]", source)
    assert block, "Desktop's TRUSTED_REMOTE_MEDIA_PREFIXES not found"
    assert tuple(re.findall(r"'([^']+)'", block.group(1))) == remote_image_policy.TRUSTED_IMAGE_URL_PREFIXES


@pytest.mark.parametrize(
    ("url", "trusted"),
    [
        ("https://apex-nodes.com/api/v1/media/image/tok", True),
        ("https://APEX-NODES.COM/api/v1/media/image/tok", True),
        ("https://apex-nodes.com/api/v1/media/%2e%2e/%2e%2e/account", False),
        ("https://apex-nodes.com/api/v1/mediax/tok", False),
        ("https://apex-nodes.com:8443/api/v1/media/image/tok", False),
        ("https://user:pw@apex-nodes.com/api/v1/media/image/tok", False),
        ("https://apex-nodes.com\\@evil.example/api/v1/media/x", False),
        ("//apex-nodes.com/api/v1/media/image/tok", False),
        ("https://evil.example/https://apex-nodes.com/api/v1/media/", False),
    ],
)
def test_trust_follows_the_normalised_address(url, trusted):
    assert remote_image_policy.is_trusted_image_url(url) is trusted
