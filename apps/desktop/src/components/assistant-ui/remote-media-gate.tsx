'use client'

import type { ReactNode } from 'react'

import { useRemoteMediaCopy } from '@/i18n/remote-media'
import { ShieldLock } from '@/lib/icons'
import type { MediaKind } from '@/lib/media'
import { allowRemoteMedia, remoteMediaHost, useRemoteMediaAllowed } from '@/lib/remote-media'

interface RemoteContentPlaceholderProps {
  action: string
  detail?: string
  onAllow: () => void
  title: string
  /** The full address, for the tooltip. Nothing on the placeholder loads it. */
  url?: string
}

/** ApexNodes hc-1358: what stands in for remote content until the user clicks. Phrasing
 *  content only (spans and a button), because a markdown image can sit inside a <p>. */
export function RemoteContentPlaceholder({ action, detail, onAllow, title, url }: RemoteContentPlaceholderProps) {
  return (
    <span
      className="my-2 flex w-fit max-w-full items-center gap-3 rounded-lg border border-dashed border-(--ui-stroke-tertiary) bg-muted/35 px-3 py-2 text-sm text-muted-foreground"
      data-slot="remote-content-placeholder"
      title={url}
    >
      <ShieldLock aria-hidden className="size-4 shrink-0" />
      <span className="min-w-0">
        <span className="block text-foreground">{title}</span>
        {detail && <span className="block truncate text-xs">{detail}</span>}
      </span>
      <button className="ref shrink-0 text-xs font-medium text-foreground" onClick={onAllow} type="button">
        {action}
      </button>
    </span>
  )
}

interface RemoteMediaGateProps {
  children: ReactNode
  kind: MediaKind
  /** One address, or a set that loads together on one click (a gallery). */
  src: readonly string[] | string
}

/** ApexNodes hc-1358: renders `children` only once `src` may load (see lib/remote-media.ts).
 *  Until then the children are never mounted, so none of their effects or elements run. */
export function RemoteMediaGate({ children, kind, src }: RemoteMediaGateProps) {
  const allowed = useRemoteMediaAllowed(src)
  const copy = useRemoteMediaCopy()

  if (allowed) {
    return children
  }

  const urls = typeof src === 'string' ? [src] : src
  const hosts = [...new Set(urls.map(remoteMediaHost))].join(', ')

  return (
    <RemoteContentPlaceholder
      action={copy.load[kind]}
      detail={copy.from(hosts)}
      onAllow={() => allowRemoteMedia(src)}
      title={copy.notLoaded[kind]}
      url={urls.join('\n')}
    />
  )
}
