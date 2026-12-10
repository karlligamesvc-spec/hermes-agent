import createDOMPurify, { type Config } from 'dompurify'

/**
 * ApexNodes hc-1358: SVG drawn inline in the page can fetch outside addresses by itself: an
 * `<image href>`, an `<feImage>`, a CSS `url()` or `@import` in a `<style>` or `style=`. A
 * reply that carries such an SVG (a ```svg fence, or a mermaid diagram whose source names an
 * image) would send that request with no click, and the address can carry data out (see
 * `lib/remote-media.ts`). This module finds and removes those references.
 *
 * DOMPurify alone keeps them: its svg profile only stops script. The hooks below run on a
 * private DOMPurify instance, so they never touch the shared one mermaid and the previews use.
 */

const purifier = createDOMPurify(typeof window === 'undefined' ? undefined : window)

// Attributes whose value the browser fetches (or follows on click, for `<a href>`).
const URL_ATTRIBUTES = new Set(['action', 'background', 'data', 'formaction', 'href', 'poster', 'src', 'srcset', 'xlink:href'])

// CSS that can load something: an escape (it can spell any of the rest), an import, a
// url() that is not a `#fragment`, and the functions that take a bare string as an address.
const CSS_ESCAPE_RE = /\\/
const CSS_IMPORT_RE = /@import\b[^;]*;?/gi
const CSS_REMOTE_URL_RE = /url\(\s*(?!['"]?\s*#)[^)]*\)/gi
const CSS_STRING_IMAGE_RE = /(?:-webkit-)?image-set\([^)]*\)|\bimage\(\s*['"][^)]*\)|\bsrc\([^)]*\)/gi

function isLocalReference(value: string): boolean {
  const trimmed = value.trim()

  return trimmed === '' || trimmed.startsWith('#') || /^data:/i.test(trimmed)
}

function cssLoadsRemote(value: string): boolean {
  return (
    CSS_ESCAPE_RE.test(value) ||
    new RegExp(CSS_IMPORT_RE.source, 'i').test(value) ||
    new RegExp(CSS_REMOTE_URL_RE.source, 'i').test(value) ||
    new RegExp(CSS_STRING_IMAGE_RE.source, 'i').test(value)
  )
}

/** A stylesheet with every network reference taken out (an escape drops the whole sheet). */
function withoutRemoteCss(sheet: string): string {
  if (CSS_ESCAPE_RE.test(sheet)) {
    return ''
  }

  return sheet.replace(CSS_IMPORT_RE, '').replace(CSS_REMOTE_URL_RE, 'none').replace(CSS_STRING_IMAGE_RE, 'none')
}

let removed = 0

purifier.addHook('uponSanitizeElement', node => {
  if (node.nodeName.toLowerCase() !== 'style') {
    return
  }

  const sheet = node.textContent ?? ''
  const clean = withoutRemoteCss(sheet)

  if (clean !== sheet) {
    node.textContent = clean
    removed += 1
  }
})

purifier.addHook('uponSanitizeAttribute', (node, data) => {
  const name = data.attrName.toLowerCase()
  const tag = node.nodeName.toLowerCase()
  const value = data.attrValue ?? ''

  // A link only goes anywhere when clicked. (DOMPurify itself drops an animation that would
  // swap an address in, `<set attributeName="href" to="https://…">`; a test pins that.)
  const remoteUrl = URL_ATTRIBUTES.has(name) && !(tag === 'a' && name.endsWith('href')) && !isLocalReference(value)

  if (remoteUrl || cssLoadsRemote(value)) {
    data.keepAttr = false
    removed += 1
  }
})

export interface SvgRemoteRefsResult {
  /** How many references were taken out; 0 means the markup loads nothing from outside. */
  removed: number
  svg: string
}

/** Sanitises `markup` (DOMPurify `config`) and takes out every reference that would load
 *  something from outside the page. */
export function stripSvgRemoteRefs(markup: string, config: Config): SvgRemoteRefsResult {
  removed = 0
  const svg = String(purifier.sanitize(markup, { ...config, RETURN_DOM: false, RETURN_DOM_FRAGMENT: false }))

  return { removed, svg }
}

// Mermaid writes HTML entities as `#name;` / `#123;`, and a label's HTML is parsed, so
// `https#58;#47;#47;` draws as `https://`. These are the names that spell the characters an
// address needs; numbers are decoded whatever they are.
const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  bsol: '\\',
  colon: ':',
  commat: '@',
  lpar: '(',
  period: '.',
  sol: '/'
}

function decodeEntitiesForCheck(source: string): string {
  return (
    source
      // Mermaid's own rule: a colour at the end of a style line is not an entity.
      .replace(/(?:style|classDef).*:\S*#.*;/g, line => line.slice(0, -1))
      .replace(/(?:&#|#)(x[0-9a-f]+|\d+);?/gi, (match, body: string) => {
        const code = body[0]?.toLowerCase() === 'x' ? Number.parseInt(body.slice(1), 16) : Number(body)

        return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match
      })
      .replace(/[&#]([a-z]+);/gi, (match, name: string) => NAMED_ENTITIES[name.toLowerCase()] ?? match)
  )
}

const REMOTE_HINT_RE = /https?:|[/\\]{2}|\\|@import|url\s*\(|image-set|\bimage\s*\(|\bsrc\s*\(/i

/** True when a mermaid source might make the diagram fetch something while it is drawn.
 *  Mermaid lays a diagram out in the live page, so this has to be decided before drawing. */
export function mermaidMayLoadRemote(source: string): boolean {
  return REMOTE_HINT_RE.test(source) || REMOTE_HINT_RE.test(decodeEntitiesForCheck(source))
}

/** Mermaid config keys a diagram's own `%%{init}%%` or front matter may not set: they reach the
 *  diagram's `<style>` (themeCSS can `@import`) or its sanitiser. Mermaid's defaults come first. */
export const MERMAID_SECURE_KEYS = [
  'secure',
  'securityLevel',
  'startOnLoad',
  'maxTextSize',
  'suppressErrorRendering',
  'maxEdges',
  'altFontFamily',
  'dompurifyConfig',
  'fontFamily',
  'themeCSS',
  'themeVariables'
]
