/**
 * hc-1352 助手模板: the new-assistant sheet with `desktop_features.multi_bot_templates` on, on
 * the real components in zh — it opens on six ready-made roles and 「从零开始」, a role fills in the
 * name and look and travels with the create, and 「从零开始」 creates exactly as the sheet always did.
 * The switch off is bot-templates-identity.test.tsx.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { I18nProvider, type Locale } from '@/i18n'
import { $botTemplatesFlag, resetBotTemplatesForTest } from '@/store/bot-templates'
import { createBot, readBotMeta } from '@/store/single-thread-bot-ops'
import { namedBot } from '@/store/single-thread-bots'

import { BotSheet, type BotSheetTarget } from './bot-sheet'

vi.mock('@/store/single-thread-bot-ops', async importActual => ({
  ...(await importActual<Record<string, unknown>>()),
  createBot: vi.fn(),
  readBotMeta: vi.fn()
}))

function sheet(target: BotSheetTarget = { kind: 'new' }, { locale = 'zh' as Locale, taken = ['APEX'] } = {}) {
  const props = { onClose: vi.fn(), onCreated: vi.fn(), onSaved: vi.fn() }

  render(
    <I18nProvider configClient={null} initialLocale={locale}>
      <BotSheet count={2} max={5} takenNames={taken} target={target} {...props} />
    </I18nProvider>
  )

  return props
}

const dialog = () => screen.getByRole('dialog')
const picker = () => dialog().querySelector<HTMLElement>('[data-bot-template-picker]')
const roleCards = () => [...dialog().querySelectorAll<HTMLElement>('[data-bot-template]')]
const pick = (id: string) => fireEvent.click(dialog().querySelector<HTMLElement>(`[data-bot-template="${id}"]`)!)
const nameField = () => screen.getByLabelText('叫它什么') as HTMLInputElement
const roleLine = () => dialog().querySelector<HTMLElement>('[data-bot-template-line]')
const pressed = (attribute: string) => dialog().querySelector(`[${attribute}][aria-pressed="true"]`)?.getAttribute(attribute)

beforeEach(() => {
  $botTemplatesFlag.set(true)
  vi.mocked(createBot).mockResolvedValue('apex-bot-3')
})

afterEach(() => {
  cleanup()
  resetBotTemplatesForTest()
  vi.mocked(createBot).mockReset()
  vi.mocked(readBotMeta).mockReset()
})

describe('the new-assistant sheet with ready-made roles on', () => {
  it('opens on the six roles and 「从零开始」, before any name or look', () => {
    sheet()

    expect(within(dialog()).getByRole('heading', { name: '新建一个助手' })).toBeTruthy()
    expect(within(dialog()).getByText('它主要帮你做什么？')).toBeTruthy()
    expect(roleCards().map(card => card.dataset.botTemplate)).toEqual([
      'topics',
      'script',
      'editing',
      'review',
      'remake',
      'sales',
      'scratch'
    ])
    expect(roleCards().map(card => (card.querySelector('span span') ?? card.querySelector('span'))?.textContent)).toEqual([
      '选题助手',
      '口播稿助手',
      '剪辑助手',
      '复盘助手',
      '复刻助手',
      '带货助手',
      '从零开始'
    ])
    // Each role wears its own face; 「从零开始」 has none.
    expect(dialog().querySelectorAll('[data-bot-template] [data-apex-avatar]')).toHaveLength(6)
    expect(screen.queryByLabelText('叫它什么')).toBeNull()
    expect(within(dialog()).queryByRole('button', { name: '建好了' })).toBeNull()
    expect(createBot).not.toHaveBeenCalled()
  })

  it('fills in a picked role’s name and look, which can still be changed, and creates with the role', async () => {
    const props = sheet()

    pick('script')

    expect(picker()).toBeNull()
    expect(roleLine()?.dataset.botTemplateLine).toBe('script')
    expect(roleLine()?.textContent).toBe('角色：口播稿助手换一个')
    expect(nameField().value).toBe('口播稿助手')
    expect(pressed('data-bot-shape')).toBe('squircle')
    expect(pressed('data-bot-color')).toBe('blue')
    // Nothing is made by picking.
    expect(createBot).not.toHaveBeenCalled()

    fireEvent.change(nameField(), { target: { value: '稿子' } })
    fireEvent.click(dialog().querySelector('[data-bot-color="rose"]')!)
    fireEvent.click(within(dialog()).getByRole('button', { name: '建好了' }))

    await waitFor(() => expect(props.onCreated).toHaveBeenCalledWith('apex-bot-3'))
    expect(vi.mocked(createBot).mock.calls).toEqual([
      [
        { color: 'rose', name: '稿子', shape: 'squircle' },
        { count: 2, max: 5 },
        {
          answers: { platform: 'same', role: 'other', roleOther: '写口播稿和视频脚本' },
          locale: 'zh',
          template: 'script'
        }
      ]
    ])
  })

  it('words the role in the language the app is in', async () => {
    sheet({ kind: 'new' }, { locale: 'en' })

    pick('review')
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Review')
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Create' }))

    await waitFor(() => expect(createBot).toHaveBeenCalled())
    expect(vi.mocked(createBot).mock.calls[0][2]).toEqual({
      answers: { platform: 'same', role: 'other', roleOther: 'reviewing the numbers' },
      locale: 'en',
      template: 'review'
    })
  })

  it('starts the name on a free one when an assistant already has the role’s name', () => {
    sheet({ kind: 'new' }, { taken: ['APEX', '选题助手'] })

    pick('topics')

    expect(nameField().value).toBe('选题助手 2')
    expect(within(dialog()).getByRole('button', { name: '建好了' }).hasAttribute('disabled')).toBe(false)
  })

  it('「换一个」 goes back to the roles, and 「从零开始」 is the sheet as it always was', async () => {
    const props = sheet()

    pick('editing')
    fireEvent.click(within(roleLine()!).getByRole('button', { name: '换一个' }))
    expect(picker()).not.toBeNull()

    pick('scratch')
    expect(roleLine()?.dataset.botTemplateLine).toBe('scratch')
    expect(roleLine()?.textContent).toBe('从零开始换一个')
    // The picked role's name and look do not stay behind.
    expect(nameField().value).toBe('')
    expect(pressed('data-bot-shape')).toBe('squircle')
    expect(pressed('data-bot-color')).toBe('blue')
    expect(within(dialog()).getByRole('button', { name: '建好了' }).hasAttribute('disabled')).toBe(true)

    fireEvent.change(nameField(), { target: { value: '小红书文案' } })
    fireEvent.click(within(dialog()).getByRole('button', { name: '建好了' }))

    await waitFor(() => expect(props.onCreated).toHaveBeenCalledWith('apex-bot-3'))
    // Two arguments, not three with an empty one: the call the sheet made before there were roles.
    expect(vi.mocked(createBot).mock.calls).toEqual([
      [{ color: 'blue', name: '小红书文案', shape: 'squircle' }, { count: 2, max: 5 }]
    ])
  })

  it('「取消」 on the roles closes the sheet and makes nothing', () => {
    const props = sheet()

    fireEvent.click(within(picker()!).getByRole('button', { name: '取消' }))

    expect(props.onClose).toHaveBeenCalledTimes(1)
    expect(createBot).not.toHaveBeenCalled()
  })

  it('an edit never shows roles', async () => {
    const stored = { color: 'rose', created: 1_761_541_200_000, name: '小红书文案', shape: 'hexagon' }

    vi.mocked(readBotMeta).mockResolvedValue({ meta: stored, revision: 2 })
    sheet({ bot: namedBot({ name: 'apex-bot-2', ui_meta: { apex: stored } }), kind: 'edit' })

    await waitFor(() => expect(nameField().value).toBe('小红书文案'))
    expect(picker()).toBeNull()
    expect(roleLine()).toBeNull()
  })
})

describe('the new-assistant sheet with ready-made roles off', () => {
  it('has no roles and no role line, and creates with the look alone', async () => {
    resetBotTemplatesForTest()

    const props = sheet()

    expect(picker()).toBeNull()
    expect(roleLine()).toBeNull()
    fireEvent.change(nameField(), { target: { value: '剪辑助手' } })
    fireEvent.click(within(dialog()).getByRole('button', { name: '建好了' }))

    await waitFor(() => expect(props.onCreated).toHaveBeenCalledWith('apex-bot-3'))
    expect(vi.mocked(createBot).mock.calls).toEqual([
      [{ color: 'blue', name: '剪辑助手', shape: 'squircle' }, { count: 2, max: 5 }]
    ])
  })
})
