/**
 * hc-1322: the engine stores the prompt `/learn` turns into (agent/learn_prompt.py,
 * a page of English that names the engine) as your message. In single-thread
 * product mode the thread shows it as what you asked for, 「把这套做法学下来」,
 * live and after a reload alike (both read the stored row). Developer mode and
 * the switch off show the row as stored, and every other message is untouched.
 */
import { cleanup } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { stubThreadEnvironment } from '@/components/assistant-ui/test-utils'
import { setRuntimeI18nLocale } from '@/i18n'
import { LEARNED_METHODS_COPY } from '@/i18n/learned-methods'
import { assistant, mode, type Mode, renderThread, user, userRoots } from '@/test/user-message-kit'
import { englishWords, readableText } from '@/test/zh-copy'

// How build_learn_prompt('') begins (tests/apex_overlay/test_learn_entry_contract.py pins the head).
const LEARN_PROMPT = [
  '[/learn] The user wants you to learn a reusable skill from the request below, and save it.',
  '',
  'THE REQUEST:',
  'the workflow we just went through in this conversation — review the steps taken and distill them into a reusable skill',
  '',
  'Follow the Hermes skill-authoring standards exactly.'
].join('\n')

const ASKED = '把这三条剪成一条，配上字幕'
const MENTIONS = '[/learn] 是什么意思？' // Your own words that merely start the same way are not changed in developer mode.

const transcript = () => [
  user('u-asked', ASKED),
  assistant('a-asked', false, '剪好了。'),
  user('u-learn', LEARN_PROMPT),
  assistant('a-learn', false, '学下来了。')
]

const rowText = (id: string) => userRoots().find(root => root.getAttribute('data-message-id') === id)?.textContent ?? ''

beforeEach(() => {
  stubThreadEnvironment()
  setRuntimeI18nLocale('zh')
})

afterEach(() => {
  cleanup()
  mode('off')
  setRuntimeI18nLocale('en')
})

describe('single-thread product mode', () => {
  beforeEach(() => mode('single-thread'))

  it('shows the learn request as 「把这套做法学下来」, and your other messages as you wrote them', async () => {
    await renderThread(transcript())

    const learn = userRoots().find(root => root.getAttribute('data-message-id') === 'u-learn')!

    expect(learn.querySelector('[data-learn-request]')?.textContent).toBe(LEARNED_METHODS_COPY.zh.entry.label)
    expect(englishWords(readableText(learn))).toEqual([])
    expect(learn.textContent).not.toMatch(/Hermes|\/learn|skill/i)
    expect(rowText('u-asked')).toContain(ASKED)
    expect(window.document.querySelectorAll('[data-learn-request]')).toHaveLength(1)
  })
})

describe.each<Mode>(['developer', 'off'])('%s: rows show as stored', name => {
  beforeEach(() => mode(name))

  it('the learn request is the prompt, unchanged', async () => {
    await renderThread([...transcript(), user('u-mentions', MENTIONS), assistant('a-mentions', false, '……')])

    expect(window.document.querySelector('[data-learn-request]')).toBeNull()
    expect(rowText('u-learn')).toContain('[/learn] The user wants you to learn')
    expect(rowText('u-mentions')).toContain(MENTIONS)
    expect(rowText('u-asked')).toContain(ASKED)
  })
})
