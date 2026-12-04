import { fileURLToPath } from 'node:url'

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { mediaMarkdownHref } from '@/lib/media'
import { $connection } from '@/store/session'
import { setSingleThreadFlagForTest } from '@/store/single-thread'

import { MarkdownTextContent } from './markdown-text'

/**
 * hc-1320: when the chat cannot show a picture it sent (developer mode, or the switch off),
 * its 「Open …」 link opens that file, `%` in the name included (upstream #84361). hc-1325: a
 * name with `#` or `?` gets this link too. Before, `mediaKind` read such a path only up to
 * them, so the chat showed that picture as a file card instead.
 */

const IMAGES = '/Users/xiaoman/.apexnodes/cache/images'

describe("the chat's open link for a picture it cannot show", () => {
  const openExternal = vi.fn()

  beforeEach(() => {
    openExternal.mockReset().mockResolvedValue(true)
    setSingleThreadFlagForTest(false)
    $connection.set({ mode: 'local' } as never)
    vi.stubGlobal('hermesDesktop', {
      openExternal,
      readFileDataUrl: vi.fn().mockRejectedValue(new Error('unreadable'))
    })
  })

  afterEach(() => {
    cleanup()
    $connection.set(null)
    vi.unstubAllGlobals()
  })

  it.each([
    `${IMAGES}/完成度 100%_1a2b3c4d.png`,
    `${IMAGES}/折扣%25_1a2b3c4d.png`,
    `${IMAGES}/一只橘猫 #萌宠_1a2b3c4d.png`,
    `${IMAGES}/为什么要做?_1a2b3c4d.png`
  ])(
    '%s opens that file',
    async file => {
      const name = file.split('/').pop()!

      render(<MarkdownTextContent isRunning={false} text={`[${name}](${mediaMarkdownHref(file)})`} />)
      fireEvent.click(await screen.findByRole('link', { name: `Open ${name}` }))

      expect(openExternal).toHaveBeenCalledTimes(1)
      expect(fileURLToPath(new URL(openExternal.mock.calls[0]![0] as string))).toBe(file)
    }
  )
})
