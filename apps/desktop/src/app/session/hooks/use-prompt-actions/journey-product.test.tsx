/**
 * hc-1324: `/journey` (and `/learning`, `/memory-graph`) in single-thread product mode.
 *
 * It opens the memory graph, a developer page product mode does not have. There
 * it opens nothing and answers with where what is remembered lives (Settings ›
 * 记忆), without a word to the backend. Developer mode and the switch off open
 * the graph as ever.
 */

import { act, cleanup, render } from '@testing-library/react'
import { useEffect, useRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { setRuntimeI18nLocale } from '@/i18n'
import { $connection } from '@/store/session'
import { setSingleThreadFlagForTest } from '@/store/single-thread'
import { setToolViewMode } from '@/store/tool-view'

import { clearSingleFlightSessionResumeState } from './single-flight-resume'

import { usePromptActions } from '.'

vi.mock('@/hermes', () => ({
  getProfiles: vi.fn(async () => ({ profiles: [] })),
  getSession: vi.fn(),
  PROMPT_SUBMIT_REQUEST_TIMEOUT_MS: 1_800_000,
  setApiRequestProfile: vi.fn(),
  transcribeAudio: vi.fn()
}))

vi.mock('@/store/gateway', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  requestGatewayForAgent: vi.fn()
}))

const SESSION = 'rt-journey'

type Mode = 'developer' | 'product' | 'switch-off'

function setMode(mode: Mode): void {
  // Tool view first: switch-on-then-developer would pass through product mode on the way.
  setToolViewMode(mode === 'developer' ? 'technical' : 'product')
  setSingleThreadFlagForTest(mode !== 'switch-off')
}

interface Typed {
  /** The text of every system line the session shows. */
  systemLines: () => string[]
  type: (text: string) => Promise<boolean>
}

function Harness({
  onReady,
  openMemoryGraph,
  requestGateway
}: {
  onReady: (typed: Typed) => void
  openMemoryGraph: () => void
  requestGateway: (method: string, params?: Record<string, unknown>) => Promise<never>
}) {
  const activeSessionIdRef = useRef<null | string>(SESSION)

  const state = useRef({
    awaitingResponse: false,
    busy: false,
    messages: [],
    streamId: null,
    turnStartedAt: null
  } as never)

  const { submitText } = usePromptActions({
    activeSessionId: SESSION,
    activeSessionIdRef,
    branchCurrentSession: async () => true,
    busyRef: { current: false },
    createBackendSessionForSend: async () => SESSION,
    getRoutedStoredSessionId: () => null,
    getRuntimeIdForStoredSession: () => null,
    getRouteToken: () => 'token',
    handleSkinCommand: () => '',
    openMemoryGraph,
    refreshSessions: async () => undefined,
    requestGateway: requestGateway as never,
    resumeStoredSession: () => undefined,
    runtimeIdByStoredSessionIdRef: { current: new Map([[SESSION, SESSION]]) },
    selectedStoredSessionIdRef: { current: SESSION },
    startFreshSessionDraft: () => undefined,
    sttEnabled: false,
    updateSessionState: (_sessionId, updater) => {
      state.current = updater(state.current) as never

      return state.current
    }
  })

  useEffect(() => {
    onReady({
      systemLines: () =>
        (state.current as unknown as { messages: Array<{ parts?: Array<{ text?: string }>; role?: string }> }).messages
          .filter(message => message.role === 'system')
          .flatMap(message => (message.parts ?? []).map(part => part.text ?? '')),
      type: text => act(async () => submitText(text)) as Promise<boolean>
    })
  }, [onReady, submitText])

  return null
}

async function harness() {
  const openMemoryGraph = vi.fn()
  const requestGateway = vi.fn(async () => ({}) as never)
  let typed: null | Typed = null

  await act(async () => {
    render(
      <Harness onReady={ready => (typed = ready)} openMemoryGraph={openMemoryGraph} requestGateway={requestGateway} />
    )
  })

  return { openMemoryGraph, requestGateway, typed: typed! }
}

beforeEach(() => {
  clearSingleFlightSessionResumeState()
  $connection.set({ mode: 'local' } as never)
  setRuntimeI18nLocale('zh')
})

afterEach(() => {
  cleanup()
  setMode('switch-off')
  $connection.set(null)
  setRuntimeI18nLocale('en')
  vi.restoreAllMocks()
})

describe('/journey in single-thread product mode', () => {
  it.each(['/journey', '/memory-graph', '/learning'])(
    '%s opens nothing, asks the backend nothing, and says where memory lives',
    async command => {
      setMode('product')
      const { openMemoryGraph, requestGateway, typed } = await harness()

      await typed.type(command)

      expect(openMemoryGraph).not.toHaveBeenCalled()
      expect(requestGateway).not.toHaveBeenCalledWith('slash.exec', expect.anything())
      expect(requestGateway).not.toHaveBeenCalledWith('command.dispatch', expect.anything())
      // Written out here rather than read from the copy module: the check must not reuse what it checks.
      expect(typed.systemLines().join('\n')).toContain('记住的内容在「设置 › 记忆」里看。')
    }
  )

  it.each(['developer', 'switch-off'] as const)('%s: it opens the memory graph, as ever', async mode => {
    setMode(mode)
    const { openMemoryGraph, requestGateway, typed } = await harness()

    await typed.type('/journey')

    expect(openMemoryGraph).toHaveBeenCalledTimes(1)
    expect(typed.systemLines().join('\n')).not.toContain('记忆')
    expect(requestGateway).not.toHaveBeenCalledWith('slash.exec', expect.anything())
  })
})
