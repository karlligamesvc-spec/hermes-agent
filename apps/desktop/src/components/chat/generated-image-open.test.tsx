import { fileURLToPath } from 'node:url'

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { $connection } from '@/store/session'
import { setSingleThreadFlagForTest } from '@/store/single-thread'
import { setToolViewMode } from '@/store/tool-view'

import { GeneratedImage } from './generated-image-result'

/**
 * hc-1320: a generated picture the app cannot read shows a link that opens the file itself.
 * Pictures are named after the prompt, so `#` (a hashtag), `?` and `%` reach the name; the
 * link opens the whole name (upstream #84361). The link is the same in product mode.
 */

const IMAGES = '/Users/xiaoman/.apexnodes/cache/images'

const FILES = [
  `${IMAGES}/一只橘猫 #萌宠_1a2b3c4d.png`,
  `${IMAGES}/为什么要做?_1a2b3c4d.png`,
  `${IMAGES}/完成度 100%_1a2b3c4d.png`
]

afterEach(() => {
  cleanup()
  $connection.set(null)
  setSingleThreadFlagForTest(false)
  vi.unstubAllGlobals()
})

describe('the open link of a generated picture the app cannot read', () => {
  const openExternal = vi.fn()

  beforeEach(() => {
    openExternal.mockReset().mockResolvedValue(true)
    setToolViewMode('product')
    setSingleThreadFlagForTest(true)
    $connection.set({ mode: 'local' } as never)
    vi.stubGlobal('hermesDesktop', {
      openExternal,
      readFileDataUrl: vi.fn().mockRejectedValue(new Error('unreadable'))
    })
  })

  it.each(FILES)('%s opens that file', async file => {
    const name = file.split('/').pop()!

    render(<GeneratedImage result={{ image: file, success: true }} />)
    fireEvent.click(await screen.findByRole('link', { name: label => label.endsWith(name) }))

    expect(openExternal).toHaveBeenCalledTimes(1)
    expect(fileURLToPath(new URL(openExternal.mock.calls[0]![0] as string))).toBe(file)
  })
})

describe('a generated picture shown without the desktop bridge', () => {
  it.each(FILES)('%s is the picture source', async file => {
    vi.stubGlobal('hermesDesktop', undefined)
    $connection.set({ mode: 'local' } as never)

    render(<GeneratedImage result={{ image: file, success: true }} />)
    const image = await screen.findByRole('img', { name: 'Generated image' })

    expect(fileURLToPath(new URL(image.getAttribute('src')!))).toBe(file)
  })
})
