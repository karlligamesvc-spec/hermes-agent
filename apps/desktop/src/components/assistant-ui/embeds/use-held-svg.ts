import DOMPurify, { type Config } from 'dompurify'
import { useMemo, useState } from 'react'

import { stripSvgRemoteRefs } from '@/lib/svg-remote-refs'

/**
 * ApexNodes hc-1358: `markup` sanitised with `config`, minus anything that would fetch from outside
 * (lib/svg-remote-refs.ts). `held` is true when something was taken out; `drawAsWritten` then draws
 * this exact markup with its outside references. A different markup (a new version) is held again.
 * `config` must be a stable module constant.
 */
export function useHeldSvg(markup: string, config: Config) {
  const [allowedMarkup, setAllowedMarkup] = useState<string | null>(null)

  const { held, svg } = useMemo(() => {
    if (allowedMarkup === markup) {
      return { held: false, svg: String(DOMPurify.sanitize(markup, config)) }
    }

    const result = stripSvgRemoteRefs(markup, config)

    return { held: result.removed > 0, svg: result.svg }
  }, [allowedMarkup, config, markup])

  return { drawAsWritten: () => setAllowedMarkup(markup), held, svg }
}
