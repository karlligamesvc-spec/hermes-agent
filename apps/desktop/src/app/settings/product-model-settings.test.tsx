import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { getEnvVars, getGlobalModelInfo, getGlobalModelOptions, setEnvVar, setModelAssignment } from '@/hermes'
import { I18nProvider, type Locale, setRuntimeI18nLocale } from '@/i18n'
import { OWN_KEY_COPY } from '@/i18n/own-key'
import type { ProviderRow } from '@/lib/own-key'
import { MANAGED_PROVIDER_SLUG } from '@/lib/provider-allowlist'
import { $confirmRequest, settleConfirm } from '@/store/confirm'
import { requestGatewayForProfile } from '@/store/gateway'
import { $notifications } from '@/store/notifications'
import { $activeSessionId } from '@/store/session'
import type { EnvVarInfo, ModelAssignmentRequest } from '@/types/hermes'

import { ProductModelSettings } from './product-model-settings'

/**
 * hc-1309: Settings › 模型 for an APEX account, on the real page with the
 * engine's REST calls standing in. The stand-in engine keeps the state those
 * calls would: what config.yaml's main model is, which `.env` names are set and
 * which providers it lists; main's managed status says where the relay is.
 * One assistant here, so every write names the page's scope, `default`; the
 * several-assistants set is pinned in lib/own-key.test.ts.
 */

vi.mock(import('@/hermes'), async importOriginal => ({
  ...(await importOriginal()),
  getEnvVars: vi.fn(),
  getGlobalModelInfo: vi.fn(),
  getGlobalModelOptions: vi.fn(),
  setEnvVar: vi.fn(),
  setModelAssignment: vi.fn()
}))

vi.mock(import('@/store/gateway'), async importOriginal => ({
  ...(await importOriginal()),
  requestGatewayForProfile: vi.fn(async () => ({}) as never)
}))

const engine = {
  env: new Map<string, string>(),
  model: { model: 'apex-flash', provider: MANAGED_PROVIDER_SLUG },
  providers: [] as ProviderRow[],
  // Where main's managed status says the account's relay is.
  relayBaseUrl: '',
  // The selection guard's question, asked once when set.
  guard: ''
}

beforeEach(() => {
  localStorage.clear()
  engine.env = new Map()
  engine.model = { model: 'apex-flash', provider: MANAGED_PROVIDER_SLUG }
  engine.providers = []
  engine.relayBaseUrl = ''
  engine.guard = ''
  $activeSessionId.set('live-session')
  Object.defineProperty(window, 'hermesDesktop', {
    configurable: true,
    value: { managed: { status: vi.fn(async () => ({ baseUrl: engine.relayBaseUrl })) } }
  })
  $notifications.set([])

  vi.mocked(getGlobalModelInfo).mockImplementation(async () => ({ ...engine.model }))
  vi.mocked(getGlobalModelOptions).mockImplementation(async () => ({
    providers: engine.providers.map(row => ({ ...row, name: row.slug }))
  }))
  vi.mocked(getEnvVars).mockImplementation(async () =>
    Object.fromEntries([...engine.env.keys()].map(name => [name, { is_set: true } as EnvVarInfo]))
  )
  vi.mocked(setEnvVar).mockImplementation(async (key, value) => {
    engine.env.set(key, value)

    return { ok: true }
  })
  vi.mocked(setModelAssignment).mockImplementation(async (body: ModelAssignmentRequest) => {
    if (engine.guard && !body.confirm_expensive_model) {
      return { confirm_message: engine.guard, confirm_required: true, ok: true }
    }

    engine.model = { model: body.model, provider: body.provider }

    return { model: body.model, ok: true, provider: body.provider }
  })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  settleConfirm(false)
  $activeSessionId.set(null)
})

function renderPage(locale: Locale = 'zh') {
  setRuntimeI18nLocale(locale)

  return render(
    <I18nProvider initialLocale={locale}>
      <MemoryRouter>
        <ProductModelSettings />
      </MemoryRouter>
    </I18nProvider>
  )
}

const zh = OWN_KEY_COPY.zh
const card = (kind: 'apex' | 'own') => document.querySelector(`[data-apex-model-choice="${kind}"]`) as HTMLElement
const inUse = (kind: 'apex' | 'own') => card(kind).textContent?.includes(zh.current) ?? false
const chip = (id: string) => document.querySelector(`[data-own-key-preset="${id}"]`) as HTMLElement
const keyInput = () => document.querySelector('[data-own-key-input]') as HTMLInputElement
const saveButton = () => document.querySelector('[data-own-key-save]') as HTMLButtonElement

async function loaded() {
  await waitFor(() => expect(inUse('apex') || inUse('own')).toBe(true))
}

describe('Settings › 模型 for an APEX account', () => {
  it('starts on 「APEX 模型（自动）」 and says what the user’s own key changes', async () => {
    renderPage()
    await loaded()

    expect(inUse('apex')).toBe(true)
    expect(inUse('own')).toBe(false)
    expect(card('own').textContent).toContain(zh.ownDescription)
    expect(card('own').textContent).toContain(zh.toolsNote)
    expect([...document.querySelectorAll('[data-own-key-preset]')].map(el => el.textContent)).toEqual([
      '阿里云百炼 Token Plan',
      '腾讯云 Token Plan',
      'Kimi Code',
      '智谱 GLM Coding Plan',
      '小米 MiMo Token Plan',
      'MiniMax M Plan',
      'DeepSeek API'
    ])
  })

  it('switches to the user’s own key and back, moving the open conversation each time', async () => {
    renderPage()
    await loaded()

    fireEvent.click(chip('kimi-code'))
    fireEvent.change(keyInput(), { target: { value: 'sk-kimi-test-1' } })
    fireEvent.click(saveButton())

    await waitFor(() => expect(inUse('own')).toBe(true))
    expect(vi.mocked(setEnvVar).mock.calls).toEqual([
      ['KIMI_API_KEY', 'sk-kimi-test-1', 'default'],
      ['KIMI_BASE_URL', 'https://api.kimi.com/coding', 'default']
    ])
    expect(vi.mocked(setModelAssignment).mock.calls).toEqual([
      [{ model: 'kimi-for-coding', provider: 'kimi-coding', scope: 'main' }, 'default']
    ])
    expect(vi.mocked(requestGatewayForProfile)).toHaveBeenCalledWith('default', 'config.set', {
      key: 'model',
      session_id: 'live-session',
      value: 'reset'
    })
    expect(card('own').querySelector('[data-own-key-current]')?.textContent).toBe('Kimi Code · kimi-for-coding')
    expect($notifications.get().map(notice => notice.message)).toContain(zh.savedOwn('Kimi Code'))

    // 切回: the relay on the default tier alias; the key stays saved for next time.
    fireEvent.click(screen.getByRole('button', { name: zh.useApex }))

    await waitFor(() => expect(inUse('apex')).toBe(true))
    expect(vi.mocked(setModelAssignment).mock.calls.at(-1)).toEqual([
      { model: 'apex-flash', provider: MANAGED_PROVIDER_SLUG, scope: 'main' },
      'default'
    ])
    expect(vi.mocked(requestGatewayForProfile)).toHaveBeenCalledTimes(2)
    expect(engine.env.get('KIMI_API_KEY')).toBe('sk-kimi-test-1')
    expect(screen.queryByRole('button', { name: zh.useApex })).toBeNull()
  })

  it('switching back restores the relay exactly as the account left it, whatever its entry is named', async () => {
    // An engine names a custom endpoint after its host: a relay on another host is another slug.
    engine.model = { model: 'apex-pro', provider: 'custom:relay.example.test' }
    renderPage()
    await loaded()

    fireEvent.click(chip('deepseek'))
    fireEvent.change(keyInput(), { target: { value: 'sk-1' } })
    fireEvent.click(saveButton())
    await waitFor(() => expect(inUse('own')).toBe(true))

    fireEvent.click(screen.getByRole('button', { name: zh.useApex }))

    await waitFor(() => expect(inUse('apex')).toBe(true))
    expect(vi.mocked(setModelAssignment).mock.calls.at(-1)).toEqual([
      { model: 'apex-pro', provider: 'custom:relay.example.test', scope: 'main' },
      'default'
    ])
  })

  it('switching back finds the relay by its address when this machine remembers nothing', async () => {
    // On the user's key since before this page last saw the relay, or the memory was lost in a quit.
    engine.model = { model: 'kimi-for-coding', provider: 'kimi-coding' }
    engine.relayBaseUrl = 'http://127.0.0.1:9/v1'
    engine.providers = [
      { api_url: 'https://api.kimi.com/coding', slug: 'kimi-coding' },
      { api_url: 'http://127.0.0.1:9/v1/', slug: 'custom:local-(127.0.0.1:9)' }
    ]
    renderPage()
    await loaded()
    expect(inUse('own')).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: zh.useApex }))

    await waitFor(() => expect(inUse('apex')).toBe(true))
    expect(vi.mocked(getGlobalModelOptions)).toHaveBeenCalledWith(undefined, 'default')
    expect(vi.mocked(setModelAssignment).mock.calls.at(-1)).toEqual([
      { model: 'apex-flash', provider: 'custom:local-(127.0.0.1:9)', scope: 'main' },
      'default'
    ])
  })

  it('reuses a key already saved for that vendor', async () => {
    engine.env.set('DEEPSEEK_API_KEY', 'sk-saved')
    renderPage()
    await loaded()

    fireEvent.click(chip('deepseek'))
    expect(card('own').textContent).toContain(zh.keySaved)
    expect(saveButton().disabled).toBe(false)
    fireEvent.click(saveButton())

    await waitFor(() => expect(inUse('own')).toBe(true))
    expect(vi.mocked(setEnvVar).mock.calls).toEqual([['DEEPSEEK_BASE_URL', 'https://api.deepseek.com', 'default']])
  })

  it('needs a key when none is saved, and hints when the key is not the plan’s', async () => {
    renderPage()
    await loaded()

    fireEvent.click(chip('aliyun-token-plan'))
    expect(saveButton().disabled).toBe(true)
    fireEvent.change(keyInput(), { target: { value: 'sk-payg-not-a-plan-key' } })
    expect(document.querySelector('[data-own-key-shape-hint]')?.textContent).toBe(zh.keyPrefixHint('sk-sp-'))
    expect(saveButton().disabled).toBe(false)
  })

  it('asks before a model the engine’s selection guard warns about', async () => {
    engine.guard = 'This model may use your data for training.'
    renderPage()
    await loaded()

    fireEvent.click(chip('deepseek'))
    fireEvent.change(keyInput(), { target: { value: 'sk-1' } })
    fireEvent.click(saveButton())

    await waitFor(() => expect($confirmRequest.get()?.description).toBe(engine.guard))
    expect(engine.model.provider).toBe(MANAGED_PROVIDER_SLUG)
    act(() => settleConfirm(true))

    await waitFor(() => expect(inUse('own')).toBe(true))
    expect(vi.mocked(setModelAssignment).mock.calls.at(-1)?.[0]).toEqual({
      confirm_expensive_model: true,
      model: 'deepseek-flash',
      provider: 'deepseek',
      scope: 'main'
    })
  })
})

describe('the plan terms', () => {
  it.each([
    ['aliyun-token-plan', '阿里云：'],
    ['tencent-token-plan', '腾讯云：'],
    ['kimi-code', 'User-Agent'],
    ['glm-coding-plan', '智谱：'],
    ['mimo-token-plan', '小米：'],
    ['minimax-m-plan', 'MiniMax：']
  ])('show for %s: what every plan says, and the vendor’s own line', async (id, vendorLine) => {
    renderPage()
    await loaded()

    fireEvent.click(chip(id))
    const terms = document.querySelector(`[data-own-key-terms="${id}"]`)

    expect(terms?.textContent).toContain(zh.termsTitle)
    expect(terms?.textContent).toContain(zh.termsCommon)
    expect(terms?.textContent).toContain(vendorLine)
  })

  it('do not show for DeepSeek’s pay-as-you-go key, which says how it is charged instead', async () => {
    renderPage()
    await loaded()

    fireEvent.click(chip('deepseek'))

    expect(document.querySelector('[data-own-key-terms]')).toBeNull()
    expect(card('own').textContent).toContain(zh.payAsYouGo)
  })

  it.each(['en', 'zh-hant'] as const)('speak %s too', async locale => {
    renderPage(locale)
    const copy = OWN_KEY_COPY[locale]

    await waitFor(() => expect(card('apex').textContent).toContain(copy.current))
    fireEvent.click(chip('kimi-code'))

    const terms = document.querySelector('[data-own-key-terms="kimi-code"]')?.textContent ?? ''

    expect(terms).toContain(copy.termsCommon)
    expect(terms).toContain(copy.termsVendor['kimi-code'])
    expect(chip('kimi-code').textContent).toBe(copy.vendorNames['kimi-code'])
  })
})
