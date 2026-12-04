import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { I18nProvider, type Locale, setRuntimeI18nLocale } from '@/i18n'
import { setSingleThreadFlagForTest } from '@/store/single-thread'
import { setToolViewMode } from '@/store/tool-view'

import { ArtifactsView } from './index'

/**
 * hc-1320: in product mode the page is called what its row in 设置 › 助手与记录 calls it
 * (the row is pinned in app/settings/product-account-settings.test.tsx). Developer mode
 * and the switch off keep the catalog's 交付物.
 */

vi.mock('@/hermes', async () => ({
  ...(await vi.importActual('@/hermes')),
  listAllProfileSessions: async () => ({ sessions: [] }),
  getAllSessionMessages: async () => ({ messages: [] })
}))

afterEach(() => {
  cleanup()
  setSingleThreadFlagForTest(false)
  setToolViewMode('product')
  setRuntimeI18nLocale('en')
})

describe("the page's name", () => {
  function renderPage(locale: Locale) {
    setRuntimeI18nLocale(locale)

    return render(
      <I18nProvider configClient={null} initialLocale={locale}>
        <MemoryRouter>
          <ArtifactsView />
        </MemoryRouter>
      </I18nProvider>
    )
  }

  // The page header: its h1 is the name, the line under it says what the page holds.
  async function header() {
    const title = await screen.findByRole('heading', { level: 1 })

    return { line: title.nextElementSibling?.textContent, title: title.textContent }
  }

  it.each([
    ['zh', '产物', '对话里做出来的图片、视频和文件。'],
    ['zh-hant', '成品', '對話裡做出來的圖片、影片和檔案。'],
    ['en', 'Artifacts', 'Images, videos and files made in your conversations.']
  ] as const)('product mode, %s: what its 设置 row says', async (locale, title, line) => {
    setToolViewMode('product')
    setSingleThreadFlagForTest(true)
    renderPage(locale)

    expect(await header()).toEqual({ line, title })
  })

  it.each([
    ['developer mode', true, 'technical'],
    ['the switch off', false, 'product']
  ] as const)('%s keeps the catalog words', async (_label, flag, toolView) => {
    setToolViewMode(toolView)
    setSingleThreadFlagForTest(flag)
    renderPage('zh')

    expect(await header()).toEqual({ line: '集中查看会话和工作流产生的真实图片、文件与链接。', title: '交付物' })
  })
})
