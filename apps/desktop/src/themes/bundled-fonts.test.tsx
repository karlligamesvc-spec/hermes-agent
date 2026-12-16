/**
 * hc-1412: fonts ship inside the app. Built-in themes used to carry a Google
 * Fonts stylesheet URL (`typography.fontUrl`) that ThemeProvider put into
 * <head>, and every theme inherited the default one, so each launch fetched
 * fonts from fonts.googleapis.com: unreachable for users in mainland China, and
 * a request that hands the user's IP to the CDN.
 *
 * Pinned here from the source side:
 *   - no file the app is built from names a font CDN, a remote font file or a
 *     remote stylesheet;
 *   - every @font-face in styles.css points at a file in the repository;
 *   - every bundled family ships its license text in public/fonts, and
 *     src/fonts/README.md lists every font file there with its SHA-256;
 *   - every family a built-in font stack names is left to the OS or bundled
 *     with @font-face, so no face silently depends on the network;
 *   - every weight a built-in theme used to fetch from Google Fonts is bundled,
 *     so no theme falls back to a neighbouring weight;
 *   - ThemeProvider adds no stylesheet link, even for a stored theme that still
 *     carries a fontUrl.
 * The built renderer is checked after every build by scripts/assert-dist-built.mjs,
 * which reads the same CDN list (scripts/font-cdns.json).
 */
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, extname, join, relative, resolve } from 'node:path'

import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { __resetBackendSkinSync } from './backend-sync'
import { ThemeProvider, useTheme } from './context'
import { BUILTIN_THEME_LIST, DEFAULT_TYPOGRAPHY } from './presets'
import { $userThemes, installUserTheme } from './user-themes'
import { convertVscodeColorTheme } from './vscode'

const desktopRoot = resolve(__dirname, '../..')
const CDN_LIST = join(desktopRoot, 'scripts', 'font-cdns.json')
const FONT_CDN_ADDRESSES: string[] = JSON.parse(readFileSync(CDN_LIST, 'utf8')).addresses

// Top-level folders that are not app source: build output, installed packages,
// and tests and docs, which may name the addresses on purpose.
const SKIP_TOP_LEVEL = new Set(['build', 'coverage', 'dist', 'docs', 'e2e', 'node_modules', 'out', 'release'])

const TEXT_EXTENSIONS = new Set([
  '.cjs',
  '.css',
  '.cts',
  '.html',
  '.js',
  '.json',
  '.jsonl',
  '.mjs',
  '.mts',
  '.nsh',
  '.plist',
  '.svg',
  '.ts',
  '.tsx',
  '.txt',
  '.webmanifest',
  '.yaml',
  '.yml'
])

const TEST_FILE = /\.(?:test|spec|e2e)\./
const REMOTE_FONT_FILE = /https?:\/\/[^\s'"`()<>]+\.(?:woff2?|ttf|otf|eot)\b/i
const REMOTE_CSS = /@import\s+(?:url\(\s*)?['"]?(?:https?:)?\/\/|url\(\s*['"]?(?:https?:)?\/\//i
const REMOTE_STYLESHEET = /<link\b(?=[^>]*\brel=["']?stylesheet\b)(?=[^>]*\bhref=["']?(?:https?:)?\/\/)[^>]*>/i

function* sourceFiles(dir: string, topLevel = false): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)

    if (entry.isDirectory()) {
      const skipped =
        entry.name.startsWith('.') || entry.name === 'node_modules' || (topLevel && SKIP_TOP_LEVEL.has(entry.name))

      if (!skipped) {
        yield* sourceFiles(path)
      }

      continue
    }

    if (entry.isFile() && TEXT_EXTENSIONS.has(extname(entry.name)) && !TEST_FILE.test(entry.name)) {
      yield path
    }
  }
}

const stylesPath = join(desktopRoot, 'src', 'styles.css')
const styles = readFileSync(stylesPath, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

// The CSS weight a face declares ('normal' and a missing descriptor are 400). The
// font file's own weight class is not used: JetBrains Mono's Bold says 558, Medium 436.
const fontWeight = (value?: string) => (value?.trim() === 'bold' ? 700 : Number.parseInt(value ?? '', 10) || 400)

const fontFaces = [...styles.matchAll(/@font-face\s*\{([^}]*)\}/g)].map(([, body]) => ({
  family: /font-family:\s*['"]?([^'";]+?)['"]?\s*;/.exec(body!)?.[1] ?? '(no font-family)',
  style: /font-style:\s*([a-z]+)/.exec(body!)?.[1] ?? 'normal',
  weight: fontWeight(/font-weight:\s*([^;]+);/.exec(body!)?.[1]),
  sources: [...body!.matchAll(/url\(\s*['"]?([^'")]+?)['"]?\s*\)/g)].map(([, url]) => url!)
}))

// Families left to the operating system: the browser looks them up among the
// fonts already installed and never downloads them. Any other family a built-in
// stack names must ship with the app as an @font-face in styles.css.
const LOCAL_FAMILIES = new Set([
  // CSS generic families and system-font keywords
  '-apple-system',
  'BlinkMacSystemFont',
  'emoji',
  'monospace',
  'sans-serif',
  'serif',
  'system-ui',
  'ui-monospace',
  'ui-sans-serif',
  'ui-serif',
  // macOS
  'Apple Color Emoji',
  'Courier',
  'Courier New',
  'Hiragino Sans GB',
  'Menlo',
  'Monaco',
  'PingFang SC',
  'SF Mono',
  'SF Pro Display',
  'SF Pro Text',
  // Windows
  'Cascadia Code',
  'Consolas',
  'Microsoft YaHei',
  'Microsoft YaHei UI',
  'Segoe UI',
  'Segoe UI Emoji',
  'Segoe UI Symbol',
  // Linux
  'Noto Color Emoji'
])

// The weights the built-in themes fetched from Google Fonts before hc-1412: their
// fontUrl asked for Courier Prime 400/700, and for JetBrains Mono (midnight) and
// IBM Plex Mono (ember) 400/500/700.
const FETCHED_WEIGHTS: Record<string, number[]> = {
  'Courier Prime': [400, 700],
  'IBM Plex Mono': [400, 500, 700],
  'JetBrains Mono': [400, 500, 700]
}

const familiesOf = (stack: string) =>
  stack
    .split(',')
    .map(family => family.trim().replace(/^(['"])(.*)\1$/, '$2'))
    .filter(Boolean)

describe('fonts ship inside the app (hc-1412)', () => {
  it('no file the app is built from names a font CDN, a remote font file or a remote stylesheet', () => {
    expect(FONT_CDN_ADDRESSES).toEqual(expect.arrayContaining(['fonts.googleapis.com', 'fonts.gstatic.com']))

    const hits: string[] = []

    for (const file of sourceFiles(desktopRoot, true)) {
      if (file === CDN_LIST) {
        continue
      }

      const text = readFileSync(file, 'utf8')
      const where = relative(desktopRoot, file)

      for (const address of FONT_CDN_ADDRESSES) {
        if (text.includes(address)) {
          hits.push(`${where}: ${address}`)
        }
      }

      const fontFile = REMOTE_FONT_FILE.exec(text)

      if (fontFile) {
        hits.push(`${where}: remote font file ${fontFile[0]}`)
      }

      if (extname(file) === '.css' && REMOTE_CSS.test(text)) {
        hits.push(`${where}: remote @import or url() in a stylesheet`)
      }

      if (extname(file) === '.html' && REMOTE_STYLESHEET.test(text)) {
        hits.push(`${where}: remote <link rel="stylesheet">`)
      }
    }

    expect(hits).toEqual([])
  })

  it('declares every @font-face from a file in the repository', () => {
    expect(fontFaces.length).toBeGreaterThan(0)

    const problems = fontFaces.flatMap(({ family, sources }) => {
      if (sources.length === 0) {
        return [`${family}: no url() source`]
      }

      return sources.flatMap(source => {
        if (/^data:/i.test(source)) {
          return []
        }

        if (/^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(source)) {
          return [`${family}: ${source} is remote`]
        }

        const file = resolve(dirname(stylesPath), source.replace(/[?#].*$/, ''))

        return existsSync(file) ? [] : [`${family}: ${source} does not exist`]
      })
    })

    expect(problems).toEqual([])
  })

  it('ships the license text of every bundled family and lists every font file with its SHA-256', () => {
    const fontsDir = join(desktopRoot, 'src', 'fonts')
    const readme = readFileSync(join(fontsDir, 'README.md'), 'utf8').split('\n')
    const problems: string[] = []

    const bundledFamilies = new Set(
      fontFaces.filter(face => face.sources.some(source => source.startsWith('./fonts/'))).map(face => face.family)
    )

    for (const family of bundledFamilies) {
      const license = join(desktopRoot, 'public', 'fonts', `OFL-${family.replace(/\s+/g, '')}.txt`)

      if (!existsSync(license)) {
        problems.push(`${family}: no license text at ${relative(desktopRoot, license)}`)
      }
    }

    for (const file of readdirSync(fontsDir).filter(name => /\.(?:otf|ttf|woff2?)$/i.test(name))) {
      const sha256 = createHash('sha256')
        .update(readFileSync(join(fontsDir, file)))
        .digest('hex')

      if (!readme.some(line => line.includes(`\`${file}\``) && line.includes(sha256))) {
        problems.push(`${file}: no row with its SHA-256 ${sha256} in src/fonts/README.md`)
      }
    }

    expect(bundledFamilies.size).toBeGreaterThan(0)
    expect(problems).toEqual([])
  })

  it('bundles every family a built-in font stack names that the OS does not provide', () => {
    const bundled = new Set(fontFaces.map(face => face.family))

    const stacks: Array<[string, string | undefined]> = [
      ['DEFAULT_TYPOGRAPHY.fontSans', DEFAULT_TYPOGRAPHY.fontSans],
      ['DEFAULT_TYPOGRAPHY.fontMono', DEFAULT_TYPOGRAPHY.fontMono],
      ...BUILTIN_THEME_LIST.flatMap((theme): Array<[string, string | undefined]> => [
        [`${theme.name}.fontSans`, theme.typography?.fontSans],
        [`${theme.name}.fontMono`, theme.typography?.fontMono]
      ]),
      ...[...styles.matchAll(/(--dt-font-[a-z]+):([^;]+);/g)].map(([, name, value]): [string, string | undefined] => [
        `styles.css ${name}`,
        value
      ])
    ]

    const missing: Record<string, string[]> = {}

    for (const [label, stack] of stacks) {
      for (const family of familiesOf(stack ?? '')) {
        if (!LOCAL_FAMILIES.has(family) && !bundled.has(family)) {
          missing[family] = [...new Set([...(missing[family] ?? []), label])]
        }
      }
    }

    expect(missing).toEqual({})
  })

  it('bundles every weight the built-in themes used to fetch', () => {
    const missing = Object.entries(FETCHED_WEIGHTS).flatMap(([family, weights]) =>
      weights
        .filter(
          weight =>
            !fontFaces.some(
              face =>
                face.family === family &&
                face.style === 'normal' &&
                face.weight === weight &&
                face.sources.some(source => source.startsWith('./fonts/'))
            )
        )
        .map(weight => `${family} ${weight}`)
    )

    expect(missing).toEqual([])
  })

  it('no built-in theme names a font stylesheet', () => {
    const withStylesheet = BUILTIN_THEME_LIST.filter(theme => theme.typography && 'fontUrl' in theme.typography)

    expect(withStylesheet.map(theme => theme.name)).toEqual([])
  })
})

describe('ThemeProvider adds no font stylesheet (hc-1412)', () => {
  beforeEach(() => {
    window.localStorage.clear()
    $userThemes.set({})
    __resetBackendSkinSync()
  })

  afterEach(cleanup)

  let ctx: ReturnType<typeof useTheme>

  function Probe() {
    ctx = useTheme()

    return null
  }

  const stylesheetLinks = () =>
    [...window.document.head.querySelectorAll('link[rel~="stylesheet"]')].map(link => link.getAttribute('href'))

  it('ignores the fontUrl of a stored theme and still applies its families', () => {
    // A theme stored by an older build, or contributed by a plugin, can still
    // carry typography.fontUrl. The type no longer has the field; the provider
    // must not fetch it.
    const { theme } = convertVscodeColorTheme({
      name: 'Legacy Fonts',
      type: 'dark',
      colors: { 'editor.background': '#101014', 'editor.foreground': '#fafafa', focusBorder: '#7aa2f7' }
    })

    const stored = {
      ...theme,
      typography: {
        fontSans: 'system-ui, sans-serif',
        fontMono: '"Courier Prime", monospace',
        fontUrl: 'https://fonts.googleapis.com/css2?family=Courier+Prime:wght@400;700&display=swap'
      }
    }

    installUserTheme(stored)

    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>
    )

    act(() => ctx.setTheme(stored.name))

    expect(ctx.themeName).toBe(stored.name)
    expect(window.document.documentElement.style.getPropertyValue('--dt-font-mono')).toBe('"Courier Prime", monospace')
    expect(stylesheetLinks()).toEqual([])
  })
})
