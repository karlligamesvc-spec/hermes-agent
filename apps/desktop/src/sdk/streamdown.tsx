import type { ComponentProps } from 'react'
import { Streamdown as BaseStreamdown, type Components, type StreamdownProps } from 'streamdown'

import { RemoteMediaGate } from '@/components/assistant-ui/remote-media-gate'

// ApexNodes hc-1358: plugins render other assistants' replies with this (the bots' group chat), so an
// image that names a web address waits for a click, as in the main transcript (lib/remote-media.ts).
// A plugin that passes its own `img` component decides for itself.
function GatedImage({ alt, src, ...rest }: ComponentProps<'img'>) {
  return (
    <RemoteMediaGate kind="image" src={typeof src === 'string' ? src : ''}>
      <img alt={alt ?? ''} src={src} {...rest} />
    </RemoteMediaGate>
  )
}

export function Streamdown(props: StreamdownProps) {
  const components: Components = Object.assign({ img: GatedImage }, props.components)

  return <BaseStreamdown {...props} components={components} />
}
