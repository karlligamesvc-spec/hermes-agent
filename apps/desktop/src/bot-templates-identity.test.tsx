/**
 * hc-1352 identity guard (hard rule 11): what 助手模板 must leave alone while
 * `desktop_features.multi_bot_templates` is off.
 *
 * The goldens under `__identity__/bot-templates/` were recorded on fork main ded15f7da3, before any
 * hc-1352 code was written:
 *
 * - the new-assistant sheet as it opens, and with a name typed;
 * - a new assistant's first open, at its first card and with its three answers already on disk;
 * - every request creating an assistant sends to the engine, in order.
 *
 * A diff here means the change reached an install that has the switch off: fix the code, do not
 * re-record the golden.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { BotIntake } from '@/app/single-thread/bot-intake'
import { BotSheet } from '@/app/single-thread/bot-sheet'
import type { DesktopCreatorProfile } from '@/global'
import { I18nProvider, setRuntimeI18nLocale } from '@/i18n'
import { $authState } from '@/store/auth'
import { BOT_INTAKE_META_KEY, resetBotIntakeForTest } from '@/store/bot-intake'
import { $creatorProfile } from '@/store/creator-profile'
import { createBot } from '@/store/single-thread-bot-ops'
import { fakeProfileEngine } from '@/test/fake-profile-engine'

const GOLDEN = './__identity__/bot-templates'

type Request = (method: string, params: Record<string, unknown>) => Promise<unknown>

const gateway = vi.hoisted(() => ({ request: null as null | Request }))

vi.mock('@/store/gateway', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  requestGatewayForProfile: (_profile: string, method: string, params: Record<string, unknown> = {}) =>
    gateway.request!(method, params)
}))

const SIGNED_OUT = $authState.get()

function normalized(html: string): string {
  return html.replace(/«r[0-9a-z]+»|:r[0-9a-z]+:|radix-[^"\s]+/g, '«id»')
}

const ACCOUNT: DesktopCreatorProfile = {
  answers: { contentType: 'product_review', contentTypeOther: null, painPoint: 'no_topic', platforms: ['douyin'] },
  intake: { completed: true, nextStep: null, skipped: [] }
}

const BOT_SOUL = 'You are 剪辑助手, an AI assistant from ApexNodes HK, working alongside APEX for the same person.\n'

function installDesktop() {
  ;(window as unknown as { hermesDesktop?: unknown }).hermesDesktop = {
    managed: { creatorProfile: async () => ({ ok: true, profile: ACCOUNT }) }
  }
}

function renderSheet() {
  render(
    <I18nProvider configClient={null} initialLocale="zh">
      <BotSheet
        count={3}
        max={5}
        onClose={() => undefined}
        onCreated={() => undefined}
        onSaved={() => undefined}
        takenNames={['APEX', '小红书文案']}
        target={{ kind: 'new' }}
      />
    </I18nProvider>
  )

  return screen.getByRole('dialog')
}

function renderFirstOpen(uiMeta: Record<string, unknown>) {
  gateway.request = fakeProfileEngine({ 'apex-bot-2': { soul: BOT_SOUL, uiMeta }, default: { soul: 'APEX\n' } }).request

  render(
    <I18nProvider configClient={null} initialLocale="zh">
      <div data-testid="thread">
        <BotIntake name="剪辑助手" profile="apex-bot-2" />
      </div>
    </I18nProvider>
  )

  return screen.getByTestId('thread')
}

const settle = () =>
  act(async () => {
    await new Promise(resolve => setTimeout(resolve, 30))
  })

describe('hc-1352: with multi_bot_templates off, making an assistant is what it was', () => {
  beforeEach(() => {
    setRuntimeI18nLocale('zh')
    resetBotIntakeForTest()
    $creatorProfile.set({ accountId: null, profile: null, status: 'idle' })
    $authState.set({
      account: { email: 'a@example.test', name: '小满', plan: 'free' },
      accountId: 'acc-1',
      enabled: true,
      gateReason: null,
      loginTruth: true,
      status: 'signed-in'
    })
    installDesktop()
  })

  afterEach(() => {
    cleanup()
    gateway.request = null
    $authState.set(SIGNED_OUT)
    delete (window as unknown as { hermesDesktop?: unknown }).hermesDesktop
  })

  it('opens the new-assistant sheet on the name and look fields', async () => {
    const dialog = renderSheet()

    await settle()
    await expect(normalized(dialog.outerHTML)).toMatchFileSnapshot(`${GOLDEN}/new-sheet.html`)
  })

  it('keeps the sheet as it was once a name is typed', async () => {
    const dialog = renderSheet()

    fireEvent.change(screen.getByLabelText('叫它什么'), { target: { value: '剪辑助手' } })
    await settle()
    await expect(normalized(dialog.outerHTML)).toMatchFileSnapshot(`${GOLDEN}/new-sheet-named.html`)
  })

  it('asks a new assistant its three cards on first open', async () => {
    const thread = renderFirstOpen({})

    await waitFor(() => expect(thread.querySelector('[data-first-open-card="role"]')).toBeTruthy())
    await settle()
    await expect(normalized(thread.innerHTML)).toMatchFileSnapshot(`${GOLDEN}/first-open-asking.html`)
  })

  it('shows an assistant whose three answers are on disk the same closing', async () => {
    const thread = renderFirstOpen({
      [BOT_INTAKE_META_KEY]: { answers: { platform: 'same', role: 'editing', style: 'brief' }, status: 'noted', v: 1 }
    })

    await waitFor(() => expect(thread.querySelector('[data-bot-intake-closing]')).toBeTruthy())
    await settle()
    await expect(normalized(thread.innerHTML)).toMatchFileSnapshot(`${GOLDEN}/first-open-noted.html`)
  })

  it('sends the engine the same requests when an assistant is created', async () => {
    const calls: { method: string; params: Record<string, unknown> }[] = []

    gateway.request = async (method, params) => {
      calls.push({ method, params: structuredClone(params) })

      if (method === 'profiles.list') {
        return { profiles: [{ name: 'default' }, { name: 'apex-bot-2' }] }
      }

      return method === 'profiles.configure' ? { applied: { ui_meta: true } } : {}
    }

    const profile = await createBot({ color: 'orange', name: '剪辑助手', shape: 'hexagon' }, { count: 2, max: 5 })

    expect(profile).toBe('apex-bot-3')

    const sent = JSON.stringify(calls, null, 2).replace(/"created": \d+/g, '"created": "«now»"')

    await expect(`${sent}\n`).toMatchFileSnapshot(`${GOLDEN}/create-requests.json`)
  })
})
