import { describe, expect, it, vi } from 'vitest'

const { refreshSupportedSessionControlAfterTurn } = vi.hoisted(() => ({
  refreshSupportedSessionControlAfterTurn: vi.fn(async () => undefined)
}))

vi.mock('@/store/session-control', () => ({ refreshSupportedSessionControlAfterTurn }))

import type { GatewayEventName } from '@hermes/shared'

import { handleMessageStreamEvent } from './message-stream'
import type { GatewayEventContext } from './types'

function context(type: GatewayEventName): GatewayEventContext {
  return {
    deps: {
      activeGatewayProfile: 'default',
      activeSessionIdRef: { current: 's1' },
      appendAssistantDelta: vi.fn(),
      appendReasoningDelta: vi.fn(),
      compactedTurnRef: { current: new Set() },
      completeAssistantMessage: vi.fn(),
      failAssistantMessage: vi.fn(),
      finalizeInterimAssistantMessage: vi.fn(),
      flushQueuedDeltas: vi.fn(),
      hydrateFromStoredSession: vi.fn(async () => undefined),
      lastCwdInfoSessionRef: { current: null },
      nativeSubagentSessionsRef: { current: new Set() },
      queryClient: {} as GatewayEventContext['deps']['queryClient'],
      refreshHermesConfig: vi.fn(async () => undefined),
      scheduleSessionsRefresh: vi.fn(),
      sessionInterrupted: vi.fn(() => false),
      sessionStateByRuntimeIdRef: { current: new Map() },
      updateSessionState: vi.fn(),
      upsertToolCall: vi.fn()
    },
    event: { type },
    explicitSid: 's1',
    fromActiveSource: () => true,
    isActiveEvent: false,
    occurredAt: 1_700_000_100,
    payload: { text: 'completed' },
    scheduleConfigRefresh: vi.fn(),
    sessionId: 's1'
  }
}

describe('handleMessageStreamEvent session-control integration', () => {
  it('refreshes only after message.complete, through the store seam', () => {
    expect(handleMessageStreamEvent(context('message.delta'))).toBe(true)
    expect(refreshSupportedSessionControlAfterTurn).not.toHaveBeenCalled()

    expect(handleMessageStreamEvent(context('message.complete'))).toBe(true)
    expect(refreshSupportedSessionControlAfterTurn).toHaveBeenCalledTimes(1)
    expect(refreshSupportedSessionControlAfterTurn).toHaveBeenCalledWith('s1')
  })
})

describe('hc-1309: a billing wall in single-thread product mode', () => {
  // What the gateway forwards for the relay's weekly-credit 402 (agent/billing_links.py, provider `custom`).
  const block = {
    billing_url: null,
    is_nous: false,
    message: 'Custom reported that billing or credits are exhausted. Switch with /model <model> --provider <provider>.',
    model: 'apex-flash',
    provider: 'custom',
    provider_label: 'Custom'
  }

  async function complete(mode: 'developer' | 'product' | 'switch-off') {
    const { setSingleThreadFlagForTest } = await import('@/store/single-thread')
    const { setToolViewMode } = await import('@/store/tool-view')
    const { $billingBlock } = await import('@/store/billing-block')
    const { $notifications } = await import('@/store/notifications')

    $billingBlock.set(null)
    $notifications.set([])
    setToolViewMode(mode === 'developer' ? 'technical' : 'product')
    setSingleThreadFlagForTest(mode !== 'switch-off')

    const ctx = context('message.complete')
    ctx.payload = { billing: block, error: 'HTTP 402: 本周 ¥100 的额度已经用完', text: '' }
    handleMessageStreamEvent(ctx)

    const result = { banner: $billingBlock.get(), toasts: $notifications.get().map(notice => notice.id) }
    setSingleThreadFlagForTest(false)
    setToolViewMode('product')

    return result
  }

  it('raises neither the English toast nor the banner: the error card says it and offers 「用我自己的 Key」', async () => {
    expect(await complete('product')).toEqual({ banner: null, toasts: [] })
  })

  it.each(['developer', 'switch-off'] as const)('%s keeps both, as before', async mode => {
    const { banner, toasts } = await complete(mode)

    expect(banner?.block).toEqual(block)
    expect(toasts).toEqual(['billing-block:custom'])
  })
})
