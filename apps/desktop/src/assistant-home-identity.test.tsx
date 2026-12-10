/**
 * hc-1353 助手主页, the off-state: with `desktop_features.assistant_home` off (the default), the
 * header over the conversation is what it was before the home panel — a pill with the face and the
 * name of the assistant on screen, and nothing to press. Recorded on the code before hc-1353.
 */
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { I18nProvider, setRuntimeI18nLocale } from '@/i18n'
import { resetMainThreadForTest } from '@/store/main-thread'
import { setSingleThreadFlagForTest } from '@/store/single-thread'
import {
  $botIntent,
  apexBot,
  namedBot,
  resetBotRosterForTest,
  setMultiBotFlagForTest
} from '@/store/single-thread-bots'
import { setToolViewMode } from '@/store/tool-view'

import { SingleThreadHeader } from './app/single-thread/thread-header'

const WRITER = namedBot({
  name: 'apex-bot-2',
  ui_meta: { apex: { color: 'rose', created: 1_761_541_200_000, name: '小红书文案', shape: 'hexagon' } }
})

function header(): string {
  const { container } = render(
    <I18nProvider configClient={null} initialLocale="zh">
      <SingleThreadHeader />
    </I18nProvider>
  )

  return container.innerHTML.replace(/«r[^»]*»|:r[^:]*:|radix-[\w:«»-]+/g, '«id»')
}

beforeEach(() => {
  setRuntimeI18nLocale('zh')
  setSingleThreadFlagForTest(true)
  setToolViewMode('product')
})

afterEach(() => {
  cleanup()
  $botIntent.set(null)
  setMultiBotFlagForTest(false)
  setSingleThreadFlagForTest(false)
  resetBotRosterForTest()
  resetMainThreadForTest()
})

describe('hc-1353: with assistant_home off, the header over the conversation is what it was', () => {
  it('one assistant: APEX’s pill', async () => {
    await expect(header()).toMatchFileSnapshot('./__identity__/assistant-home/header-apex.html')
  })

  it('several assistants: the pill of the one on screen', async () => {
    setMultiBotFlagForTest(true)
    resetBotRosterForTest([apexBot(), WRITER])
    $botIntent.set('apex-bot-2')

    await expect(header()).toMatchFileSnapshot('./__identity__/assistant-home/header-named.html')
  })
})
