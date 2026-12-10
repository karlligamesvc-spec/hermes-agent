import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { PALETTE_AREA, type PaletteContribution } from '@/app/command-palette/contrib'
import { registry } from '@/contrib/registry'
import { setRuntimeI18nLocale } from '@/i18n'
import { setProductBorrowedForTest } from '@/store/product-borrowed'
import { setSingleThreadFlagForTest } from '@/store/single-thread'
import { setToolViewMode } from '@/store/tool-view'

import { DEVELOPER_VIEW_ROW_ID } from './developer-view-row'
import { $developerViewRevealed, endSessionReveal, pageClosed } from './product-policy'

/**
 * hc-1349: 「临时看开发者视图」 is the one way into the session layer. It is a ⌘K
 * row that exists only while the table shows it (product mode, borrowed
 * defaults on), so every palette pinned elsewhere is untouched by default.
 */

const paletteIds = () => registry.getArea(PALETTE_AREA).map(c => c.id)

const devRow = () =>
  registry.getArea(PALETTE_AREA).find(c => c.id === DEVELOPER_VIEW_ROW_ID)?.data as PaletteContribution

let disposeOthers: () => void

beforeEach(() => {
  disposeOthers = registry.registerMany([
    { area: PALETTE_AREA, data: { id: 'a', label: 'A', run: () => {} }, id: 'census-a' },
    { area: PALETTE_AREA, data: { id: 'b', label: 'B', run: () => {} }, id: 'census-b' }
  ])
})

afterEach(() => {
  disposeOthers()
  setProductBorrowedForTest(false)
  setToolViewMode('product')
  setSingleThreadFlagForTest(false)
  endSessionReveal()
  setRuntimeI18nLocale('en')
})

describe('「临时看开发者视图」 in ⌘K', () => {
  it.each([
    ['switch off', false, 'product', false],
    ['switch off, borrowed', false, 'product', true],
    ['developer mode', true, 'technical', false],
    ['developer mode, borrowed', true, 'technical', true],
    ['product mode', true, 'product', false]
  ] as const)('is not a row: %s', (_, flag, view, borrowed) => {
    setSingleThreadFlagForTest(flag)
    setToolViewMode(view)
    setProductBorrowedForTest(borrowed)

    expect(paletteIds()).toEqual(['census-a', 'census-b'])
  })

  it('is a row in product mode with the borrowed defaults on, added after the others without moving them', () => {
    setSingleThreadFlagForTest(true)
    setProductBorrowedForTest(true)

    expect(paletteIds()).toEqual(['census-a', 'census-b', DEVELOPER_VIEW_ROW_ID])

    setProductBorrowedForTest(false)

    expect(paletteIds()).toEqual(['census-a', 'census-b'])
  })

  it('opens the developer view for this window, then puts it away, and says which it will do', () => {
    setRuntimeI18nLocale('zh')
    setSingleThreadFlagForTest(true)
    setProductBorrowedForTest(true)

    expect({ detail: devRow().detail?.(), label: devRow().label }).toEqual({
      detail: '只在这个窗口，重启后恢复',
      label: '临时看开发者视图'
    })
    expect(pageClosed('skills')).toBe(true)

    devRow().run()

    expect($developerViewRevealed.get()).toBe(true)
    expect(pageClosed('skills')).toBe(false)
    expect(devRow().label).toBe('收起开发者视图')

    devRow().run()

    expect($developerViewRevealed.get()).toBe(false)
    expect(pageClosed('skills')).toBe(true)
  })

  it('speaks English and Traditional Chinese too', () => {
    setSingleThreadFlagForTest(true)
    setProductBorrowedForTest(true)

    expect(devRow().label).toBe('Show the developer view for now')

    setRuntimeI18nLocale('zh-hant')

    expect(devRow().label).toBe('臨時看開發者視圖')
  })
})
