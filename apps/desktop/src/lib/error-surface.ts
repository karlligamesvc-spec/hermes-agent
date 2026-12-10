// Structured turn-error descriptor forwarded by the gateway (see
// agent/error_surface.py). Names WHICH layer of the stack failed so the error
// card can say "Provider error" / "Gateway error" and offer layer-appropriate
// recovery actions, instead of toasting an opaque string.
//
// Advisory contract: older backends never send this — every consumer must
// keep working when it is absent (legacy string-sniffing stays as fallback).

import { MANAGED_PROVIDER_SLUG } from './provider-allowlist'

export const ERROR_SURFACE_LAYERS = [
  'provider',
  'endpoint',
  'streaming',
  'auth',
  'billing',
  'gateway',
  'runtime',
  'disk'
] as const

export type ErrorSurfaceLayer = (typeof ERROR_SURFACE_LAYERS)[number]

export interface ErrorSurface {
  layer: ErrorSurfaceLayer
  /** Specific failure code (a FailoverReason value or site-specific code). */
  code: string
  /** False when retrying unchanged reproduces the same failure. */
  retryable: boolean
  /** The failing session's provider/model, captured at classification time —
   *  preferred over the foreground composer's atoms, which can point at a
   *  different model by the time the user clicks an action. */
  provider?: string
  model?: string
  /** Auth layer only: how the failing provider is credentialed. `oauth` means
   *  the fix is signing in again (expired/revoked grant); `api_key` means a
   *  key needs replacing. Absent from older backends. */
  authKind?: 'api_key' | 'oauth'
  /** Auth layer only: display name of the failing provider ("Nous Portal"). */
  providerLabel?: string
  /** Epoch seconds when the limit lifts (the engine's `resets_at`; upstream's
   *  spelling). hc-1347: on the APEX relay's weekly-credit 402 it is the next
   *  Monday 00:00 Beijing, and product mode's card shows it in the reader's time. */
  resetsAt?: number
}

/** Validate a wire payload into an ErrorSurface, or null when absent/garbled. */
export function parseErrorSurface(value: unknown): ErrorSurface | null {
  if (!value || typeof value !== 'object') {
    return null
  }

  const raw = value as {
    auth_kind?: unknown
    code?: unknown
    layer?: unknown
    model?: unknown
    provider?: unknown
    provider_label?: unknown
    resets_at?: unknown
    retryable?: unknown
  }

  const layer = typeof raw.layer === 'string' ? (raw.layer as ErrorSurfaceLayer) : null

  if (!layer || !ERROR_SURFACE_LAYERS.includes(layer)) {
    return null
  }

  return {
    layer,
    code: typeof raw.code === 'string' && raw.code ? raw.code : 'unknown',
    retryable: raw.retryable !== false,
    ...(typeof raw.provider === 'string' && raw.provider ? { provider: raw.provider } : {}),
    ...(typeof raw.model === 'string' && raw.model ? { model: raw.model } : {}),
    ...(raw.auth_kind === 'oauth' || raw.auth_kind === 'api_key' ? { authKind: raw.auth_kind } : {}),
    ...(typeof raw.provider_label === 'string' && raw.provider_label ? { providerLabel: raw.provider_label } : {}),
    ...(typeof raw.resets_at === 'number' && Number.isFinite(raw.resets_at) && raw.resets_at > 0
      ? { resetsAt: raw.resets_at }
      : {})
  }
}

/** True when the failed turn's provider rejected an OAuth grant — the
 *  one-click recovery is re-running that provider's sign-in, not editing keys. */
export function isOAuthReauthSurface(surface: ErrorSurface | null | undefined): surface is ErrorSurface & {
  authKind: 'oauth'
  provider: string
} {
  return surface?.layer === 'auth' && surface.authKind === 'oauth' && Boolean(surface.provider)
}

/**
 * hc-1309: was this turn on the APEX relay? The engine names the relay's
 * runtime provider `custom` (the managed endpoint is a custom provider); the
 * user's own key is one of the presets' engine providers (lib/own-key.ts).
 */
function onApexRelay(surface: ErrorSurface): boolean {
  const provider = String(surface.provider || '')
    .trim()
    .toLowerCase()

  return !provider || provider === 'custom' || provider === MANAGED_PROVIDER_SLUG
}

/** Where an error card sends someone about the model: off the APEX relay, or to fix their own key. */
export type ModelChoiceExit = 'model-settings' | 'use-own-key'

/**
 * hc-1309, for product mode's error card:
 *  - `use-own-key`: an APEX account's turn on the relay hit a billing wall — the
 *    week's credit is used up (hc-1307's 402), and the user's own key is the way on;
 *  - `model-settings`: the user's own key failed on billing (the vendor's plan or
 *    balance ran out) or on auth (the vendor refused the key);
 *  - null: anything else, including the relay refusing the account's key, which
 *    the managed recovery owns (store/managed-recovery.ts).
 * Without an APEX account every turn is on the user's own key.
 */
export function modelChoiceExit(
  surface: ErrorSurface | null | undefined,
  apexAccount: boolean
): ModelChoiceExit | null {
  if (!surface || (surface.layer !== 'billing' && surface.layer !== 'auth')) {
    return null
  }

  if (apexAccount && onApexRelay(surface)) {
    return surface.layer === 'billing' ? 'use-own-key' : null
  }

  return 'model-settings'
}

const HTTP_SENTENCE_MAX = 300

/**
 * The service's own sentence in an engine failure summary: what follows
 * `HTTP <status>:` (agent/api_error_summary.py), first line only. For the APEX
 * relay's weekly-credit 402 this is the relay's whole sentence, in Chinese.
 */
export function httpErrorSentence(errorText: string): null | string {
  const words = /^HTTP \d{3}:[ \t]*([^\n]+)/.exec(errorText.trim())?.[1]?.trim()

  if (!words) {
    return null
  }

  return words.length > HTTP_SENTENCE_MAX ? `${words.slice(0, HTTP_SENTENCE_MAX - 1)}…` : words
}

/** Plain-text error-details blob for the error card's "Copy error details". */
export function formatErrorDiagnostics(input: {
  appVersion?: string
  errorText: string
  model?: string
  provider?: string
  surface?: ErrorSurface | null
}): string {
  // The descriptor's identity (captured when the turn failed) beats the
  // caller-supplied fallback (typically the foreground composer's atoms).
  const provider = input.surface?.provider || input.provider
  const model = input.surface?.model || input.model

  const lines = [
    '── Hermes error details ──',
    `time: ${new Date().toISOString()}`,
    input.surface ? `layer: ${input.surface.layer}` : null,
    input.surface ? `code: ${input.surface.code}` : null,
    input.surface ? `retryable: ${input.surface.retryable}` : null,
    input.surface?.resetsAt ? `resets_at: ${new Date(input.surface.resetsAt * 1000).toISOString()}` : null,
    provider ? `provider: ${provider}` : null,
    model ? `model: ${model}` : null,
    input.appVersion ? `app: ${input.appVersion}` : null,
    `error: ${input.errorText}`
  ]

  return lines.filter((line): line is string => Boolean(line)).join('\n')
}
