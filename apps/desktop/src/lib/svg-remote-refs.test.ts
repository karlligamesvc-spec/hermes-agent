/**
 * ApexNodes hc-1358: an SVG or mermaid diagram in a reply must not fetch anything from outside
 * while it is drawn (lib/svg-remote-refs.ts).
 */
import mermaid from 'mermaid'
import { describe, expect, it } from 'vitest'

import { MERMAID_SECURE_KEYS, mermaidMayLoadRemote, stripSvgRemoteRefs } from './svg-remote-refs'

const SVG_PROFILE = { USE_PROFILES: { svg: true, svgFilters: true } }
const svg = (body: string) => `<svg xmlns="http://www.w3.org/2000/svg">${body}</svg>`

describe('stripSvgRemoteRefs', () => {
  it.each([
    ['an <image href>', '<image href="https://evil.example/a.png?d=1" width="1" height="1"/>'],
    ['an <image xlink:href>', '<image xlink:href="https://evil.example/a.png"/>'],
    ['an <feImage>', '<filter id="f"><feImage href="https://evil.example/a.png"/></filter>'],
    ['a protocol-relative <image>', '<image href="//evil.example/a.png"/>'],
    ['an @import', '<style>@import url(https://evil.example/a.css);</style><rect width="1" height="1"/>'],
    ['an @import of a bare string', '<style>@import "https://evil.example/a.css";</style>'],
    ['a url() in a <style>', '<style>rect{fill:url(https://evil.example/p.svg#x)}</style>'],
    ['an escaped url() in a <style>', '<style>rect{fill:u\\72l(https://evil.example/p.svg#x)}</style>'],
    ['an image-set() in a <style>', '<style>rect{mask-image:image-set("https://evil.example/m.png" 1x)}</style>'],
    ['a url() in style=', '<rect style="fill:url(https://evil.example/p.svg#x)" width="1" height="1"/>'],
    ['a url() in a presentation attribute', '<rect fill="url(https://evil.example/p.svg#x)" width="1" height="1"/>']
  ])('takes out %s', (_label, body) => {
    const result = stripSvgRemoteRefs(svg(body), SVG_PROFILE)

    expect(result.removed).toBeGreaterThan(0)
    expect(result.svg).not.toMatch(/evil\.example/)
  })

  it.each([
    ['a plain shape', '<rect width="10" height="10" fill="#f9f"/>'],
    ['a local gradient', '<defs><linearGradient id="g"/></defs><rect fill="url(#g)" style="stroke:url(\'#g\')"/>'],
    ['a style sheet with no addresses', '<style>rect{fill:#333;stroke-width:2}</style><rect/>'],
    ['an inline data image', '<image href="data:image/png;base64,iVBORw0KGgo=" width="1" height="1"/>'],
    // A link only goes anywhere when it is clicked.
    ['a link', '<a href="https://example.com/doc"><text>doc</text></a>']
  ])('keeps %s', (_label, body) => {
    const result = stripSvgRemoteRefs(svg(body), SVG_PROFILE)

    expect(result.removed).toBe(0)
  })

  it.each([
    ['<set>', '<image href="#a"><set attributeName="href" to="https://evil.example/a.png"/></image>'],
    ['<animate>', '<a href="#x"><animate attributeName="href" values="https://evil.example/a.png"/></a>']
  ])('relies on DOMPurify to drop an %s that swaps an address in', (_label, body) => {
    expect(stripSvgRemoteRefs(svg(body), SVG_PROFILE).svg).not.toMatch(/evil\.example|<set|<animate/)
  })

  it('leaves the shared DOMPurify instance alone', async () => {
    const DOMPurify = (await import('dompurify')).default
    const markup = svg('<image href="https://example.com/a.png"/>')

    stripSvgRemoteRefs(markup, SVG_PROFILE)

    expect(String(DOMPurify.sanitize(markup, SVG_PROFILE))).toContain('https://example.com/a.png')
  })
})

describe('mermaidMayLoadRemote', () => {
  it.each([
    ['an image shape', 'flowchart LR\n  A@{ img: "https://evil.example/x.png?d=1", label: "x" }'],
    ['an image shape, protocol-relative', 'flowchart LR\n  A@{ img: "//evil.example/x.png" }'],
    ['an image shape, YAML-escaped', 'flowchart LR\n  A@{ img: "\\x68ttps://evil.example/x.png" }'],
    ['an HTML label image', 'flowchart LR\n  A["<img src=\'https://evil.example/x.png\'>"]'],
    ['a mermaid-entity address', 'flowchart LR\n  A["<img src=\'https#58;#47;#47;evil.example/x.png\'>"]'],
    ['a named-entity address', 'flowchart LR\n  A["<img src=\'https#colon;#sol;#sol;evil.example/x.png\'>"]'],
    ['an HTML-entity address', 'flowchart LR\n  A["<img src=\'https&#x3a;&#x2f;&#x2f;evil.example/x.png\'>"]'],
    ['a themeCSS import', '%%{init: {"themeCSS": "@import url(evil.css);"}}%%\nflowchart LR\n  A-->B'],
    ['a classDef url()', 'flowchart LR\n  A-->B\n  classDef x background:url(evil.png)\n  class A x'],
    ['a C4 sprite', 'C4Context\n  Person(a, "A", $sprite="https://evil.example/p.png")']
  ])('holds %s', (_label, source) => {
    expect(mermaidMayLoadRemote(source)).toBe(true)
  })

  it.each([
    ['a plain flowchart', 'flowchart TD\n  A[Start] --> B{OK?}\n  B -->|yes| C[Done]'],
    ['colour styles', 'flowchart LR\n  A-->B\n  style A fill:#f9f,stroke:#333;\n  classDef warm fill:#f96;'],
    ['an ampersand in a label', 'flowchart LR\n  A[R&D] --> B[Q&A]'],
    ['a sequence diagram', 'sequenceDiagram\n  Alice->>Bob: Hi #9829;'],
    ['a pie chart', 'pie title Pets\n  "Dogs" : 386\n  "Cats" : 85']
  ])('draws %s', (_label, source) => {
    expect(mermaidMayLoadRemote(source)).toBe(false)
  })
})

describe('MERMAID_SECURE_KEYS', () => {
  it("keeps every key mermaid itself protects", () => {
    const defaults = mermaid.mermaidAPI.defaultConfig.secure ?? []

    expect(defaults.length).toBeGreaterThan(0)
    expect(MERMAID_SECURE_KEYS).toEqual(expect.arrayContaining(defaults))
  })

  it("stops a diagram's init block from setting themeCSS", async () => {
    mermaid.initialize({ secure: MERMAID_SECURE_KEYS, securityLevel: 'strict', startOnLoad: false })

    await mermaid.parse('%%{init: {"themeCSS": "@import url(https://evil.example/a.css);"}}%%\nflowchart LR\n  A-->B')

    expect(mermaid.mermaidAPI.getConfig().themeCSS ?? '').not.toContain('evil.example')
  })
})
