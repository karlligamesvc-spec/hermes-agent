'use client'

import mermaid from 'mermaid'
import { useEffect, useState } from 'react'

import { Zoomable } from '@/components/ui/zoomable'
import { useRemoteMediaCopy } from '@/i18n/remote-media'
import { copySvgAsPng, normalizeSvgSize } from '@/lib/svg-image'
import { MERMAID_SECURE_KEYS, mermaidMayLoadRemote, stripSvgRemoteRefs } from '@/lib/svg-remote-refs'
import { cn } from '@/lib/utils'

import { RemoteContentPlaceholder } from '../remote-media-gate'

import type { RichFenceProps } from './types'
import { useIsDark } from './use-is-dark'

// What mermaid's own last pass keeps (its HTML labels live in a foreignObject).
const MERMAID_OUTPUT_PROFILE = {
  ADD_ATTR: ['dominant-baseline'],
  ADD_TAGS: ['foreignobject'],
  HTML_INTEGRATION_POINTS: { foreignobject: true }
}

let lastTheme: 'dark' | 'default' | null = null

// Re-initialise only on first use / theme flip. `securityLevel: 'strict'` makes
// mermaid sanitise label HTML and drop click handlers, so the rendered SVG is
// safe to inject.
function ensureInit(dark: boolean) {
  const theme = dark ? 'dark' : 'default'

  if (theme === lastTheme) {
    return
  }

  // ApexNodes hc-1358: `secure` keeps a diagram's own init/front matter away from themeCSS and
  // the other keys that reach its <style>, where an @import would load from outside.
  mermaid.initialize({
    fontFamily: 'inherit',
    secure: MERMAID_SECURE_KEYS,
    securityLevel: 'strict',
    startOnLoad: false,
    theme
  })
  lastTheme = theme
}

function SourcePreview({ code, muted }: { code: string; muted?: boolean }) {
  return (
    <pre
      className={cn(
        'overflow-auto p-3 font-mono text-[0.7rem] leading-relaxed whitespace-pre-wrap wrap-anywhere',
        muted ? 'text-muted-foreground/70' : 'text-foreground/90'
      )}
    >
      {code}
    </pre>
  )
}

// Lazy chunk (pulls in mermaid). Renders ```mermaid fences as diagrams; shows
// the source while the message streams (partial syntax throws) and falls back
// to source on parse failure.
export default function MermaidRenderer({ code, streaming }: RichFenceProps) {
  const isDark = useIsDark()
  const copy = useRemoteMediaCopy()
  const [svg, setSvg] = useState('')
  const [failed, setFailed] = useState(false)
  // ApexNodes hc-1358: mermaid lays a diagram out in the live page, so one whose source names an
  // outside address (an image shape, a CSS url()) is held until the user asks for it.
  const [drawAnyway, setDrawAnyway] = useState(false)
  const held = !drawAnyway && mermaidMayLoadRemote(code)

  useEffect(() => {
    if (streaming || held) {
      return
    }

    let cancelled = false

    setFailed(false)

    void (async () => {
      try {
        ensureInit(isDark)
        const id = `mmd-${Math.random().toString(36).slice(2)}`
        const result = await mermaid.render(id, code)
        const output = drawAnyway ? result.svg : stripSvgRemoteRefs(result.svg, MERMAID_OUTPUT_PROFILE).svg

        if (!cancelled) {
          setSvg(normalizeSvgSize(output))
        }
      } catch {
        if (!cancelled) {
          setFailed(true)
          setSvg('')
        }
      }
    })()

    return () => {
      cancelled = true
    }
  }, [code, drawAnyway, held, isDark, streaming])

  if (streaming) {
    return <SourcePreview code={code} muted />
  }

  if (held) {
    return (
      <div className="p-3">
        <RemoteContentPlaceholder
          action={copy.drawDiagram}
          onAllow={() => setDrawAnyway(true)}
          title={copy.diagramHeld}
        />
        <SourcePreview code={code} muted />
      </div>
    )
  }

  if (failed) {
    return <SourcePreview code={code} />
  }

  if (!svg) {
    return <SourcePreview code={code} muted />
  }

  // Click to open the diagram full-screen with pan/zoom + copy-as-PNG. The
  // overlay keeps the diagram's natural width (capped to the viewport) so it
  // renders before any zoom; the inline version stays capped at 33dvh.
  return (
    <Zoomable
      label="Open diagram"
      onCopy={() => copySvgAsPng(svg)}
      overlay={
        <div
          className="[&_svg]:mx-auto [&_svg]:h-auto [&_svg]:max-h-[80vh] [&_svg]:max-w-[85vw]"
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      }
    >
      <div
        className="overflow-hidden p-3 [&_svg]:mx-auto [&_svg]:h-auto [&_svg]:max-h-[33dvh] [&_svg]:max-w-full"
        dangerouslySetInnerHTML={{ __html: svg }}
      />
    </Zoomable>
  )
}
