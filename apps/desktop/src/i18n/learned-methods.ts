/**
 * Copy for hc-1322: 「把这套做法学下来」 in the composer's "+" menu (and the line
 * the thread shows for the request it sends), and the 「学会的做法」 section of
 * Settings › 记忆, both in single-thread product mode.
 *
 * Kept beside the main catalogs instead of inside them: those files are past
 * the code-health size cap (they may only shrink). Each locale is a whole typed
 * object, so a missing zh string is a type error rather than an English
 * fallback; zh, zh-hant and en are complete, ja and ar read en.
 */

import { useI18n } from './context'
import type { Locale } from './types'

export interface LearnedMethodsCopy {
  entry: {
    /** The "+" menu row, and what the thread shows for the request it sends. */
    label: string
    /** The line under the row: what it does and where the result is kept. */
    hint: string
    /** Why the row is off while a turn runs (on hover). */
    busy: string
    /** Why the row is off before anything was finished (on hover). */
    nothingYet: string
  }
  settings: {
    title: string
    /** Where they are kept and who follows them: this computer only, not the cloud assistant. */
    intro: string
    empty: string
    loading: string
    unavailable: string
    /** How it came to know it: the user asked (/learn), or it saved it on its own. */
    origin: { itself: string; you: string }
    remove: string
    /** The dialog's button while the delete runs. */
    removing: string
    confirmTitle: (name: string) => string
    confirmBody: string
    failed: string
  }
}

const en: LearnedMethodsCopy = {
  entry: {
    label: 'Learn this as a method',
    hint: 'Turns it into steps to follow next time, kept on this computer',
    busy: 'Still working. Learn it once this is done',
    nothingYet: 'Let it finish something first, then learn how it did it'
  },
  settings: {
    title: 'Learned methods',
    intro:
      'Methods you asked it to learn, and ones it worked out on its own. They are kept only on this computer: the assistant here follows them, your cloud assistant on WeChat or Feishu does not see them.',
    empty:
      'Nothing learned yet. When it has finished something, click "+" left of the input and choose "Learn this as a method".',
    loading: 'Reading…',
    unavailable: 'Can’t read them right now. Try again in a moment.',
    origin: { itself: 'It worked this out on its own', you: 'You asked it to learn this' },
    remove: 'Delete',
    removing: 'Deleting…',
    confirmTitle: name => `Delete "${name}"?`,
    confirmBody: 'The assistant on this computer will no longer follow it.',
    failed: 'Couldn’t delete it. Try again in a moment.'
  }
}

const zh: LearnedMethodsCopy = {
  entry: {
    label: '把这套做法学下来',
    hint: '整理成以后能照着做的步骤，存在这台电脑上',
    busy: '它还在做，等做完再学',
    nothingYet: '先让它做完一件事，再来学'
  },
  settings: {
    title: '学会的做法',
    intro:
      '你让它学下来的，和它自己总结的做法，都只存在这台电脑上：这台电脑上的助手会照着做，云端的微信、飞书助手看不到。',
    empty: '还没有学会的做法。它做完一件事后，点输入框左边的「+」，选「把这套做法学下来」。',
    loading: '正在读…',
    unavailable: '现在读不到，稍后再来看。',
    origin: { itself: '它自己总结的', you: '你让它学的' },
    remove: '删除',
    removing: '正在删除…',
    confirmTitle: name => `删除「${name}」？`,
    confirmBody: '删掉后，这台电脑上的助手以后不再照这套做法做。',
    failed: '没删掉，稍后再试。'
  }
}

const zhHant: LearnedMethodsCopy = {
  entry: {
    label: '把這套做法學下來',
    hint: '整理成以後能照著做的步驟，存在這台電腦上',
    busy: '它還在做，等做完再學',
    nothingYet: '先讓它做完一件事，再來學'
  },
  settings: {
    title: '學會的做法',
    intro:
      '你讓它學下來的，和它自己總結的做法，都只存在這台電腦上：這台電腦上的助手會照著做，雲端的微信、飛書助手看不到。',
    empty: '還沒有學會的做法。它做完一件事後，點輸入框左邊的「+」，選「把這套做法學下來」。',
    loading: '正在讀…',
    unavailable: '現在讀不到，稍後再來看。',
    origin: { itself: '它自己總結的', you: '你讓它學的' },
    remove: '刪除',
    removing: '正在刪除…',
    confirmTitle: name => `刪除「${name}」？`,
    confirmBody: '刪掉後，這台電腦上的助手以後不再照這套做法做。',
    failed: '沒刪掉，稍後再試。'
  }
}

export const LEARNED_METHODS_COPY: Readonly<Record<Locale, LearnedMethodsCopy>> = {
  ar: en,
  en,
  ja: en,
  zh,
  'zh-hant': zhHant
}

/** The copy in the window's language. */
export function useLearnedMethodsCopy(): LearnedMethodsCopy {
  return LEARNED_METHODS_COPY[useI18n().locale] ?? en
}
