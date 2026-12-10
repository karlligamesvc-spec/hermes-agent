import { AssistantRuntimeProvider, type ThreadMessage, useExternalStoreRuntime } from '@assistant-ui/react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { stubThreadEnvironment, stubThreadViewportSize } from '@/components/assistant-ui/test-utils'
import { I18nProvider } from '@/i18n/context'
import { OWN_KEY_COPY } from '@/i18n/own-key'
import type { Locale } from '@/i18n/types'
import type { ErrorSurface } from '@/lib/error-surface'
import { $authState } from '@/store/auth'
import { setSingleThreadFlagForTest } from '@/store/single-thread'
import { setToolViewMode } from '@/store/tool-view'

import { Thread } from '.'

/**
 * hc-1309: the error card when chat cannot go on because of the model's money
 * or key, on the real Thread. For an APEX account on the relay, hc-1307's 402
 * (the week's credit is used up) shows the relay's own sentence and offers
 * 「用我自己的 Key」; a failure of the user's own key says so and offers 模型设置.
 * The engine's wire as it arrives: `error` is agent/api_error_summary.py's
 * `HTTP <status>: <the service's message>`, the surface names the runtime
 * provider (`custom` for the relay).
 */

stubThreadEnvironment()
stubThreadViewportSize()

/** api-relay's sentence for the weekly-credit wall (apexnodes_billing/weekly_credit.py exhausted_message). */
const WALL =
  '本周 ¥100 的额度已经用完，下周一 0 点（北京时间）自动恢复。也可以接入你自己的模型 Key 继续对话；生成视频、配音、查数据这些平台能力仍要用到额度。'

const RELAY_WALL: ErrorSurface = {
  code: 'billing',
  layer: 'billing',
  provider: 'custom',
  providerLabel: 'Custom endpoint',
  retryable: false
}

const zh = OWN_KEY_COPY.zh

function failedTurn(error: string, errorSurface: ErrorSurface): ThreadMessage[] {
  const at = new Date(2026, 10, 29, 10)

  return [
    {
      attachments: [],
      content: [{ text: '帮我写一条视频脚本', type: 'text' }],
      createdAt: at,
      id: 'ask',
      metadata: { custom: {} },
      role: 'user'
    } as ThreadMessage,
    {
      content: [],
      createdAt: at,
      id: 'answer',
      metadata: {
        custom: { errorSurface },
        steps: [],
        unstable_annotations: [],
        unstable_data: [],
        unstable_state: null
      },
      role: 'assistant',
      status: { error, reason: 'error', type: 'incomplete' }
    } as unknown as ThreadMessage
  ]
}

let location = ''

function LocationProbe() {
  const current = useLocation()
  location = `${current.pathname}${current.search}`

  return null
}

function renderCard(messages: ThreadMessage[], locale: Locale = 'zh') {
  function Harness() {
    const runtime = useExternalStoreRuntime<ThreadMessage>({ isRunning: false, messages, onNew: async () => {} })

    return (
      <AssistantRuntimeProvider runtime={runtime}>
        <Thread />
      </AssistantRuntimeProvider>
    )
  }

  return render(
    <MemoryRouter initialEntries={['/']}>
      <I18nProvider configClient={null} initialLocale={locale}>
        <Harness />
      </I18nProvider>
      <LocationProbe />
    </MemoryRouter>
  )
}

const signedOut = $authState.get()

function account(signedIn: boolean) {
  $authState.set({
    ...signedOut,
    accountId: signedIn ? 'acct-1' : null,
    enabled: signedIn,
    gateReason: null,
    modelTierMax: false,
    modelTiers: false,
    status: signedIn ? 'signed-in' : 'disabled'
  })
}

const body = () => document.querySelector('[data-slot="aui_error-body"]')?.textContent ?? ''
const exitButton = () => document.querySelector('[data-model-choice-exit]') as HTMLButtonElement | null

beforeEach(() => {
  setToolViewMode('product')
  setSingleThreadFlagForTest(true)
  location = ''
})

afterEach(() => {
  cleanup()
  setSingleThreadFlagForTest(false)
  setToolViewMode('product')
  $authState.set(signedOut)
})

describe('an APEX account on the relay hits the weekly-credit wall', () => {
  it('shows the relay’s own sentence and leads to 模型 to use the user’s own key', async () => {
    account(true)
    renderCard(failedTurn(`HTTP 402: ${WALL}`, RELAY_WALL))

    await screen.findAllByRole('alert')

    expect(body()).toBe(WALL)
    expect(exitButton()?.dataset.modelChoiceExit).toBe('use-own-key')
    expect(exitButton()?.textContent).toBe(zh.useOwnKeyAction)
    // A billing wall is not retried, and nobody here picks a model in the chat.
    expect(screen.queryByRole('button', { name: '重试' })).toBeNull()
    expect(screen.queryByRole('button', { name: '切换提供方' })).toBeNull()

    fireEvent.click(exitButton()!)

    expect(location).toBe('/settings?tab=config:model')
  })

  // hc-1347: the relay's 402 carries `resets_at`; the engine passes it on as the surface's `resetsAt`.
  const inThreeDays = Math.floor(Date.now() / 1000) + 3 * 86_400

  /** The day and time the card should show, worked out here with Intl, not with the app's formatter. */
  const dayTime = (epoch: number, tag: string) =>
    new Intl.DateTimeFormat(tag, { day: 'numeric', hour: 'numeric', minute: '2-digit', month: 'short' }).format(
      epoch * 1000
    )

  const resetsLine = () => document.querySelector('[data-slot="aui_error-resets-at"]')?.textContent ?? null

  it('says when the week comes back, in this computer’s time, and keeps 「用我自己的 Key」', async () => {
    account(true)
    renderCard(failedTurn(`HTTP 402: ${WALL}`, { ...RELAY_WALL, resetsAt: inThreeDays }))

    await screen.findAllByRole('alert')

    const line = `按你电脑的时间，${dayTime(inThreeDays, 'zh-CN')} 恢复。`
    expect(resetsLine()).toBe(line)
    expect(body()).toBe(`${WALL}${line}`)
    expect(exitButton()?.textContent).toBe(zh.useOwnKeyAction)
    // Display only: no retry is offered, now or at the reset.
    expect(screen.queryByRole('button', { name: '重试' })).toBeNull()
  })

  it('says it in English for an English window', async () => {
    account(true)
    renderCard(failedTurn(`HTTP 402: ${WALL}`, { ...RELAY_WALL, resetsAt: inThreeDays }), 'en')

    await screen.findAllByRole('alert')

    expect(resetsLine()).toBe(`Back at ${dayTime(inThreeDays, 'en-US')}, your computer’s time.`)
  })

  it.each([
    ['an engine without the reset', RELAY_WALL],
    ['a reset already past', { ...RELAY_WALL, resetsAt: Math.floor(Date.now() / 1000) - 60 }]
  ])('shows no time for %s; the relay’s sentence still says when', async (_case, surface) => {
    account(true)
    renderCard(failedTurn(`HTTP 402: ${WALL}`, surface))

    await screen.findAllByRole('alert')

    expect(resetsLine()).toBeNull()
    expect(body()).toBe(WALL)
  })

  it('shows no time on the user’s own key’s billing wall, whatever the vendor said', async () => {
    account(true)
    renderCard(
      failedTurn('HTTP 402: Insufficient Balance', {
        code: 'billing',
        layer: 'billing',
        provider: 'deepseek',
        resetsAt: inThreeDays,
        retryable: false
      })
    )

    await screen.findAllByRole('alert')

    expect(resetsLine()).toBeNull()
  })

  it('still says the credit ran out when the engine carried no sentence', async () => {
    account(true)
    renderCard(failedTurn('Billing or credits exhausted', RELAY_WALL))

    await screen.findAllByRole('alert')

    expect(body()).toBe('额度不够了，你的消息还没有得到回答。')
    expect(exitButton()?.textContent).toBe(zh.useOwnKeyAction)
  })

  it('names the button in English for an English window; the sentence is the relay’s', async () => {
    account(true)
    renderCard(failedTurn(`HTTP 402: ${WALL}`, RELAY_WALL), 'en')

    await screen.findAllByRole('alert')

    expect(exitButton()?.textContent).toBe(OWN_KEY_COPY.en.useOwnKeyAction)
    expect(body()).toBe(WALL)
  })

  it('leaves the relay refusing the account’s own key to the managed recovery', async () => {
    account(true)
    renderCard(failedTurn('HTTP 401: 当前APEX凭据无效或已失效。', { ...RELAY_WALL, code: 'auth', layer: 'auth' }))

    await screen.findAllByRole('alert')

    expect(body()).toBe('模型服务没有接受这次登录。请重新登录 APEX 后再试（用自己密钥的，检查一下密钥）。')
    expect(exitButton()).toBeNull()
  })
})

describe('the user’s own key fails', () => {
  it.each([
    [
      'its balance ran out (DeepSeek’s 402)',
      'HTTP 402: Insufficient Balance',
      { code: 'billing', layer: 'billing', provider: 'deepseek', retryable: false } as ErrorSurface,
      `${zh.ownKeyBilling}服务方说：Insufficient Balance`
    ],
    [
      'the vendor refused the key',
      'HTTP 401: Invalid Authentication',
      { authKind: 'api_key', code: 'auth', layer: 'auth', provider: 'kimi-coding', retryable: false } as ErrorSurface,
      `${zh.ownKeyAuth}服务方说：Invalid Authentication`
    ]
  ])('%s: says it was their key and leads to 模型', async (_case, error, surface, text) => {
    account(true)
    renderCard(failedTurn(error, surface))

    await screen.findAllByRole('alert')

    expect(body()).toBe(text)
    expect(exitButton()?.textContent).toBe(zh.openModelSettings)

    fireEvent.click(exitButton()!)

    expect(location).toBe('/settings?tab=config:model')
  })

  it('without an APEX account: the same words, and 切换提供方 stays the way to fix it', async () => {
    account(false)
    renderCard(
      failedTurn('HTTP 402: Insufficient Balance', {
        code: 'billing',
        layer: 'billing',
        provider: 'deepseek',
        retryable: false
      })
    )

    await screen.findAllByRole('alert')

    expect(body()).toBe(`${zh.ownKeyBilling}服务方说：Insufficient Balance`)
    expect(exitButton()).toBeNull()
    expect(screen.getByRole('button', { name: '切换提供方' })).toBeTruthy()
  })
})

describe('outside product mode', () => {
  it('developer mode keeps the engine’s text and its own buttons', async () => {
    account(true)
    setToolViewMode('technical')
    renderCard(failedTurn(`HTTP 402: ${WALL}`, RELAY_WALL))

    await screen.findAllByRole('alert')

    expect(exitButton()).toBeNull()
    expect(document.querySelector('[data-slot="aui_error-body"]')).toBeNull()
    expect(document.body.textContent).toContain(`HTTP 402: ${WALL}`)
  })
})
