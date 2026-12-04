/**
 * hc-1321: Chinese recurrence phrases fire the 定时执行 pill (cron-zh.ts, behind matchRecurrence),
 * and one-off times and lookalikes stay quiet.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'

import { $composerSuggestionsBySession, clearDraftSuggestions, sampleComposerDraft } from '@/store/composer-suggestions'

import { matchRecurrence } from './cron'

afterEach(() => {
  clearDraftSuggestions('zh-draft')
  vi.useRealTimers()
})

describe('Chinese recurrence phrases', () => {
  it.each([
    ['每天提醒我喝水', '每天'],
    ['每日给我一条行业新闻', '每日'],
    ['天天给我推送热点', '天天'],
    ['提醒我天天喝水', '天天'],
    ['每天早上9点给我3个选题', '每天早上'],
    ['每天中午提醒我吃饭', '每天中午'],
    ['每天晚上十点帮我复盘', '每天晚上'],
    ['每晚帮我总结一下今天', '每晚'],
    ['每早给我发天气', '每早'],
    ['每周一早上提醒我开周会', '每周一'],
    ['每星期五下午发周报', '每星期五'],
    ['每周日晚上提醒我', '每周日'],
    ['每周天整理一下素材', '每周天'],
    ['每周给我一份数据报告', '每周'],
    ['每周三次健身提醒', '每周'], // 三次 counts, it is not Wednesday
    ['每个周末帮我列个计划', '每个周末'],
    ['工作日早上提醒我打卡', '工作日'],
    ['每个工作日下班前提醒我', '每个工作日'],
    ['每月1号提醒我交房租', '每月1号'],
    ['每个月十五号对一下账', '每个月十五号'],
    ['每月的 15 日提醒我报税', '每月的 15 日'],
    ['每小时检查一次库存', '每小时'],
    ['每隔2小时看一下价格', '每隔2小时'],
    ['每隔两个小时看一下价格', '每隔两个小时'],
    ['每10分钟刷新一次', '每10分钟'],
    ['每五分钟检查一下', '每五分钟'],
    ['每三天提醒我浇花', '每三天'],
    ['每两周回顾一次', '每两周'],
    ['每半小时提醒我站起来', '每半小时'],
    ['每隔一天提醒我', '每隔一天'],
    ['每週一提醒我', '每週一'],
    ['每隔兩小時看一下價格', '每隔兩小時'],
    ['每個月十五號對賬', '每個月十五號']
  ])('fires on %s', (draft, phrase) => {
    expect(matchRecurrence(draft)).toBe(phrase)
  })

  it.each([
    '今天下午三点',
    '今天下午三点提醒我开会',
    '明天',
    '明天提醒我交报告',
    '这周末去哪玩',
    '每次',
    '每次都要我提醒你',
    '每个人',
    '每个人都有自己的节奏',
    '每一步',
    '每一步都要小心',
    '今天天气怎么样',
    '星期天天气好吗',
    '3个工作日内回复',
    '下个工作日再说',
    '帮我写工作日志',
    '每月 3000 元的预算够吗',
    '每个月花多少钱',
    '每一天都要开心'
  ])('stays quiet on %s', draft => {
    expect(matchRecurrence(draft)).toBeNull()
  })

  it('an English phrase in the same draft still wins', () => {
    expect(matchRecurrence('every day 每周一')).toBe('every day')
  })
})

describe('the 定时执行 pill on a Chinese draft', () => {
  async function pillsAfterTyping(draft: string) {
    vi.useFakeTimers()
    sampleComposerDraft('zh-draft', draft)
    await vi.advanceTimersByTimeAsync(600)

    return $composerSuggestionsBySession.get()['zh-draft'] ?? []
  }

  it('is offered, naming the phrase', async () => {
    const pills = await pillsAfterTyping('每天早上 9 点给我 3 个选题')

    expect(pills.map(pill => `${pill.provider}:${pill.id}`)).toEqual(['cron:schedule'])
    expect(pills[0].tip).toContain('每天早上')
  })

  it('is not offered for a one-off time', async () => {
    expect(await pillsAfterTyping('明天下午三点提醒我开会')).toEqual([])
  })
})
