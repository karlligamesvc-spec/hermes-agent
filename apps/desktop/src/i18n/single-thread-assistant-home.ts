/**
 * Copy for hc-1353 助手主页: the home that opens from the pill over the conversation — what the
 * assistant on screen is for, what it is doing now, and its scheduled runs.
 *
 * Kept beside the main catalogs (they are past the code-health size cap). Each locale is a whole
 * typed object, so a missing zh string is a type error rather than an English fallback; zh, zh-hant
 * and en are complete, ja and ar read en.
 */

import { useI18n } from './context'
import type { Locale } from './types'

export type AssistantHomeNow = 'call' | 'failed' | 'idle' | 'waiting' | 'working'

export interface AssistantHomeCopy {
  /** The pill's label once it can be pressed. */
  open: (name: string) => string
  title: (name: string) => string
  roleLabel: string
  /** APEX takes anything. */
  roleApex: string
  /** An assistant whose first-open questions are not answered yet. */
  roleOpen: string
  /** One whose answers were undone: it will not ask again. */
  roleUndone: string
  nowLabel: string
  now: Record<AssistantHomeNow, string>
  scheduledLabel: string
  scheduledLoading: string
  scheduledFailed: string
  scheduledNone: string
  scheduledOn: string
  scheduledOff: string
  nextRun: (time: string) => string
  scheduledMore: (count: number) => string
  scheduledAll: string
  untitledRun: string
}

const en: AssistantHomeCopy = {
  open: name => `Open ${name}’s home`,
  title: name => `${name}’s home`,
  roleLabel: 'What it does',
  roleApex: 'Anything. Start here when you are not sure who to ask.',
  roleOpen: 'Not set yet. It asks the first time you open it.',
  roleUndone: 'Not set. Tell it in the conversation any time.',
  nowLabel: 'Now',
  now: {
    call: 'In a call',
    failed: 'The last message did not send',
    idle: 'Free',
    waiting: 'Waiting for you',
    working: 'Working'
  },
  scheduledLabel: 'Scheduled runs',
  scheduledLoading: 'Reading…',
  scheduledFailed: 'Could not read them. Try again later.',
  scheduledNone: 'None yet.',
  scheduledOn: 'On',
  scheduledOff: 'Paused',
  nextRun: time => `Next ${time}`,
  scheduledMore: count => `${count} more`,
  scheduledAll: 'All scheduled runs',
  untitledRun: 'Untitled run'
}

const zh: AssistantHomeCopy = {
  open: name => `打开${name}的主页`,
  title: name => `${name}的主页`,
  roleLabel: '分工',
  roleApex: '什么都可以找它，不知道找谁就先找它。',
  roleOpen: '还没定，第一次打开它时会问。',
  roleUndone: '没记分工，随时在对话里告诉它。',
  nowLabel: '现在',
  now: {
    call: '通话中',
    failed: '上一条没发出去',
    idle: '空闲',
    waiting: '等你',
    working: '正在做'
  },
  scheduledLabel: '定时运行',
  scheduledLoading: '正在读…',
  scheduledFailed: '没读到，稍后再看。',
  scheduledNone: '还没有。',
  scheduledOn: '开着',
  scheduledOff: '停了',
  nextRun: time => `下次 ${time}`,
  scheduledMore: count => `还有 ${count} 个`,
  scheduledAll: '全部定时运行',
  untitledRun: '没起名的定时运行'
}

const zhHant: AssistantHomeCopy = {
  open: name => `打開${name}的主頁`,
  title: name => `${name}的主頁`,
  roleLabel: '分工',
  roleApex: '什麼都可以找它，不知道找誰就先找它。',
  roleOpen: '還沒定，第一次打開它時會問。',
  roleUndone: '沒記分工，隨時在對話裡告訴它。',
  nowLabel: '現在',
  now: {
    call: '通話中',
    failed: '上一則沒發出去',
    idle: '空閒',
    waiting: '等你',
    working: '正在做'
  },
  scheduledLabel: '定時執行',
  scheduledLoading: '正在讀…',
  scheduledFailed: '沒讀到，稍後再看。',
  scheduledNone: '還沒有。',
  scheduledOn: '開著',
  scheduledOff: '停了',
  nextRun: time => `下次 ${time}`,
  scheduledMore: count => `還有 ${count} 個`,
  scheduledAll: '全部定時執行',
  untitledRun: '沒取名的定時執行'
}

export const ASSISTANT_HOME_COPY: Readonly<Record<Locale, AssistantHomeCopy>> = {
  ar: en,
  en,
  ja: en,
  zh,
  'zh-hant': zhHant
}

export function useAssistantHomeCopy(): AssistantHomeCopy {
  return ASSISTANT_HOME_COPY[useI18n().locale]
}
