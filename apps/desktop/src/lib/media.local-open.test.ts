import { fileURLToPath } from 'node:url'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { $connection } from '@/store/session'

import { mediaExternalUrl, resolveMediaDisplaySrc } from './media'

/**
 * hc-1320: a file on this computer is opened by its whole name. Main reads the address with
 * `new URL(...)` and `fileURLToPath` (electron/hardening.ts `resolveRequestedPathForIpc`), so
 * a raw `#` or `?` cut the name short and a raw `%` made it throw (upstream #84361).
 */

const DESKTOP = '/Users/xiaoman/Desktop'
const WIN_DESKTOP = String.raw`C:\Users\xiaoman\Desktop`

beforeEach(() => {
  $connection.set({ mode: 'local' } as never)
})

afterEach(() => {
  $connection.set(null)
  vi.unstubAllGlobals()
})

describe('mediaExternalUrl for a file on this computer', () => {
  it.each([
    ['a plain name', `${DESKTOP}/report.docx`, `file://${DESKTOP}/report.docx`, `${DESKTOP}/report.docx`, false],
    [
      'spaces',
      `${DESKTOP}/Agent report_1a2b3c4d.docx`,
      `file://${DESKTOP}/Agent report_1a2b3c4d.docx`,
      `${DESKTOP}/Agent report_1a2b3c4d.docx`,
      false
    ],
    ['Chinese', `${DESKTOP}/选题方案.docx`, `file://${DESKTOP}/选题方案.docx`, `${DESKTOP}/选题方案.docx`, false],
    [
      '#',
      `${DESKTOP}/家常菜做法 #家常菜.docx`,
      `file://${DESKTOP}/家常菜做法 %23家常菜.docx`,
      `${DESKTOP}/家常菜做法 #家常菜.docx`,
      false
    ],
    ['?', `${DESKTOP}/为什么要做?.pptx`, `file://${DESKTOP}/为什么要做%3F.pptx`, `${DESKTOP}/为什么要做?.pptx`, false],
    ['%', `${DESKTOP}/完成度 100%.xlsx`, `file://${DESKTOP}/完成度 100%25.xlsx`, `${DESKTOP}/完成度 100%.xlsx`, false],
    ['a literal %25', `${DESKTOP}/折扣%25.xlsx`, `file://${DESKTOP}/折扣%2525.xlsx`, `${DESKTOP}/折扣%25.xlsx`, false],
    [
      'a file:// address, kept as given',
      `file://${DESKTOP}/Agent%20report.docx`,
      `file://${DESKTOP}/Agent%20report.docx`,
      `${DESKTOP}/Agent report.docx`,
      false
    ],
    [
      'a Windows path with # and a space',
      `${WIN_DESKTOP}\\家常菜 #1.docx`,
      `file://${WIN_DESKTOP}\\家常菜 %231.docx`,
      `${WIN_DESKTOP}\\家常菜 #1.docx`,
      true
    ],
    [
      'a Windows path with %',
      `${WIN_DESKTOP}\\完成度 100%.xlsx`,
      `file://${WIN_DESKTOP}\\完成度 100%25.xlsx`,
      `${WIN_DESKTOP}\\完成度 100%.xlsx`,
      true
    ]
  ])('%s', (_label, path, href, file, windows) => {
    expect(mediaExternalUrl(path)).toBe(href)
    expect(fileURLToPath(new URL(href), { windows })).toBe(file)
  })
})

describe('a picture shown without the desktop bridge', () => {
  // resolveMediaDisplaySrc's last resort, the <img> source for chat pictures and 产物's
  // thumbnails when the page has no file reader. The browser decodes the address once.
  it.each([`${DESKTOP}/封面 #家常菜_1a2b3c4d.png`, `${DESKTOP}/完成度 100%_1a2b3c4d.png`])(
    '%s is the source',
    async file => {
      vi.stubGlobal('hermesDesktop', undefined)

      const src = await resolveMediaDisplaySrc(file)

      expect(fileURLToPath(new URL(src))).toBe(file)
    }
  )
})
