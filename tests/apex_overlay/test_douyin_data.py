"""hc-1329: reading douyin-open-cli 1.0.12's replies (apex_overlay/douyin_data.py).

The replies here are synthetic: field names and nesting are the CLI's, as read in the 2026-12-06/07
test of the real CLI; every value is made up.
"""

from __future__ import annotations

import pytest

from apex_overlay import douyin_data as data

ME = "open-id-of-the-account"
OTHER = "open-id-of-another-creator"


def record(video_id, owner, *, title="", caption="", nick="", likes=1):
    return {
        "ItemInfo": {
            "BaseInfo": {"Id": video_id, "GroupId": video_id, "ItemTitle": title, "Caption": caption,
                         "Desc": caption, "CreateTime": 1733400000, "OpenUserId": owner},
            "StatisticsInfo": {"DiggCountI64": likes, "CommentCountI64": 2, "ShareCountI64": 3, "CollectCount": 4},
            "ShareInfo": {"Url": f"https://www.iesdouyin.com/share/video/{video_id}/?did=1&iid=2&u_code=3"},
            "VideoInfo": {"Cover": {"Uri": "u", "UrlList": ["https://p3.douyinpic.com/c.jpeg?x-expires=1"]}},
        },
        "RelatedUserInfo": {
            "k1": {"BaseInfo": {"OpenId": "viewer", "Nickname": "看的人"}},
            "k2": {"BaseInfo": {"OpenId": owner, "Nickname": nick, "Signature": "s"}},
        },
    }


def ok(list_key, records, *, has_more=False, cursor=0):
    return {"ok": True, "meta": {"schema_version": "1"},
            "data": {"err_no": 0, "err_msg": "success", "log_id": "x",
                     "data": {list_key: records, "HasMore": has_more, "Cursor": cursor, "FilterReason": {}}}}


def refused(err_no, code="API_ERROR", msg="只能查自己的视频"):
    return {"ok": False, "meta": {"schema_version": "1"},
            "data": {"err_no": err_no, "err_msg": msg, "log_id": "x"},
            "error": {"code": code, "message": "m", "http_status": 200, "retryable": False,
                      "details": {"url": "https://open.douyin.com/secret?device_id=1", "response_headers": {}}}}


@pytest.mark.parametrize(
    ("reply", "expected"),
    [
        (ok("AwemeList", []), None),
        (refused(28001007), data.Failure("own_only", "28001007", "只能查自己的视频")),
        (refused(28001056, msg="已下线"), data.Failure("offline", "28001056", "已下线")),
        ({"ok": False, "error": {"code": "AUTH_REQUIRED", "message": "m"}}, data.Failure("auth", "AUTH_REQUIRED", "")),
        ({"ok": False, "error": {"code": "AUTH_DEVICE_UNAVAILABLE"}}, data.Failure("auth", "AUTH_DEVICE_UNAVAILABLE", "")),
        ({"ok": False, "error": {"code": "HTTP_ERROR"}}, data.Failure("other", "HTTP_ERROR", "")),
        ({"ok": True, "data": {"err_no": 5, "err_msg": "busy"}}, data.Failure("other", "5", "busy")),
        ({}, data.Failure("other", "UNKNOWN", "")),
    ],
)
def test_failure_kinds(reply, expected):
    assert data.failure(reply) == expected


def test_a_failure_never_carries_the_request_url():
    found = data.failure(refused(28001007))
    assert "secret" not in repr(found) and "device_id" not in repr(found)


def test_a_works_page_reads_counts_author_and_the_next_cursor():
    reply = ok("AwemeList", [record(7001, ME, title="早八", caption="正文", nick="我", likes=1820)],
               has_more=True, cursor=1733399999000)
    page = data.page_from(reply, "AwemeList")
    assert page.has_more is True and page.cursor == 1733399999000
    (video,) = page.videos
    assert (video.id, video.title, video.caption, video.likes, video.comments, video.shares, video.collects) == (
        "7001", "早八", "正文", 1820, 2, 3, 4)
    assert (video.author, video.author_open_id, video.created_at) == ("我", ME, 1733400000)
    assert video.link == "https://www.douyin.com/video/7001"


def test_the_last_page_has_no_cursor_even_if_the_api_sends_one():
    page = data.page_from(ok("Items", [record(1, ME)], has_more=False, cursor=5), "Items")
    assert (page.has_more, page.cursor) == (False, 0)


def test_favorites_by_other_creators_keep_author_and_counts():
    (video,) = data.page_from(ok("Items", [record(9, OTHER, nick="阿木", likes=52000)]), "Items").videos
    assert (video.title, video.author, video.likes) == ("", "阿木", 52000)


@pytest.mark.parametrize("list_key", ["AwemeList", "Items"])
def test_the_other_list_key_reads_as_empty(list_key):
    other = "Items" if list_key == "AwemeList" else "AwemeList"
    assert data.page_from(ok(other, [record(1, ME)]), list_key).videos == ()


@pytest.mark.parametrize(
    ("mutate", "field", "expected"),
    [
        (lambda r: r["ItemInfo"]["StatisticsInfo"].update(DiggCountI64=-3), "likes", 0),
        (lambda r: r["ItemInfo"]["StatisticsInfo"].update(DiggCountI64=True), "likes", 0),
        (lambda r: r["ItemInfo"]["StatisticsInfo"].pop("CollectCount"), "collects", 0),
        (lambda r: r["ItemInfo"]["BaseInfo"].update(Caption="", Desc="描述"), "caption", "描述"),
        (lambda r: r.pop("RelatedUserInfo"), "author", ""),
        (lambda r: r.update(RelatedUserInfo=[{"BaseInfo": {"OpenId": ME, "Nickname": "我"}}]), "author", ""),
        (lambda r: r["RelatedUserInfo"].update(k2="not a user"), "author", ""),
        (lambda r: r["ItemInfo"]["BaseInfo"].update(Id="７００１"), "link", ""),
    ],
)
def test_odd_fields_degrade_to_empty_not_errors(mutate, field, expected):
    rec = record(1, ME, nick="我", caption="正文")
    mutate(rec)
    (video,) = data.page_from(ok("AwemeList", [rec]), "AwemeList").videos
    assert getattr(video, field) == expected


def test_records_without_an_id_are_skipped():
    rec = record(1, ME)
    rec["ItemInfo"]["BaseInfo"].pop("Id")
    assert [video.id for video in data.page_from(ok("AwemeList", [rec, record(2, ME)]), "AwemeList").videos] == ["2"]


def test_the_link_never_carries_the_share_links_device_ids():
    (video,) = data.page_from(ok("AwemeList", [record(7001, ME)]), "AwemeList").videos
    assert "?" not in video.link and "did=" not in repr(video) and "iid=" not in repr(video)


@pytest.mark.parametrize(
    ("text", "expected", "dropped"),
    [
        ("标题：早八\n口播：大家好", "标题：早八\n口播：大家好", 0),
        ("画面：窗边\nhttps://p9-x.byteimg.com/a.jpg\n口播：好", "画面：窗边\n口播：好", 1),
        ("帧：https://a.example/1.jpg https://a.example/2.jpg\n结尾", "结尾", 2),
        ("口播：看这里 https://a.example/x 然后", "口播：看这里  然后", 1),
        ("画面：\n窗边", "画面：\n窗边", 0),
        ("", "", 0),
    ],
)
def test_clean_text_drops_links_and_lines_left_empty(text, expected, dropped):
    assert data.clean_text(text) == (expected, dropped)


def test_video_text_reads_the_nested_text():
    reply = {"ok": True, "data": {"err_no": 0, "data": {"high_quality_text": " 标题：早八\n口播：好 "}}}
    assert data.video_text(reply) == "标题：早八\n口播：好"
    assert data.video_text({"ok": True, "data": {"err_no": 0, "data": {}}}) == ""
