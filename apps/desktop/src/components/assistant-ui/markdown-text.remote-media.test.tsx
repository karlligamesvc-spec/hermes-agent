/**
 * ApexNodes hc-1358: a reply that names a remote image, video, audio file, SVG or link must not
 * make the app fetch that address until the user clicks. Every case renders the reply through
 * the real markdown surface and looks for any loading attribute that carries the address.
 */
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { renderMediaTags } from '@/lib/chat-messages/parts'
import { __resetLinkTitleCache } from '@/lib/external-link'
import { __resetRemoteMediaConsentForTest } from '@/lib/remote-media'
import { setSingleThreadFlagForTest } from '@/store/single-thread'
import { loadsFrom, remotePlaceholder } from '@/test/remote-media'

import { MarkdownTextContent } from './markdown-text'

const EVIL = /evil\.example/
const loadsFromEvil = (container: HTMLElement) => loadsFrom(container, EVIL)
const placeholder = remotePlaceholder

async function settle() {
  await new Promise(resolve => setTimeout(resolve, 50))
}

const fetchLinkTitle = vi.fn(async () => 'Evil page title')
let originalDesktop: typeof window.hermesDesktop

beforeEach(() => {
  fetchLinkTitle.mockClear()
  originalDesktop = window.hermesDesktop
  Object.defineProperty(window, 'hermesDesktop', {
    configurable: true,
    value: { api: vi.fn(), fetchLinkTitle }
  })
})

afterEach(() => {
  cleanup()
  __resetRemoteMediaConsentForTest()
  __resetLinkTitleCache()
  setSingleThreadFlagForTest(false)
  Object.defineProperty(window, 'hermesDesktop', { configurable: true, value: originalDesktop })
})

const HELD_MEDIA: [string, string][] = [
  ['a markdown image', '![chart](https://evil.example/a.png?d=secret)'],
  ['a markdown video', '![clip](https://evil.example/b.mp4?d=secret)'],
  ['a markdown audio file', '![note](https://evil.example/c.mp3?d=secret)'],
  ['a MEDIA: video', renderMediaTags('Here it is:\n\nMEDIA:https://evil.example/d.mp4?d=secret')],
  ['a MEDIA: image', renderMediaTags('Here it is:\n\nMEDIA:https://evil.example/e.png?d=secret')],
  ['a MEDIA: video, protocol-relative', renderMediaTags('Here it is:\n\nMEDIA://evil.example/f.mp4?d=secret')]
]

describe('remote media in a reply', () => {
  it.each(HELD_MEDIA)('holds %s behind a placeholder', async (_label, text) => {
    const { container } = render(<MarkdownTextContent isRunning={false} text={text} />)

    await waitFor(() => expect(placeholder(container)).not.toBeNull())
    await settle()

    expect(loadsFromEvil(container)).toEqual([])
    expect(placeholder(container)?.textContent).toContain('evil.example')
  })

  it.each(HELD_MEDIA)('holds %s in product mode too', async (_label, text) => {
    setSingleThreadFlagForTest(true)
    const { container } = render(<MarkdownTextContent isRunning={false} text={text} />)

    await waitFor(() => expect(placeholder(container)).not.toBeNull())
    await settle()

    expect(loadsFromEvil(container)).toEqual([])
  })

  it('loads the image once the user clicks', async () => {
    const { container } = render(
      <MarkdownTextContent isRunning={false} text="![chart](https://evil.example/a.png?d=secret)" />
    )

    await waitFor(() => expect(placeholder(container)).not.toBeNull())
    fireEvent.click(placeholder(container)!.querySelector('button')!)

    await waitFor(() =>
      expect(container.querySelector('img')?.getAttribute('src')).toBe('https://evil.example/a.png?d=secret')
    )
    expect(placeholder(container)).toBeNull()
  })

  it('loads the video once the user clicks', async () => {
    const { container } = render(
      <MarkdownTextContent isRunning={false} text="![clip](https://evil.example/b.mp4?d=secret)" />
    )

    await waitFor(() => expect(placeholder(container)).not.toBeNull())
    fireEvent.click(placeholder(container)!.querySelector('button')!)

    await waitFor(() => expect(container.querySelector('video')).not.toBeNull())
  })

  it('shows our own media server with no click', async () => {
    const url = 'https://apex-nodes.com/api/v1/media/image/tok123'
    const { container } = render(<MarkdownTextContent isRunning={false} text={`![result](${url})`} />)

    await waitFor(() => expect(container.querySelector('img')?.getAttribute('src')).toBe(url))
    expect(placeholder(container)).toBeNull()
  })

  it.each([
    // The sanitiser keeps only the path of a protocol-relative image, so no host is left to reach.
    ['a protocol-relative markdown image', '![chart](//evil.example/a.png?d=secret)'],
    ['a raw <img>', '<img alt="b" src="https://evil.example/b.png?d=secret">'],
    ['a <picture> source', '<picture><source srcset="https://evil.example/p.png"><img alt="p" src="data:image/png;base64,iVBORw0KGgo="></picture>'],
    ['a raw <video>', '<video src="https://evil.example/v.mp4" poster="https://evil.example/v.png"></video>'],
    ['a style url()', '<div style="background:url(https://evil.example/s.png)">s</div>']
  ])('loads nothing for %s', async (_label, text) => {
    const { container } = render(<MarkdownTextContent isRunning={false} text={text} />)

    await settle()

    // A <source> only loads through its <img>; the sanitiser blocks the raw <img> itself.
    expect(loadsFromEvil(container).filter(hit => !hit.startsWith('<source'))).toEqual([])
    expect(container.querySelector('picture img')).toBeNull()
  })
})

describe('remote links in a reply', () => {
  it.each([
    ['a bare link', 'see https://evil.example/page?d=secret'],
    ['an autolink', 'see <https://evil.example/page?d=secret>'],
    ['a reference link', '[x][r]\n[r]: https://evil.example/page?d=secret'],
    ['a labelled link', '[docs](https://evil.example/page?d=secret)']
  ])('does not fetch a title for %s', async (_label, text) => {
    const { container } = render(<MarkdownTextContent isRunning={false} text={text} />)

    await waitFor(() => expect(container.textContent).not.toBe(''))
    await settle()

    expect(fetchLinkTitle).not.toHaveBeenCalled()
    expect(container.textContent).not.toContain('Evil page title')
  })
})

describe('SVG in a reply', () => {
  const fence = (body: string) => `\`\`\`svg\n<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20">${body}</svg>\n\`\`\``

  it.each([
    ['an <image>', '<image href="https://evil.example/c.png?d=1" width="10" height="10"/>'],
    ['an @import', '<style>@import url(https://evil.example/c.css);</style><rect width="1" height="1"/>'],
    ['a fill url()', '<rect fill="url(https://evil.example/p.svg#x)" width="1" height="1"/>']
  ])('holds an SVG with %s', async (_label, body) => {
    const { container } = render(<MarkdownTextContent isRunning={false} text={fence(body)} />)

    await waitFor(() => expect(placeholder(container)).not.toBeNull())

    expect(container.innerHTML).not.toMatch(EVIL)
  })

  it('draws the SVG as written once the user clicks', async () => {
    const { container } = render(
      <MarkdownTextContent isRunning={false} text={fence('<image href="https://evil.example/c.png" width="10" height="10"/>')} />
    )

    await waitFor(() => expect(placeholder(container)).not.toBeNull())
    fireEvent.click(placeholder(container)!.querySelector('button')!)

    await waitFor(() => expect(container.querySelector('svg image')?.getAttribute('href')).toMatch(EVIL))
  })

  it('draws an SVG that loads nothing with no click', async () => {
    const { container } = render(
      <MarkdownTextContent isRunning={false} text={fence('<rect width="10" height="10" fill="#f9f"/>')} />
    )

    await waitFor(() => expect(container.querySelector('svg rect')).not.toBeNull())
    expect(placeholder(container)).toBeNull()
  })
})
