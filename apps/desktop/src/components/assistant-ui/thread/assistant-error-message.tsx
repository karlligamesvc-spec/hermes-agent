import { ErrorPrimitive, useAuiState } from '@assistant-ui/react'
import type { FC } from 'react'

import { useI18n } from '@/i18n'
import { type OwnKeyCopy, useOwnKeyCopy } from '@/i18n/own-key'
import { type SingleThreadUpstreamCopy, useSingleThreadUpstreamCopy } from '@/i18n/single-thread-upstream-copy'
import { type ErrorSurface, httpErrorSentence, modelChoiceExit } from '@/lib/error-surface'
import { formatBusinessDayTime } from '@/lib/time'
import { useModelChoiceHidden } from '@/store/model-choice'
import { useSingleThreadMode } from '@/store/single-thread'

const BODY_CLASS = 'mt-0.5 block min-w-0 text-(--ui-text-secondary)'
const SERVICE_SAID_MAX = 200

/**
 * The service's own words in an engine failure text: the line after
 * "Provider said:" (agent/turn_failure_copy.py), first line only. The APEX
 * relay writes these in the user's language; nothing else in the text is kept.
 */
export function serviceSaid(errorText: string): null | string {
  const words = /(?:^|\n)Provider said:[ \t]*([^\n]+)/.exec(errorText)?.[1]?.trim()

  if (!words) {
    return null
  }

  return words.length > SERVICE_SAID_MAX ? `${words.slice(0, SERVICE_SAID_MAX - 1)}…` : words
}

/**
 * The product-mode card's words for one failure. hc-1309: when an APEX
 * account's turn on the relay hits the weekly-credit wall, the relay's own
 * sentence is the body (it says when the week resets and that the user's own
 * key goes on); when the user's own key fails on billing or auth, the card says
 * it was their key, and the vendor's words go under it.
 *
 * hc-1347: on that wall, `resetsAt` is when the week comes back (epoch
 * seconds, from the relay's 402 through the engine), while it is still ahead;
 * the relay's sentence says Monday 00:00 Beijing, this line says it in the
 * reader's own time. Display only: nothing is sent when it comes.
 */
export function productErrorBody(input: {
  apexAccount: boolean
  copy: SingleThreadUpstreamCopy
  errorText: string
  now?: number
  ownKey: OwnKeyCopy
  surface: ErrorSurface | undefined
}): { body: string; resetsAt: null | number; words: null | string } {
  const { copy, errorText, ownKey, surface } = input
  const exit = modelChoiceExit(surface, input.apexAccount)

  if (exit === 'use-own-key') {
    const resetsAt = surface?.resetsAt
    const ahead = resetsAt !== undefined && resetsAt * 1000 > (input.now ?? Date.now())

    return {
      body: httpErrorSentence(errorText) || copy.errorBody.billing,
      resetsAt: ahead ? resetsAt : null,
      words: null
    }
  }

  const said = serviceSaid(errorText)

  if (exit === 'model-settings') {
    return {
      body: surface?.layer === 'billing' ? ownKey.ownKeyBilling : ownKey.ownKeyAuth,
      resetsAt: null,
      words: said ?? httpErrorSentence(errorText)
    }
  }

  return { body: (surface && copy.errorBody[surface.layer]) || copy.errorBody.generic, resetsAt: null, words: said }
}

/**
 * hc-1116: the error card's body. In single-thread product mode it says what
 * happened in APEX's words, by the layer that failed, instead of the engine's
 * English (which names /model, /retry and `hermes` commands); the service's own
 * words stay under it, and the full text stays in 「复制错误详情」. Developer
 * mode and single-thread off render the engine's text exactly as before.
 */
export const AssistantErrorMessage: FC = () => {
  const singleThread = useSingleThreadMode()
  const copy = useSingleThreadUpstreamCopy()
  const ownKey = useOwnKeyCopy()
  const { locale } = useI18n()
  const apexAccount = useModelChoiceHidden()
  const surface = useAuiState(s => s.message.metadata?.custom?.errorSurface as ErrorSurface | undefined)

  const errorText = useAuiState(s => {
    const status = s.message.status as { error?: unknown; type?: string } | undefined

    return status?.type === 'incomplete' && typeof status.error === 'string' ? status.error : ''
  })

  if (!singleThread) {
    return <ErrorPrimitive.Message className={BODY_CLASS} />
  }

  const { body, resetsAt, words } = productErrorBody({ apexAccount, copy, errorText, ownKey, surface })

  return (
    <span className={BODY_CLASS} data-slot="aui_error-body">
      {body}
      {resetsAt !== null && (
        <span className="mt-1 block text-(--ui-text-tertiary)" data-slot="aui_error-resets-at">
          {ownKey.creditResets(formatBusinessDayTime(resetsAt * 1000, locale))}
        </span>
      )}
      {words && (
        <span className="mt-1 block text-(--ui-text-tertiary)" data-slot="aui_error-service-said">
          {copy.serviceSaid}
          {words}
        </span>
      )}
    </span>
  )
}
