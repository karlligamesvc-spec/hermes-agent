import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { $connection } from '@/store/session'

import {
  isMarkdownDocumentPath,
  mediaDisplayLabel,
  mediaKind,
  mediaMime,
  mediaName,
  mediaSaveName,
  resolveMediaPlaybackSrc
} from './media'

/**
 * hc-1325: a file on this computer whose name holds `#` or `?` is still a picture, a video or a
 * sound. Pictures are named after the prompt (hc-1243), so a hashtag reaches the name
 * (「一只橘猫 #萌宠_1a2b3c4d.png」). Before, the name was cut at the first `#` or `?` as if it
 * were a web address, the extension was lost, and the chat showed the picture as a file card.
 * A web address still loses its query and fragment first (upstream 5691c9fa47).
 */

const HOME = '/Users/xiaoman'
const IMAGES = `${HOME}/.apexnodes/cache/images`
const VIDEOS = `${HOME}/.apexnodes/cache/videos`

describe('mediaKind and mediaMime read a file name whole', () => {
  it.each([
    // A file on this computer: `#`, `?`, `%`, spaces and Chinese stay part of the name.
    [`${IMAGES}/一只橘猫 #萌宠_1a2b3c4d.png`, 'image', 'image/png'],
    [`${IMAGES}/为什么要做?_1a2b3c4d.png`, 'image', 'image/png'],
    [`${VIDEOS}/成片 #3 终版_1a2b3c4d.mp4`, 'video', 'video/mp4'],
    [`${HOME}/Music/配音?第2版.m4a`, 'audio', 'audio/mp4'],
    [`${HOME}/Music/折扣%25 #1.wav`, 'audio', 'audio/wav'],
    [`${HOME}/Music/音频 #1.MP3`, 'audio', 'audio/mpeg'],
    ['~/Pictures/#封面.webp', 'image', 'image/webp'],
    ['./out/take #2.MOV', 'video', 'video/quicktime'],
    ['C:\\Users\\xiaoman\\Videos\\成片 #3.mp4', 'video', 'video/mp4'],
    ['D:/素材/镜头 #1 (终版).MOV', 'video', 'video/quicktime'],
    ['\\\\NAS\\素材\\封面 #2.jpg', 'image', 'image/jpeg'],
    // What always worked stays the same.
    [`${HOME}/Music/完成度 100%.mp3`, 'audio', 'audio/mpeg'],
    ['/tmp/clip.mp4?v=2', 'video', 'video/mp4'],
    [`${HOME}/v1.2/README`, 'file', 'application/octet-stream'],
    [`${HOME}/notes.constructor`, 'file', 'application/octet-stream'],
    // A file: address is a URL. The app writes its own `#` as `%23` (`pathToLocalFileUrl`);
    // a raw `#` starts the fragment, which is also where main's `fileURLToPath` ends the path.
    [`file://${HOME}/%E5%B0%81%E9%9D%A2%20%232.png`, 'image', 'image/png'],
    [`file://${HOME}/clip.mp4#t=10`, 'video', 'video/mp4'],
    [`file://${HOME}/封面 #2.png`, 'file', 'application/octet-stream'],
    // A web address loses its query and fragment first.
    ['https://cdn.example.com/a.mp4?sig=1#t=10', 'video', 'video/mp4'],
    ['http://127.0.0.1:8642/api/files/cover.png?token=abc', 'image', 'image/png'],
    ['https://cdn.example.com/view?file=song.mp3', 'file', 'application/octet-stream'],
    ['https://example.com/report#cover.png', 'file', 'application/octet-stream']
  ])('%s is %s (%s)', (path, kind, mime) => {
    expect(mediaKind(path)).toBe(kind)
    expect(mediaMime(path)).toBe(mime)
  })
})

describe('isMarkdownDocumentPath reads a file name whole', () => {
  it.each([
    [`${HOME}/笔记 #1.md`, true],
    ['C:\\notes\\#ideas.md', true],
    [`${HOME}/为什么?.markdown`, true],
    ['/tmp/report.md?x=1', true],
    ['https://example.com/a.md?x=1#top', true],
    ['https://example.com/view?file=a.md', false],
    [`${IMAGES}/一只橘猫 #萌宠_1a2b3c4d.png`, false]
  ])('%s → %s', (path, markdown) => {
    expect(isMarkdownDocumentPath(path)).toBe(markdown)
  })
})

describe('the name, label and save name keep the whole name, on Windows too', () => {
  it.each([
    ['C:\\Users\\xiaoman\\Pictures\\封面 #2.png', '封面 #2.png', 'Image: 封面 #2.png', '封面 #2.png'],
    ['D:\\素材\\为什么?.mp4', '为什么?.mp4', 'Video: 为什么?.mp4', '为什么.mp4'],
    ['C:/Users/xiaoman/Music/配音 #1.m4a', '配音 #1.m4a', 'Audio: 配音 #1.m4a', '配音 #1.m4a'],
    ['C:\\Users\\xiaoman\\Pictures\\cover.png', 'cover.png', 'Image: cover.png', 'cover.png'],
    [
      `${IMAGES}/一只橘猫 #萌宠_1a2b3c4d.png`,
      '一只橘猫 #萌宠_1a2b3c4d.png',
      'Image: 一只橘猫 #萌宠_1a2b3c4d.png',
      '一只橘猫 #萌宠.png'
    ]
  ])('%s', (path, name, label, saveName) => {
    expect(mediaName(path)).toBe(name)
    expect(mediaDisplayLabel(path)).toBe(label)
    expect(mediaSaveName(path, 'Image')).toBe(saveName)
  })
})

describe('where a local picture, video or sound is read from', () => {
  const readFileDataUrl = vi.fn()

  beforeEach(() => {
    readFileDataUrl.mockReset().mockResolvedValue('data:image/png;base64,AAAA')
    $connection.set({ mode: 'local' } as never)
    vi.stubGlobal('hermesDesktop', { readFileDataUrl })
  })

  afterEach(() => {
    $connection.set(null)
    vi.unstubAllGlobals()
  })

  /** How main reads a `hermes-media://stream/…` address (`parseMediaProtocolTarget`). */
  function streamedPath(url: string): string {
    const parsed = new URL(url)

    expect(`${parsed.protocol}//${parsed.hostname}`).toBe('hermes-media://stream')

    return decodeURIComponent(parsed.pathname.replace(/^\/+/, ''))
  }

  it.each([
    `${VIDEOS}/成片 #3 终版_1a2b3c4d.mp4`,
    `${VIDEOS}/为什么要做?_1a2b3c4d.mov`,
    `${HOME}/Music/折扣%25 #1.wav`,
    'C:\\Users\\xiaoman\\Videos\\成片 #3.mp4'
  ])('%s streams the whole name', async path => {
    expect(streamedPath(await resolveMediaPlaybackSrc(path))).toBe(path)
    expect(readFileDataUrl).not.toHaveBeenCalled()
  })

  it.each([`${IMAGES}/一只橘猫 #萌宠_1a2b3c4d.png`, `${IMAGES}/为什么要做?_1a2b3c4d.png`, 'D:\\素材\\封面 #2.jpg'])(
    '%s is read whole',
    async path => {
      await expect(resolveMediaPlaybackSrc(path)).resolves.toBe('data:image/png;base64,AAAA')
      expect(readFileDataUrl).toHaveBeenCalledTimes(1)
      expect(readFileDataUrl).toHaveBeenCalledWith(path)
    }
  )
})
