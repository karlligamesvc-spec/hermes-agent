import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { renderMediaTags } from '@/lib/chat-messages'
import { $connection } from '@/store/session'
import { setSingleThreadFlagForTest } from '@/store/single-thread'
import { setToolViewMode } from '@/store/tool-view'

import { MarkdownTextContent } from './markdown-text'

/**
 * hc-1325: a picture or video the reply delivers from this computer shows as the picture or a
 * player, also when its name holds `#` or `?`. Pictures are named after the prompt (hc-1243),
 * so a hashtag reaches the name. Before, those names lost their extension and the chat showed
 * a file card (download / open preview) in product mode, in developer mode and with the switch
 * off alike.
 */

const IMAGES = '/Users/xiaoman/.apexnodes/cache/images'
const VIDEOS = '/Users/xiaoman/.apexnodes/cache/videos'
const PICTURE_DATA = 'data:image/png;base64,AAAA'

const PICTURES = [
  `${IMAGES}/一只橘猫 #萌宠_1a2b3c4d.png`,
  `${IMAGES}/为什么要做?_1a2b3c4d.png`,
  'C:\\Users\\xiaoman\\Pictures\\封面 #2.png'
]

const CLIPS = [`${VIDEOS}/成片 #3 终版_1a2b3c4d.mp4`, `${VIDEOS}/为什么要做?_1a2b3c4d.mov`, 'D:\\素材\\镜头 #1.mp4']

/** How main reads a `hermes-media://stream/…` address (`parseMediaProtocolTarget`). */
function streamedPath(url: null | string): string {
  const parsed = new URL(url ?? '')

  expect(`${parsed.protocol}//${parsed.hostname}`).toBe('hermes-media://stream')

  return decodeURIComponent(parsed.pathname.replace(/^\/+/, ''))
}

describe.each([
  ['product mode', true, 'product'],
  ['developer mode', true, 'technical'],
  ['the switch off', false, 'product']
] as const)('in %s', (_name, singleThread, toolView) => {
  const readFileDataUrl = vi.fn()

  beforeEach(() => {
    readFileDataUrl.mockReset().mockResolvedValue(PICTURE_DATA)
    setToolViewMode(toolView)
    setSingleThreadFlagForTest(singleThread)
    $connection.set({ mode: 'local' } as never)
    vi.stubGlobal('hermesDesktop', { readFileDataUrl })
  })

  afterEach(() => {
    cleanup()
    $connection.set(null)
    setSingleThreadFlagForTest(false)
    setToolViewMode('product')
    vi.unstubAllGlobals()
  })

  function renderReply(text: string) {
    return render(<MarkdownTextContent isRunning={false} text={renderMediaTags(text)} />)
  }

  it.each(PICTURES)('MEDIA:%s shows the picture', async file => {
    const { container } = renderReply(`做好了：\nMEDIA:${file}`)

    await waitFor(() => expect(container.querySelector(`img[src="${PICTURE_DATA}"]`)).not.toBeNull())
    expect(readFileDataUrl).toHaveBeenCalledWith(file)
    expect(screen.queryByRole('button', { name: 'Open preview' })).toBeNull()
  })

  it.each(CLIPS)('MEDIA:%s shows a player for the whole name', async file => {
    const { container } = renderReply(`做好了：\nMEDIA:${file}`)

    await waitFor(() => expect(container.querySelector('video')).not.toBeNull())
    expect(streamedPath(container.querySelector('video')!.getAttribute('src'))).toBe(file)
    expect(screen.queryByRole('button', { name: 'Open preview' })).toBeNull()
  })

  it('a link to a local video with # in its name shows a player', async () => {
    const file = '/Users/xiaoman/Movies/成片#3.mp4'
    const { container } = renderReply(`看这条：[成片](${file})`)

    await waitFor(() => expect(container.querySelector('video')).not.toBeNull())
    expect(streamedPath(container.querySelector('video')!.getAttribute('src'))).toBe(file)
    expect(screen.queryByRole('button', { name: 'Open preview' })).toBeNull()
  })

  it('a document stays a file card', async () => {
    renderReply(`做好了：\nMEDIA:/Users/xiaoman/Documents/家常菜做法 #家常菜_逐字稿_1a2b3c4d.docx`)

    expect(await screen.findByRole('button', { name: 'Open preview' })).toBeTruthy()
  })
})
