'use client'

import type { Config } from 'dompurify'

import { useRemoteMediaCopy } from '@/i18n/remote-media'

import { RemoteContentPlaceholder } from '../remote-media-gate'

import type { RichFenceProps } from './types'
import { useHeldSvg } from './use-held-svg'

const SVG_PROFILE: Config = { USE_PROFILES: { svg: true, svgFilters: true } }

// Lazy chunk (pulls in DOMPurify). Renders a ```svg fence as an image after
// hard-sanitising it: the svg profile strips scripts, event handlers, and
// foreignObject, so untrusted model output can't execute.
export default function SvgRenderer({ code }: RichFenceProps) {
  const copy = useRemoteMediaCopy()
  // ApexNodes hc-1358: an SVG that would fetch something from outside (an <image>, a CSS
  // url()) is held until the user asks for it (lib/svg-remote-refs.ts).
  const { drawAsWritten, held, svg: clean } = useHeldSvg(code, SVG_PROFILE)

  if (held) {
    return <RemoteContentPlaceholder action={copy.drawDiagram} onAllow={drawAsWritten} title={copy.diagramHeld} />
  }

  if (!clean.trim()) {
    return null
  }

  // Left-aligned, capped on both axes so a large intrinsic SVG scales down
  // (preserving ratio) instead of filling the column or centering.
  return (
    <div
      className="my-2 [&_svg]:block [&_svg]:h-auto [&_svg]:w-auto [&_svg]:max-h-[33dvh] [&_svg]:max-w-full"
      dangerouslySetInnerHTML={{ __html: clean }}
    />
  )
}
