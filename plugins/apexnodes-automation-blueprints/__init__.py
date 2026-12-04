"""APEX automation templates (hc-1321): four ready-made scheduled jobs for creators and sellers.

Registered with ``ctx.register_automation_blueprint``, so they show up wherever the engine lists
automation templates: APEX Desktop's 定时运行 › 选择模板 (product mode offers only these four, see
``apps/desktop/src/app/cron/apex-blueprints.tsx``), ``/blueprint`` and the dashboard.

* 每天 3 个选题 / Three topic ideas every day — daily, 09:00 by default
* 对标账号更新提醒 / Competitor account updates — daily, 20:00 by default
* 商品价格和库存监控 / Price and stock watch — every 6 hours
* 每周数据复盘 / Weekly review — Mondays, 10:00 by default

The engine lists plugin templates sorted by key; the keys are picked so that order is the one above.

The engine keys a plugin's template ``<plugin name>:<key>``, so every key here starts with
``apexnodes-automation-blueprints:``. That namespace is the stable marker Desktop filters on; no title
or translation can fake it.

Language: titles, fields and prompts are Chinese unless the user's language is English
(``HERMES_LANGUAGE``, then config.yaml ``display.language`` read raw, the rule APEX's platform tools
use). It is read once, when plugins load, so after a language switch the templates follow at the next
engine start. A job keeps the language it was created in, and its reports follow its prompt.

The prompts name only what APEX Desktop has: the social data tools of ``apexnodes-social-tools``
(``creator_top_posts``, ``social_keyword_insight``, ``social_search``, ``social_trending``), the browser
tool (``browser_exec``) and the ``topic-research`` platform skill, which arrives with the platform
skills after login (a missing skill is skipped with a notice and the run goes on with the tools). Each
prompt says plainly what could not be read instead of guessing, and stays [SILENT] when there is nothing
new to report.

Every template carries the ``continuity`` tag: apex-overlay's ``apex_blueprint_fill`` seam stores a job
made from it with ``context_from=["self"]``, so each run sees its previous report (what is new since the
last check, the last price and stock record, last week's suggestions). Link fields are named
``*_links`` and take several links, one per line; Desktop renders them as a text area.

Desktop only: APEX Desktop enables this plugin (``MANAGED_PLUGIN_NAMES`` in
``apps/desktop/electron/apex-managed.ts`` and ``cli-config.yaml.example``). Cloud homes list their
plugins in apex-nodes' ``hermes_profile.py`` and do not list this one, so it does not load there.
"""

from __future__ import annotations

import os
from typing import Any, NamedTuple

PLUGIN_NAME = "apexnodes-automation-blueprints"
# apex-overlay's apex_blueprint_fill seam reads this tag: a job made from a template carrying it sees
# its previous report on every run.
CONTINUITY_TAG = "continuity"
# Text fields named like this take several links, one per line (Desktop draws a text area for them).
LINKS_FIELD_SUFFIX = "_links"


class ZhEn(NamedTuple):
    """One piece of copy in both languages."""

    zh: Any
    en: Any


def _configured_display_language() -> str:
    """``display.language`` as the user's config.yaml says it, or "" when it says nothing.

    Read raw (no defaults merged): the merged runtime config fills in the upstream default
    (``en``), which would make every unset home English instead of the APEX default."""
    try:
        from hermes_cli.config import read_raw_config_readonly

        config = read_raw_config_readonly()  # {} for a missing or unparseable file
    except (ImportError, OSError, ValueError):  # outside the runtime / unreadable: the default
        return ""
    display = config.get("display") if isinstance(config, dict) else None
    language = display.get("language") if isinstance(display, dict) else None
    return language if isinstance(language, str) else ""


def ui_language() -> str:
    """``en`` when the user's language is English, otherwise ``zh`` (the APEX default)."""
    configured = (os.getenv("HERMES_LANGUAGE") or "").strip() or _configured_display_language()
    return "en" if configured.strip().lower().startswith("en") else "zh"


def _time_slot(label: ZhEn, default: str) -> dict[str, Any]:
    return {
        "name": "time", "type": "time", "label": label, "default": default,
        # Not "24 小时制": Desktop draws a time picker in the OS clock format, so "08:00 PM" can sit
        # above a line saying 24-hour (hc-1321 screenshots); an example reads right either way.
        "help": ZhEn(f"比如 {default}", f"e.g. {default}"),
    }


_DELIVER_SLOT: dict[str, Any] = {
    "name": "deliver", "type": "enum",
    "label": ZhEn("结果发到哪里", "Where should results go?"),
    "default": "origin", "options": ("origin", "local"), "strict": False,
    "help": ZhEn(
        "origin = 发回设置它的地方；local = 只留在「定时运行」里；也可以填已连接的微信、飞书等",
        "origin = back where you set it up; local = keep it in Scheduled runs only; "
        "or a connected app such as WeChat or Feishu",
    ),
}

_TOPIC_IDEAS: dict[str, Any] = {
    "key": "daily-topic-ideas",
    "category": "creator",
    "schedule_template": "{minute} {hour} * * *",
    "skills": ("topic-research",),
    "tags": ("apex", "creator", CONTINUITY_TAG),
    "title": ZhEn("每天 3 个选题", "Three topic ideas every day"),
    "description": ZhEn(
        "每天早上看看你的赛道最近什么内容受关注，给你 3 个今天就能拍的选题：标题、开头怎么说、为什么现在拍、简单提纲。",
        "Every morning, a look at what is getting attention in your niche, and three ideas you can film "
        "today: a title, how to open, why now and a short outline.",
    ),
    "prompt_template": ZhEn(
        "给做「{niche}」的创作者找 3 个今天就能拍的选题。账号定位或风格：{positioning}。\n\n"
        "1. 先看这个赛道现在什么内容受关注：用 social_keyword_insight 看「{niche}」的热度走向、关联的长尾词和"
        "实时热点，用 social_search 和 social_trending 看抖音上最近的相关作品。只根据工具这次真实返回的内容判断，"
        "不要把记忆里的旧印象当成现在的热点。\n"
        "2. 选 3 个选题，每个写：\n"
        "   - 标题\n"
        "   - 开头第一句怎么说（前 3 秒的钩子）\n"
        "   - 为什么现在拍：依据是哪条数据或哪几条最近的作品\n"
        "   - 简单提纲：3 到 5 步\n"
        "3. 如果附了上一次给的选题，这次换新角度，不要重复。\n"
        "4. 某个工具用不了或查不到东西时，直接说是哪一步没查到；这时给的选题写明是凭经验推测的，不是数据支持的。",
        'Find 3 topics a creator in "{niche}" can film today. Account angle or style: {positioning}.\n\n'
        "1. First see what is getting attention in this niche right now: use social_keyword_insight for the "
        'trend, related long-tail keywords and live hot topics around "{niche}", and social_search and '
        "social_trending for recent Douyin posts on it. Judge only from what the tools actually return this "
        "time; never pass off an old impression from memory as today's trend.\n"
        "2. Pick 3 topics. For each, write:\n"
        "   - a title\n"
        "   - the opening line (the hook for the first 3 seconds)\n"
        "   - why now: the data point or recent posts it rests on\n"
        "   - a short outline in 3 to 5 steps\n"
        "3. If the ideas from your previous run are attached, take new angles instead of repeating them.\n"
        "4. If a tool is unavailable or finds nothing, say which step came back empty, and mark the ideas "
        "as educated guesses rather than data-backed.",
    ),
    "slots": (
        {
            "name": "niche", "type": "text", "label": ZhEn("你的赛道/领域", "Your niche"),
            "help": ZhEn("比如：家居好物、职场穿搭、宠物用品", "e.g. home finds, office outfits, pet supplies"),
        },
        {
            "name": "positioning", "type": "text", "optional": True,
            "label": ZhEn("账号定位或风格（可不填）", "Account angle or style (optional)"),
            "default": ZhEn("不限，按这个赛道常见的风格", "Open, whatever suits the niche"),
            "help": ZhEn("比如：真人出镜讲干货、轻松搞笑", "e.g. on-camera tips, light and funny"),
        },
        _time_slot(ZhEn("每天几点发给你", "What time each day?"), "09:00"),
        _DELIVER_SLOT,
    ),
}

_BENCHMARK_UPDATES: dict[str, Any] = {
    "key": "peer-account-updates",
    "category": "creator",
    "schedule_template": "{minute} {hour} * * *",
    "tags": ("apex", "creator", CONTINUITY_TAG),
    "title": ZhEn("对标账号更新提醒", "Competitor account updates"),
    "description": ZhEn(
        "每天晚上看一遍你关注的对标账号，有新作品就列出来：标题、发布时间、点赞和评论数，再说一句值得学的地方。"
        "没有更新就不打扰你。",
        "Every evening, a check on the accounts you follow: any new video is listed with its title, posting "
        "time, likes and comments, plus one thing worth learning. Nothing new, no message.",
    ),
    "prompt_template": ZhEn(
        "检查下面这些对标账号有没有发新作品：\n{account_links}\n\n"
        '1. 对每个链接调用 creator_top_posts(url=这个链接, sort_by="published", scan_limit=20)，读出最近发布的作品。'
        "附了上一次的结果时，再加上 since=那次「本次检查时间」的日期；新作品指发布时间晚于那次检查时间的作品。\n"
        "2. 每条新作品写：标题、发布时间、点赞数、评论数，再用一句话说值得学的地方（选题、开头、拍法，或者评论区在问什么）。\n"
        "3. 没有上一次结果时（第一次运行），每个账号列出最近一条作品当作起点，并说明以后只在有新作品时提醒。\n"
        "4. 某个账号读不出来（链接不对、账号不公开、工具报错），直接写是哪个链接、什么原因，不要猜它有没有更新。\n"
        "5. 最后写一行「本次检查时间：」加上本次运行的时间。\n"
        "6. 不是第一次运行、所有账号都读到了、也都没有新作品时，只回复 [SILENT]。",
        "Check whether these competitor accounts have posted new videos:\n{account_links}\n\n"
        '1. For each link, call creator_top_posts(url=<that link>, sort_by="published", scan_limit=20) to '
        "read its latest posts. When your previous report is attached, also pass since=<the date of that "
        'report\'s "Checked at" time>; a video is new if it was posted after that time.\n'
        "2. For each new video, write: title, posting time, likes and comments, and one line on what is "
        "worth learning from it (the topic, the opening, how it was filmed, or what commenters ask).\n"
        "3. With no previous report (the first run), list each account's latest video as the starting point, "
        "and say that from now on you only report new ones.\n"
        "4. If an account can't be read (wrong link, private account, a tool error), say plainly which link "
        "and why; never guess whether it posted.\n"
        '5. End with one line: "Checked at:" followed by this run\'s time.\n'
        "6. If this is not the first run, every account could be read and none has a new video, reply with "
        "exactly [SILENT].",
    ),
    "slots": (
        {
            "name": "account_links", "type": "text",
            "label": ZhEn("对标账号主页链接", "Competitor profile links"),
            "help": ZhEn(
                "每行一个抖音主页链接（抖音 App 进对方主页 → 右上角分享 → 复制链接）",
                "One Douyin profile link per line (Douyin app: their profile → Share → Copy link)",
            ),
        },
        _time_slot(ZhEn("每天几点检查", "What time each day?"), "20:00"),
        _DELIVER_SLOT,
    ),
}

_PRODUCT_WATCH: dict[str, Any] = {
    "key": "price-stock-watch",
    "category": "ecommerce",
    "schedule_template": "0 */6 * * *",
    "tags": ("apex", "ecommerce", CONTINUITY_TAG),
    "title": ZhEn("商品价格和库存监控", "Price and stock watch"),
    "description": ZhEn(
        "每 6 小时打开一遍你给的商品页面，读价格和库存，符合你设的条件才告诉你。页面要登录或打不开时会直接说，不会猜。",
        "Every 6 hours, the product pages you give are opened to read price and stock; you only hear about "
        "changes that match your condition. A page that needs a login or won't open is reported as such, "
        "never guessed.",
    ),
    "prompt_template": ZhEn(
        "检查下面这些商品页面的价格和库存：\n{product_links}\n\n提醒条件：{alert}\n\n"
        "1. 用浏览器工具（browser_exec）逐个打开链接，读出现在的价格（写上币种；有券后价、活动价就分开写）"
        "和库存状态（有货、缺货、下架）。\n"
        "2. 页面要求登录、出现验证或人机检查、打不开或被拦截时，不要尝试登录或绕过，也不要猜价格："
        "直接写哪个链接没读到、看到的是什么（比如「要求登录」）。上一次的记录里已经注明读不出来、"
        "这次还是读不出来的，不用再单独报告。\n"
        "3. 附了上一次的结果时，和其中的「当前记录」比，只报告符合提醒条件的变化：\n"
        "   - 降价：价格比记录里低\n"
        "   - 有货：记录里是缺货或下架，这次有货\n"
        "   - 任何变化：价格或库存和记录里不一样\n"
        "   每条写：商品、记录里的情况、现在的情况、读取时间。\n"
        "   库存状态变了但不符合提醒条件时（比如提醒条件是有货，商品这次缺货了），也简短写一句，"
        "这样之后恢复有货时才比得出来。\n"
        "4. 没有上一次结果时（第一次运行），列出每个商品现在的价格和库存，作为以后比较的起点。\n"
        "5. 每次报告最后都写一节「当前记录」：每个链接一行，写价格、库存和读取时间；"
        "这次没读到的链接沿用上次的记录，并注明「本次未读到」。\n"
        "6. 不是第一次运行、没有符合提醒条件的变化、库存状态没变、也没有新出现读不出来的链接时，只回复 [SILENT]。",
        "Check the price and stock on these product pages:\n{product_links}\n\nAlert condition: {alert}\n\n"
        "1. Open each link with the browser tool (browser_exec) and read the current price (with its "
        "currency; list a coupon or sale price separately) and the stock status (in stock, out of stock, "
        "delisted).\n"
        "2. If a page asks for a login, shows a verification or human check, won't open or is blocked, do "
        "not try to log in or get around it, and do not guess the price: say which link could not be read "
        'and what you saw (for example "asks for a login"). A link your previous record already marks as '
        "unreadable that still can't be read needs no new report.\n"
        '3. When your previous report is attached, compare with its "Current record" and report only '
        "changes that meet the alert condition:\n"
        "   - Price drop: the price is lower than the record\n"
        "   - Back in stock: the record says out of stock or delisted, and it is in stock now\n"
        "   - Any change: the price or stock differs from the record\n"
        "   For each, write: the product, the record, what it is now, and when it was read.\n"
        "   If the stock status changed but misses the alert condition (say the condition is Back in stock "
        "and the product just sold out), still note it in one line, so a later restock can be spotted.\n"
        "4. With no previous report (the first run), list every product's current price and stock as the "
        "starting point for later checks.\n"
        '5. End every report with a "Current record" section: one line per link with price, stock and '
        'when it was read; for a link not read this time, keep its previous values and mark it "not read '
        'this time".\n'
        "6. If this is not the first run, nothing meets the alert condition, no stock status changed and no "
        "link newly failed to read, reply with exactly [SILENT].",
    ),
    "slots": (
        {
            "name": "product_links", "type": "text",
            "label": ZhEn("商品链接", "Product links"),
            "help": ZhEn("每行一个商品页面链接", "One product page link per line"),
        },
        {
            "name": "alert", "type": "enum",
            "label": ZhEn("什么时候提醒你", "When should you hear about it?"),
            "default": ZhEn("降价", "Price drop"),
            "options": ZhEn(("降价", "有货", "任何变化"), ("Price drop", "Back in stock", "Any change")),
            "help": ZhEn(
                "降价：比上次记录便宜；有货：上次没货、这次有货；任何变化：价格或库存一有变化就告诉你",
                "Price drop: cheaper than the last record; Back in stock: out of stock last time, in stock "
                "now; Any change: any change in price or stock",
            ),
        },
        _DELIVER_SLOT,
    ),
}

_WEEKLY_REVIEW: dict[str, Any] = {
    "key": "weekly-data-review",
    "category": "creator",
    "schedule_template": "{minute} {hour} * * 1",
    "tags": ("apex", "creator", CONTINUITY_TAG),
    "title": ZhEn("每周数据复盘", "Weekly review"),
    "description": ZhEn(
        "每周一上午看你上周发的作品和公开数据，和再前一周比：哪些做得好、哪些不好，再给下周 3 条建议。",
        "Every Monday morning, last week's posts and their public numbers next to the week before: what "
        "worked, what didn't, and three suggestions for next week.",
    ),
    "prompt_template": ZhEn(
        "给这个账号做上周的数据复盘：{account_link}\n\n"
        '1. 调用 creator_top_posts(url=上面的链接, since=上上周一的日期, sort_by="like_rate", scan_limit=60)，'
        "读最近两周发布的作品和公开数据：点赞、评论、收藏、分享，工具补得到播放量时也带上。"
        "工具说明没扫完全部作品时，在复盘里写明统计可能不全。\n"
        "2. 按发布日期分成上周（周一到周日）和再前一周，各写：发了几条、每条的标题和数据、合计和平均。\n"
        "3. 两周对比：哪些做得好、哪些不好，可能的原因（选题、开头、时长、发布时间）。只凭标题和数字得出的判断，写明是推断。\n"
        "4. 给下周 3 条具体建议。附了上一次的复盘时，顺带看看那次的建议这周有没有用上、效果怎么样。\n"
        "5. 公开数据里没有的数字（比如工具没补到的播放量，还有完播率、粉丝增量，这些只有账号本人在抖音创作者中心看得到），"
        "直接写「公开数据里没有」，不要估算或编造。\n"
        "6. 账号读不出来时，直接说读不出来和原因，不要编数据。",
        "Review last week's numbers for this account: {account_link}\n\n"
        "1. Call creator_top_posts(url=<the link above>, since=<the date of Monday the week before last>, "
        'sort_by="like_rate", scan_limit=60) to read the posts of the last two weeks with their public '
        "numbers: likes, comments, collects and shares, plus plays where the tool fills them in. If the "
        "tool says it did not scan every post, say in the review that the counts may be incomplete.\n"
        "2. Split them by posting date into last week (Monday to Sunday) and the week before. For each week "
        "write: how many posts, each post's title and numbers, and the totals and averages.\n"
        "3. Compare the two weeks: what worked, what didn't, and the likely reasons (topic, opening, length, "
        "posting time). Mark judgments drawn only from titles and numbers as inferences.\n"
        "4. Give 3 concrete suggestions for next week. When your previous review is attached, also check "
        "whether its suggestions showed up this week and how they did.\n"
        "5. For numbers public data does not include (plays the tool could not fill in, completion rate, "
        "follower growth: only the account owner sees those, in Douyin's Creator Center), write \"not in "
        'public data"; never estimate or make them up.\n'
        "6. If the account can't be read, say so and why; never make up numbers.",
    ),
    "slots": (
        {
            "name": "account_link", "type": "text",
            "label": ZhEn("我的账号主页链接", "Your profile link"),
            "help": ZhEn(
                "抖音 App 进自己的主页 → 右上角分享 → 复制链接，整段贴进来",
                "Douyin app: your profile → Share → Copy link, then paste it all here",
            ),
        },
        _time_slot(ZhEn("周一几点复盘", "What time on Mondays?"), "10:00"),
        _DELIVER_SLOT,
    ),
}

TEMPLATES: tuple[dict[str, Any], ...] = (_TOPIC_IDEAS, _BENCHMARK_UPDATES, _PRODUCT_WATCH, _WEEKLY_REVIEW)


def _pick(value: Any, language: str) -> Any:
    return getattr(value, language) if isinstance(value, ZhEn) else value


def blueprint_specs(language: str) -> list[dict[str, Any]]:
    """The templates as ``register_automation_blueprint`` keyword arguments (plus ``key``), in
    ``language`` (``en``, anything else is Chinese)."""
    lang = "en" if language == "en" else "zh"
    specs = []
    for template in TEMPLATES:
        spec = {name: _pick(value, lang) for name, value in template.items() if name != "slots"}
        spec["slots"] = [{name: _pick(value, lang) for name, value in slot.items()} for slot in template["slots"]]
        specs.append(spec)
    return specs


def register(ctx) -> None:
    for spec in blueprint_specs(ui_language()):
        fields = dict(spec)
        ctx.register_automation_blueprint(fields.pop("key"), **fields)
