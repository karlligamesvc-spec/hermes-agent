import { readDesktopFileDataUrl } from '@/lib/desktop-fs'
import { capitalize } from '@/lib/text'
import { $connection } from '@/store/session'

export type MediaKind = 'audio' | 'image' | 'video' | 'file'

interface MediaInfo {
  kind: MediaKind
  mime: string
}

const MEDIA_BY_EXT: Record<string, MediaInfo> = {
  avi: { kind: 'video', mime: 'video/x-msvideo' },
  bmp: { kind: 'image', mime: 'image/bmp' },
  flac: { kind: 'audio', mime: 'audio/flac' },
  gif: { kind: 'image', mime: 'image/gif' },
  jpeg: { kind: 'image', mime: 'image/jpeg' },
  jpg: { kind: 'image', mime: 'image/jpeg' },
  m4a: { kind: 'audio', mime: 'audio/mp4' },
  mkv: { kind: 'video', mime: 'video/x-matroska' },
  mov: { kind: 'video', mime: 'video/quicktime' },
  mp3: { kind: 'audio', mime: 'audio/mpeg' },
  mp4: { kind: 'video', mime: 'video/mp4' },
  ogg: { kind: 'audio', mime: 'audio/ogg' },
  opus: { kind: 'audio', mime: 'audio/ogg; codecs=opus' },
  png: { kind: 'image', mime: 'image/png' },
  svg: { kind: 'image', mime: 'image/svg+xml' },
  wav: { kind: 'audio', mime: 'audio/wav' },
  webm: { kind: 'video', mime: 'video/webm' },
  webp: { kind: 'image', mime: 'image/webp' }
}

// ApexNodes hc-1325: upstream 5691c9fa47 (v0.23.6), which the Desktop baseline had kept out.
// Exported so `local-preview.ts` reads a path's extension by the same rule.
// A native path may contain a literal `#` or `?` (`C:\Music\track #07.mp3`).
// Cutting the path there drops the extension, so a playable file is typed as
// a plain file. A real URL still loses its query and fragment first.
export function pathExtension(path: string, known: (ext: string) => boolean): string | undefined {
  const extOf = (value: string): string | undefined => {
    const base = value.split(/[\\/]/).pop() ?? ''
    const dot = base.lastIndexOf('.')

    if (dot <= 0 || dot === base.length - 1) {
      return undefined
    }

    return base.slice(dot + 1).toLowerCase()
  }

  const isUrl = /^[a-z][a-z0-9+.-]*:/i.test(path) && !/^[a-z]:[\\/]/i.test(path)

  if (isUrl) {
    return extOf(path.split(/[?#]/, 1)[0] ?? '')
  }

  const literal = extOf(path)

  if (literal && known(literal)) {
    return literal
  }

  return extOf(path.split(/[?#]/, 1)[0] ?? '')
}

function mediaInfo(path: string): MediaInfo | undefined {
  const ext = pathExtension(path, value => Object.prototype.hasOwnProperty.call(MEDIA_BY_EXT, value))

  return ext ? MEDIA_BY_EXT[ext] : undefined
}

export function mediaKind(path: string): MediaKind {
  return mediaInfo(path)?.kind ?? 'file'
}

// Markdown is renderable content, not an opaque download: the preview rail
// already knows how to render a `.md` file (rendered/source toggle), so the
// MEDIA delivery path routes these to a preview instead of a download link.
const MARKDOWN_EXTENSIONS = new Set(['md', 'markdown', 'mdown', 'mkd'])

export function isMarkdownDocumentPath(path: string): boolean {
  const ext = pathExtension(path, value => MARKDOWN_EXTENSIONS.has(value))

  return ext ? MARKDOWN_EXTENSIONS.has(ext) : false
}

export function mediaMime(path: string): string {
  return mediaInfo(path)?.mime ?? 'application/octet-stream'
}

// ApexNodes hc-1325: upstream 6fac69ced3. As a URL, `C:\Users\me\封面 #2.png` also lost
// everything from its `#` or `?` on, extension included.
export function mediaName(path: string): string {
  // `C:\Users\…` parses as a URL with scheme `c:`; a drive letter is a path, not a scheme.
  if (!/^[A-Za-z]:[\\/]/.test(path)) {
    try {
      return new URL(path).pathname.split('/').filter(Boolean).pop() || path
    } catch {
      // not a URL — fall through to the path split
    }
  }

  return path.split(/[\\/]/).filter(Boolean).pop() || path
}

function decodedMediaName(path: string): string {
  // Before hc-1325 `mediaName` read `C:\\Users\\a.mp4` as a URL and kept its folders; the
  // split stays as a guard.
  const name = mediaName(path).split('\\').pop() || path

  return name.replace(/(?:%[0-9a-f]{2})+/gi, encoded => {
    try {
      return decodeURIComponent(encoded)
    } catch {
      return encoded
    }
  })
}

// hc-1130: what a result is called to the person who asked for it. Generated
// files are named after the prompt plus a unique tail (「一条_15_秒的竖屏短视频_分三
// 个镜头_…_4a2ea035.mp4」), so a title keeps the opening words that fit and drops
// the tail. Names no person chose (`media_4a2ea035`) come back empty: the caller
// says what kind of file it is instead.
const MEDIA_TITLE_MAX = 24
const FILE_EXTENSION_RE = /\.[^.\s]{1,8}$/
const UNIQUE_TAIL_RE = /[_-][0-9a-f]{8}$/i
// hc-1244: a voiceover nobody named is named by the clock: text_to_speech's
// `tts_<date>_<time>_<µs>` (tools/tts_tool.py), voice mode's `tts_<date>_<time>`, a voice
// reply's `tts_reply_<hex>` (gateway/platforms/base.py), `.partNN` when a long text is
// delivered in parts. Its card read 「tts 20261114 223344」.
const CLOCK_VOICEOVER_RE = /^tts_(?:\d{8}_\d{6}(?:_\d+)?|reply_[0-9a-f]+)(?:\.part\d+)?$/i
const UNSAFE_NAME_RE = /[<>:"/\\|?*]+/g
const NAMELESS_TITLES = new Set(['audio', 'download', 'file', 'generated video', 'image', 'media', 'output', 'video'])
// A generic stem keeps the index the image generator gives it (`image_1_…`).
const NAMELESS_INDEX_RE = / \d+$/

// hc-1243: names engines before it took from a prompt's own layout (MiniMax H3's section
// labels and first-frame line, 「图片1 和图片2 是同一只猫」). Files in earlier conversations
// keep them; plugins/apexnodes_media_names.py no longer makes them.
const PROMPT_LAYOUT_TITLE_RE =
  /^(?:subject definitions|integrated multimoda|for the target video)|^图片\d+(?: ?[和与跟及、]? ?图片\d+)* ?(?:是|为|都是|均为|就是)/i

export function mediaShortTitle(path: string): string {
  const stem = decodedMediaName(path).replace(FILE_EXTENSION_RE, '').replace(UNIQUE_TAIL_RE, '')

  if (CLOCK_VOICEOVER_RE.test(stem)) {
    return ''
  }

  let title = ''

  for (const word of stem.split(/[_\s]+/).filter(Boolean)) {
    const next = title ? `${title} ${word}` : word

    if ([...next].length > MEDIA_TITLE_MAX) {
      break
    }

    title = next
  }

  const short = (title || [...stem].slice(0, MEDIA_TITLE_MAX).join('')).replace(UNSAFE_NAME_RE, ' ').trim()

  const nameless = NAMELESS_TITLES.has(short.toLowerCase().replace(NAMELESS_INDEX_RE, ''))

  return nameless || PROMPT_LAYOUT_TITLE_RE.test(short) ? '' : short
}

/** The name a save dialog starts from: the short title, keeping the extension. */
export function mediaSaveName(path: string, fallbackTitle: string): string {
  const extension = FILE_EXTENSION_RE.exec(decodedMediaName(path))?.[0] ?? ''

  return `${mediaShortTitle(path) || fallbackTitle}${extension}`
}

// hc-1189: a Markdown link destination ends at an unbalanced `(` or `)`, and
// encodeURIComponent leaves both as they are. A file named after a title cut in
// the middle of a parenthesis (「实测三款咖啡机(上_逐字稿_….docx」) rendered as plain
// text with no card. Hash hrefs carry the parentheses percent-encoded instead.
export function markdownHrefComponent(value: string): string {
  return encodeURIComponent(value).replace(/[()]/g, char => (char === '(' ? '%28' : '%29'))
}

export function mediaMarkdownHref(path: string): string {
  return `#media:${markdownHrefComponent(path)}`
}

/**
 * ApexNodes hc-1320: upstream's helper (#84361), which ends `mediaExternalUrl` as it does
 * upstream. Escape only the URL-structural characters in a filesystem path so the WHATWG
 * parser (and Node's `fileURLToPath` in the main process) keeps the whole path: a raw
 * `#`/`?` is parsed as fragment/query and truncates the path, and a raw `%` that isn't a
 * valid hex escape makes decoding throw. Spaces, unicode and Windows drive letters stay
 * literal.
 */
export function pathToLocalFileUrl(path: string): string {
  if (/^file:/i.test(path)) {
    return path
  }

  const escaped = path.replace(/%/g, '%25').replace(/#/g, '%23').replace(/\?/g, '%3F')

  return `file://${escaped}`
}

export function isInlineMediaSrc(path: string): boolean {
  return /^(?:https?|data):/i.test(path)
}

/** File-like artifact paths on either the gateway or local OS. Relative and
 * tilde paths remain owned by the producing session; the renderer must not
 * expand them against its own cwd/home. */
export function isArtifactFilePath(path: string): boolean {
  return /^(?:file:|\/|[~.][\\/]|\.\.[\\/]|[a-z]:[\\/]|\\\\)/i.test(path)
}

export function isFileMediaPath(path: string): boolean {
  return /^(?:file:|\/|~\/|[a-z]:[\\/]|\\\\)/i.test(path)
}

export async function resolveMediaDisplaySrc(path: string): Promise<string> {
  if (isInlineMediaSrc(path) || !isFileMediaPath(path)) {
    return path
  }

  if (window.hermesDesktop && isRemoteGateway()) {
    return gatewayMediaDataUrl(path)
  }

  if (!window.hermesDesktop?.readFileDataUrl) {
    return mediaExternalUrl(path)
  }

  return window.hermesDesktop.readFileDataUrl(filePathFromMediaPath(path))
}

// Audio/video need a seekable source instead of a whole-file data URL. Keep
// remote URLs untouched and route filesystem paths through the Electron media
// protocol. Its main-process handler reads local files directly or proxies a
// remote gateway with the connection's bearer/cookie/token authentication.
export async function resolveMediaPlaybackSrc(path: string): Promise<string> {
  if (isInlineMediaSrc(path)) {
    return path
  }

  if (window.hermesDesktop && ['audio', 'video'].includes(mediaKind(path))) {
    return isRemoteGateway() ? mediaGatewayStreamUrl(path) : mediaStreamUrl(path)
  }

  return resolveMediaDisplaySrc(path)
}

// Resolve a media path to a URL the shell can open. Remote mode rewrites
// gateway-local paths to an authenticated /api/files/download URL (the file
// lives on the gateway, not this disk); local mode keeps the file:// form.
export function mediaExternalUrl(path: string): string {
  if (/^https?:/i.test(path)) {
    return path
  }

  if (isRemoteGateway()) {
    const conn = $connection.get()

    if (conn?.baseUrl && conn.token) {
      const file = encodeURIComponent(filePathFromMediaPath(path))

      return `${conn.baseUrl}/api/files/download?path=${file}&token=${encodeURIComponent(conn.token)}`
    }
  }

  // ApexNodes hc-1320: upstream #84361's last line. A file on this computer is named whole
  // (`#`, `?` and `%` escaped) for every caller: 产物, the chat's open link, a picture the
  // chat cannot show.
  return /^file:/i.test(path) ? path : pathToLocalFileUrl(path)
}

// Remote gateway audio/video is proxied by the Electron main process. OAuth
// connections intentionally expose no static token to the renderer, so a bare
// HTTPS source cannot authenticate reliably. The custom protocol keeps secrets
// out of renderer URLs while forwarding Range requests to /api/files/stream.
export function mediaGatewayStreamUrl(path: string): string {
  const conn = $connection.get()

  if (isRemoteGateway()) {
    const file = encodeURIComponent(filePathFromMediaPath(path))

    const scope = [
      conn?.connectionId ? `connectionId=${encodeURIComponent(conn.connectionId)}` : '',
      conn?.profile ? `profile=${encodeURIComponent(conn.profile)}` : ''
    ]
      .filter(Boolean)
      .join('&')

    return `hermes-media://remote/${file}${scope ? `?${scope}` : ''}`
  }

  return mediaExternalUrl(path)
}

// Custom Electron scheme (registered in electron/main.ts) that streams a local
// file with Range support. Used for audio/video so playback bypasses the data
// URL size cap and supports seeking. `path` may be a plain path or `file://…`.
export function mediaStreamUrl(path: string): string {
  return `hermes-media://stream/${encodeURIComponent(filePathFromMediaPath(path))}`
}

export function mediaPathFromMarkdownHref(href?: string): string | null {
  if (!href?.startsWith('#media:')) {
    return null
  }

  try {
    return decodeURIComponent(href.slice('#media:'.length))
  } catch {
    return null
  }
}

export function filePathFromMediaPath(path: string): string {
  if (!path.startsWith('file:')) {
    return path
  }

  try {
    return decodeURIComponent(new URL(path).pathname)
  } catch {
    return path.replace(/^file:\/\//, '')
  }
}

// True when this desktop shell is wired to a remote gateway. Local media paths
// then live on the gateway machine, not this disk, so we fetch them over the API.
export function isRemoteGateway(): boolean {
  return $connection.get()?.mode === 'remote'
}

// Fetch gateway-local media as a data URL via the authenticated desktop FS
// bridge. Remote Desktop artifacts can live anywhere the gateway can read
// (workspace, skills, ~/.hermes/cache, etc.); /api/media is intentionally
// narrower and rejects non-images plus images outside its media roots.
export async function gatewayMediaDataUrl(path: string): Promise<string> {
  return readDesktopFileDataUrl(filePathFromMediaPath(path))
}

// Remote-mode replacement for opening gateway-local file paths with file://.
// The file lives on the gateway, so ask the Electron main process to fetch the
// bytes through the authenticated backend connection and save them locally. This
// avoids browser/OS downloads losing OAuth cookies and avoids the data-URL cap
// used by preview endpoints.
export async function downloadGatewayMediaFile(
  path: string,
  origin?: { sessionId: string; profile?: string },
  suggestedName?: string
): Promise<{ canceled?: boolean; path?: string; saved: boolean }> {
  // URI conversion belongs to the gateway OS, not the renderer's URL parser.
  const file = path
  const conn = $connection.get()

  if (!window.hermesDesktop?.saveGatewayFile) {
    throw new Error('Desktop file download bridge is unavailable')
  }

  return window.hermesDesktop.saveGatewayFile({
    connectionId: conn?.connectionId,
    path: file,
    profile: origin?.profile ?? conn?.profile,
    ...(origin ? { sessionId: origin.sessionId } : {}),
    suggestedName: suggestedName ?? decodedMediaName(file)
  })
}

export function mediaDisplayLabel(path: string): string {
  const escaped = mediaName(path).replace(/[[\]\\]/g, '\\$&')
  const kind = mediaKind(path)

  return `${capitalize(kind)}: ${escaped}`
}
