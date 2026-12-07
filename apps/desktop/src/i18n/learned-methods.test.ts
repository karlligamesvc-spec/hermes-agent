/**
 * hc-1322 copy rules, for every locale the app can be in: product-mode copy names
 * no engine words and never the engine's brand, and the Chinese locales carry no
 * English (a missing line would otherwise show English with no error).
 */
import { describe, expect, it } from 'vitest'

import { englishWords } from '@/test/zh-copy'

import { LEARNED_METHODS_COPY, type LearnedMethodsCopy } from './learned-methods'
import type { Locale } from './types'

const LOCALES = Object.keys(LEARNED_METHODS_COPY) as Locale[]

/** Every line a user can read, the dialog title filled in the way the page fills it. */
function lines({ entry, settings }: LearnedMethodsCopy): string[] {
  const { confirmTitle, origin, ...plain } = settings

  return [...Object.values(entry), ...Object.values(plain), ...Object.values(origin), confirmTitle('剪辑三步法')]
}

describe('学会的做法 copy', () => {
  it.each(LOCALES)('%s names no engine words', locale => {
    const text = lines(LEARNED_METHODS_COPY[locale])

    // Landing check: every line was read.
    expect(text).toHaveLength(16)
    expect(text.join('\n')).not.toMatch(/hermes|skill|slash|profile|gateway|blueprint|cron|\/learn|\/refine/i)
  })

  it.each<Locale>(['zh', 'zh-hant'])('%s has no English', locale => {
    expect(englishWords(lines(LEARNED_METHODS_COPY[locale]).join('\n'))).toEqual([])
  })
})
