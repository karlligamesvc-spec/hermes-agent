/**
 * hc-1321: Chinese recurrence phrases for the 定时执行 pill (suggestion-providers/cron.ts).
 *
 * The pill's matcher only knew English ("every morning", "daily"), so 「每天早上 9 点给我 3 个选题」
 * never offered it. matchRecurrence falls back to this matcher when no English phrase fires. Same
 * contract as the English one: narrow, high-precision phrases, the phrase that fired is returned for
 * the tooltip, and nothing here reads a schedule out of the words. Clicking the pill only puts the
 * prefix in front of the draft; after sending, the model turns the words into a schedule for the
 * cronjob tool, whose parser takes cron expressions, intervals and times and refuses Chinese, so a
 * Chinese phrase never becomes a schedule by itself.
 *
 * Fires on (Arabic or Chinese numerals, simplified or traditional):
 * - 每天 / 每日 / 天天, 每天早上 / 中午 / 晚上…, 每晚, 每早
 * - 每周 / 每星期 / 每礼拜, optionally with the day: 每周一, 每星期天, 每个周末, 每周末
 * - 每个工作日, and 工作日 on its own (工作日早上提醒我打卡)
 * - 每月 / 每个月 + the day: 每月 1 号, 每个月十五号, 每月的 15 日
 * - 每小时, 每分钟, 每隔 N 小时, 每 N 分钟, 每三天, 每两周, 每半小时
 *
 * Stays quiet on one-off times and lookalikes: 今天下午三点, 明天, 这周末去哪玩, 每次, 每个人, 每一步,
 * 今天天气 (天天 straddling two words), 3 个工作日内, 下个工作日, 工作日志, money per month
 * (每月 3000 元, 每个月花多少钱) and 每一天 (「珍惜每一天」).
 */

// Chinese numerals as people type them in a schedule: 两 / 兩 for two, 半 for half.
const ZH_DIGITS = '一二两兩三四五六七八九十百半'
const NUMBER = `(?:\\d+|[${ZH_DIGITS}]+)`
// Without 隔 a leading 一 is "every single" (每一天, 每一步), not an interval.
const NUMBER_NOT_ONE = `(?:\\d+|[二两兩三四五六七八九十百半][${ZH_DIGITS}]*)`
const UNIT = '(?:秒[钟鐘]?|分[钟鐘]|[个個]?小[时時]|[个個]?[钟鐘][头頭]|天|日|[周週]|[个個]?星期|[个個]?[礼禮]拜|[个個]?月)'
// The day after 每周 / 每星期, unless it counts something (每周三次, 每周两天).
const WEEKDAY = '(?:[一二三四五六日天1-7](?![次个個天日小分遍回趟])|末)'
// 天天 starts a phrase, or follows a subject or helper word (提醒我天天喝水); after any other
// character it is the tail of a day word (今天天气, 星期天天气).
const DAILY_REPEAT = '(?:(?<!\\p{Script=Han})|(?<=[我你他她它咱们們要请請帮幫就都也还還得会會能想让讓给給]))天天'

const ZH_RECURRENCE_RE = new RegExp(
  [
    `每隔\\s*${NUMBER}\\s*${UNIT}`,
    `每\\s*${NUMBER_NOT_ONE}\\s*${UNIT}`,
    '每天(?:早上|早晨|上午|中午|下午|傍晚|晚上|夜里|夜裡|凌晨)?',
    '每日',
    '每晚',
    '每早',
    '每[个個]?(?:小[时時]|[钟鐘][头頭])',
    '每分[钟鐘]',
    `每[个個]?(?:[周週]|星期|[礼禮]拜)${WEEKDAY}?`,
    '每[个個]?工作日',
    '每[个個]?月的?\\s*(?:\\d{1,2}|[一二三四五六七八九十]{1,3})\\s*[号號日]',
    DAILY_REPEAT,
    // Not a count or a relative day (3个工作日内, 下个工作日), not 工作日志 / 工作日记.
    '(?<![\\d一二两兩三四五六七八九十几幾个個下上这這那前后後本])工作日(?![志记記])'
  ].join('|'),
  'u'
)

/** The Chinese recurrence phrase in ``text`` that fired, or null. */
export function matchChineseRecurrence(text: string): string | null {
  return ZH_RECURRENCE_RE.exec(text)?.[0] ?? null
}
