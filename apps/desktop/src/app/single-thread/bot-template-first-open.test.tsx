/**
 * hc-1352 助手模板: the first open of an assistant made from a ready-made role. With
 * `desktop_features.multi_bot_templates` on it names the role it was given and offers two things to
 * ask, instead of hc-1079's three cards; a tap sends the words into the conversation. Anything
 * that is not exactly a role's record — the switch off, an assistant made from scratch, one whose
 * 「分工」 did not save, one that answered its cards — is hc-1079's first open, unchanged.
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { I18nProvider, type Locale, setRuntimeI18nLocale } from '@/i18n'
import { $authState } from '@/store/auth'
import { BOT_INTAKE_META_KEY, resetBotIntakeForTest } from '@/store/bot-intake'
import { $botTemplatesFlag, resetBotTemplatesForTest } from '@/store/bot-templates'
import { $creatorProfile } from '@/store/creator-profile'
import { $gatewayState } from '@/store/session'
import { apexBot, namedBot, resetBotRosterForTest } from '@/store/single-thread-bots'
import { fakeProfileEngine } from '@/test/fake-profile-engine'

import { requestComposerSubmit } from '../chat/composer/focus'

import { BotIntake } from './bot-intake'

const gateway = vi.hoisted(() => ({
  request: null as ((method: string, params?: Record<string, unknown>) => Promise<unknown>) | null
}))

vi.mock('@/store/gateway', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  requestGatewayForProfile: (_profile: string, method: string, params?: Record<string, unknown>) =>
    gateway.request!(method, params)
}))

vi.mock('../chat/composer/focus', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  requestComposerSubmit: vi.fn(() => true)
}))

const SIGNED_OUT = $authState.get()
const SOUL = 'You are 口播稿助手, an AI assistant from ApexNodes HK, working alongside APEX for the same person.\n'
const LOOK = { color: 'blue', created: 1_761_541_200_000, name: '口播稿助手', origin: 'product', shape: 'squircle' }

/** What creating from the 口播稿 role leaves in `ui_meta['apex-intake']`. */
const SEEDED = {
  answers: { platform: 'same', role: 'other', roleOther: '写口播稿和视频脚本' },
  status: 'noted',
  v: 1
}

function open(uiMeta: Record<string, unknown>, locale: Locale = 'zh') {
  gateway.request = fakeProfileEngine({ 'apex-bot-2': { soul: SOUL, uiMeta }, default: { soul: 'APEX\n' } }).request
  resetBotRosterForTest([apexBot(), namedBot({ name: 'apex-bot-2', ui_meta: uiMeta })])

  render(
    <I18nProvider configClient={null} initialLocale={locale}>
      <div data-testid="thread">
        <BotIntake name="口播稿助手" profile="apex-bot-2" />
      </div>
    </I18nProvider>
  )

  return screen.getByTestId('thread')
}

const templateBlock = (thread: HTMLElement) => thread.querySelector<HTMLElement>('[data-bot-template-first-open]')
const asks = (thread: HTMLElement) => [...thread.querySelectorAll<HTMLButtonElement>('[data-bot-template-ask]')]
const cards = (thread: HTMLElement) => thread.querySelectorAll('[data-first-open-card]')

beforeEach(() => {
  setRuntimeI18nLocale('zh')
  resetBotIntakeForTest()
  $botTemplatesFlag.set(true)
  $gatewayState.set('open')
  $creatorProfile.set({ accountId: null, profile: null, status: 'idle' })
  $authState.set({
    account: { email: 'a@example.test', name: '小满', plan: 'free' },
    accountId: 'acc-1',
    enabled: true,
    gateReason: null,
    loginTruth: true,
    status: 'signed-in'
  })
  ;(window as unknown as { hermesDesktop?: unknown }).hermesDesktop = {
    managed: { creatorProfile: async () => ({ ok: false }) }
  }
})

afterEach(() => {
  cleanup()
  gateway.request = null
  resetBotTemplatesForTest()
  resetBotRosterForTest()
  $gatewayState.set('idle')
  $authState.set(SIGNED_OUT)
  vi.mocked(requestComposerSubmit).mockClear()
  delete (window as unknown as { hermesDesktop?: unknown }).hermesDesktop
})

describe('the first open of an assistant made from a ready-made role', () => {
  it('names the role it was given and offers two things to ask, with no cards', async () => {
    const thread = open({ apex: { ...LOOK, template: 'script' }, [BOT_INTAKE_META_KEY]: SEEDED })

    await waitFor(() => expect(templateBlock(thread)).not.toBeNull())

    expect(templateBlock(thread)?.dataset.botTemplateFirstOpen).toBe('script')
    expect([...thread.querySelectorAll('p')].map(line => line.textContent)).toEqual([
      '你好，我是口播稿助手。你的账号情况 APEX 已经告诉我了，不用再说一遍。',
      '你建我的时候定了分工：写口播稿和视频脚本。这类事直接找我，别的还是找 APEX。主要平台跟 APEX 一样，想换直接告诉我。',
      '可以先让我做这个：'
    ])
    expect(asks(thread).map(button => button.textContent)).toEqual([
      '帮我写一条 30 秒的口播稿，先问我要讲什么',
      '我发你一段稿子，帮我改得更口语'
    ])
    expect(cards(thread)).toHaveLength(0)
    expect(thread.querySelector('[data-bot-intake-closing]')).toBeNull()
  })

  it('a tap sends the words into this conversation', async () => {
    const thread = open({ apex: { ...LOOK, template: 'script' }, [BOT_INTAKE_META_KEY]: SEEDED })

    await waitFor(() => expect(asks(thread)).toHaveLength(2))
    fireEvent.click(asks(thread)[1])

    expect(vi.mocked(requestComposerSubmit).mock.calls).toEqual([['我发你一段稿子，帮我改得更口语', { target: 'main' }]])
  })

  it('cannot be tapped while the engine is not connected', async () => {
    $gatewayState.set('connecting')

    const thread = open({ apex: { ...LOOK, template: 'script' }, [BOT_INTAKE_META_KEY]: SEEDED })

    await waitFor(() => expect(asks(thread)).toHaveLength(2))
    expect(asks(thread).every(button => button.disabled)).toBe(true)
    fireEvent.click(asks(thread)[0])
    expect(requestComposerSubmit).not.toHaveBeenCalled()
  })

  it('shows the role in the words it was saved in, and the asks in the language the app is in now', async () => {
    const thread = open({ apex: { ...LOOK, template: 'script' }, [BOT_INTAKE_META_KEY]: SEEDED }, 'en')

    await waitFor(() => expect(templateBlock(thread)).not.toBeNull())

    expect(templateBlock(thread)?.textContent).toContain('You made me for 写口播稿和视频脚本.')
    expect(asks(thread).map(button => button.textContent)).toEqual([
      'Write me a 30-second script. Ask me what it is about first.',
      'I will send a draft. Make it sound spoken.'
    ])
  })
})

describe('anything else is the first open it always was', () => {
  it('the switch off: the role’s record reads as answers given earlier', async () => {
    resetBotTemplatesForTest()

    const thread = open({ apex: { ...LOOK, template: 'script' }, [BOT_INTAKE_META_KEY]: SEEDED })

    await waitFor(() => expect(thread.querySelector('[data-bot-intake-closing]')).not.toBeNull())
    expect(templateBlock(thread)).toBeNull()
    expect(asks(thread)).toHaveLength(0)
    expect(thread.querySelector('[data-bot-intake-closing]')?.textContent).toContain('写口播稿和视频脚本')
  })

  it('an assistant made from scratch asks its three cards', async () => {
    const thread = open({ apex: LOOK })

    await waitFor(() => expect(thread.querySelector('[data-first-open-card="role"]')).not.toBeNull())
    expect(templateBlock(thread)).toBeNull()
  })

  it('an assistant whose 「分工」 did not save when it was made asks its three cards', async () => {
    const thread = open({ apex: { ...LOOK, template: 'script' } })

    await waitFor(() => expect(thread.querySelector('[data-first-open-card="role"]')).not.toBeNull())
    expect(templateBlock(thread)).toBeNull()
  })

  it('an assistant that answered its cards keeps their closing, whatever role it was made from', async () => {
    const thread = open({
      apex: { ...LOOK, template: 'script' },
      [BOT_INTAKE_META_KEY]: { answers: { platform: 'same', role: 'editing', style: 'brief' }, status: 'noted', v: 1 }
    })

    await waitFor(() => expect(thread.querySelector('[data-bot-intake-closing]')).not.toBeNull())
    expect(templateBlock(thread)).toBeNull()
  })

  it('a role this build does not know is no role', async () => {
    const thread = open({ apex: { ...LOOK, template: 'podcast' }, [BOT_INTAKE_META_KEY]: SEEDED })

    await waitFor(() => expect(thread.querySelector('[data-bot-intake-closing]')).not.toBeNull())
    expect(templateBlock(thread)).toBeNull()
  })
})
