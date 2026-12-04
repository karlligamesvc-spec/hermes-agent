import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { I18nProvider } from '@/i18n'
import { $authState } from '@/store/auth'
import { $quickEntry, QUICK_ENTRY_DEFAULT_SHORTCUT, type QuickEntryStatus } from '@/store/quick-entry'
import { setSingleThreadFlagForTest } from '@/store/single-thread'
import { setToolViewMode } from '@/store/tool-view'

import type { SettingsView as SettingsViewType } from './index'

/**
 * hc-1319: where Settings shows 快速输入 (the global-shortcut switch, its chord
 * and the line under the chord). Product mode folds 高级, the only page that
 * had it, so 外观 shows it there; developer mode and the switch off keep it in
 * 高级 and leave 外观 as it was. The real SettingsView, 外观 page, 高级 page
 * and Quick Entry rows render here; the shell's Quick Entry bridge is the stub.
 */

vi.mock('@/hermes', async importActual => ({
  ...(await importActual<Record<string, unknown>>()),
  getElevenLabsVoices: vi.fn(async () => ({ available: false })),
  getHermesConfigRecord: vi.fn(async () => ({ display: { resume_last_session: true } })),
  getHermesConfigSchema: vi.fn(async () => ({ fields: {} }))
}))

// The pages this does not look at, as one-line markers (settings-fold-identity.test.tsx does the same).
vi.mock('./about-settings', () => ({ AboutSettings: () => <div>about-view</div> }))
vi.mock('./gateway-settings', () => ({ GatewaySettings: () => <div>gateway-view</div> }))
vi.mock('./keybind-settings', () => ({ KeybindSettings: () => <div>keybind-view</div> }))
vi.mock('./keys-settings', () => ({ KEYS_VIEWS: ['tools', 'settings'], KeysSettings: () => <div>keys-view</div> }))
vi.mock('./notifications-settings', () => ({ NotificationsSettings: () => <div>notifications-view</div> }))
vi.mock('./personalization-settings', () => ({ PersonalizationSettings: () => <div>personalization-view</div> }))
vi.mock('./pet-settings', () => ({ PetSettings: () => <div>pet-view</div> }))
vi.mock('./providers-settings', () => ({
  PROVIDER_VIEWS: ['accounts', 'keys', 'custom-endpoints'],
  ProvidersSettings: () => <div>providers-view</div>
}))
vi.mock('./sessions-settings', () => ({ SessionsSettings: () => <div>sessions-view</div> }))
vi.mock('./vault-settings', () => ({ vaultOwnerKey: () => 'owner', VaultSettings: () => <div>vault-view</div> }))

type Mode = 'developer' | 'product' | 'switch-off'

const SWITCH = '快速输入'
const CHORD = '快速输入快捷键'
const PRODUCT_INTRO = '在任何界面按快捷键，随手把一句话发给助手，回复会出现在你们的对话里。'
// Rows each page always shows, so a page that shows no 快速输入 is known to have rendered.
// (高级 is a developer page, and zh has no words of its own for this row.)
const APPEARANCE_ROW = '开发者模式'
const ADVANCED_ROW = 'Keep computer awake'

const signedOut = $authState.get()

// The settings module graph is large; load it once, outside the per-test budget (config-settings.test.tsx does too).
let SettingsView: typeof SettingsViewType

beforeAll(async () => {
  ;({ SettingsView } = await import('./index'))
}, 60_000)

function setMode(mode: Mode): void {
  // Tool view first: switch-on-then-developer would pass through product mode on the way.
  setToolViewMode(mode === 'developer' ? 'technical' : 'product')
  setSingleThreadFlagForTest(mode !== 'switch-off')
}

/** The shell's Quick Entry bridge, as main answers it: `status` until a write, then the write applied. */
function installBridge(status: Partial<QuickEntryStatus> = {}) {
  const current: QuickEntryStatus = {
    enabled: false,
    error: null,
    registered: false,
    shortcut: QUICK_ENTRY_DEFAULT_SHORTCUT,
    ...status
  }

  const quickEntry = {
    getSettings: vi.fn(async () => current),
    setSettings: vi.fn(async (patch: { enabled?: boolean; shortcut?: string }) => ({
      ...current,
      ...patch,
      registered: patch.enabled ?? current.enabled
    }))
  }

  ;(window as unknown as { hermesDesktop?: unknown }).hermesDesktop = { quickEntry }

  return quickEntry
}

function renderSettings(tab: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/settings?tab=${tab}`]}>
        <I18nProvider configClient={null} initialLocale="zh">
          <SettingsView onClose={() => undefined} />
        </I18nProvider>
      </MemoryRouter>
    </QueryClientProvider>
  )
}

afterEach(() => {
  cleanup()
  setMode('switch-off')
  $authState.set(signedOut)
  $quickEntry.set({ enabled: false, error: null, registered: null, shortcut: QUICK_ENTRY_DEFAULT_SHORTCUT })
  delete (window as unknown as { hermesDesktop?: unknown }).hermesDesktop
})

describe('which Settings page shows 快速输入', () => {
  it.each<{ landmark: string; mode: Mode; product: boolean; rows: number; tab: string }>([
    { landmark: APPEARANCE_ROW, mode: 'product', product: true, rows: 1, tab: 'config:appearance' },
    // 高级 is folded: the tab lands on 个性化, and nowhere else shows the rows.
    { landmark: 'personalization-view', mode: 'product', product: false, rows: 0, tab: 'config:advanced' },
    { landmark: APPEARANCE_ROW, mode: 'developer', product: false, rows: 0, tab: 'config:appearance' },
    { landmark: ADVANCED_ROW, mode: 'developer', product: false, rows: 1, tab: 'config:advanced' },
    { landmark: APPEARANCE_ROW, mode: 'switch-off', product: false, rows: 0, tab: 'config:appearance' },
    { landmark: ADVANCED_ROW, mode: 'switch-off', product: false, rows: 1, tab: 'config:advanced' }
  ])('$mode, $tab: $rows', async ({ landmark, mode, product, rows, tab }) => {
    setMode(mode)
    installBridge()
    renderSettings(tab)

    // The page has rendered (the check below is not looking at a skeleton).
    expect(await screen.findByText(landmark)).toBeTruthy()

    expect(screen.queryAllByRole('switch', { name: SWITCH })).toHaveLength(rows)
    expect(screen.queryAllByRole('textbox', { name: CHORD })).toHaveLength(rows)
    // The heading and the line above the rows are product mode's alone.
    expect(Boolean(screen.queryByText(PRODUCT_INTRO))).toBe(product)
  })
})

describe('product mode: 外观 › 快速输入', () => {
  it('starts off, and its switch saves through the shell', async () => {
    setMode('product')
    const bridge = installBridge()
    renderSettings('config:appearance')

    const toggle = await screen.findByRole('switch', { name: SWITCH })

    await waitFor(() => expect(bridge.getSettings).toHaveBeenCalledTimes(1))
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    // Off: the chord waits for the switch.
    expect((screen.getByRole('textbox', { name: CHORD }) as HTMLInputElement).disabled).toBe(true)

    fireEvent.click(toggle)

    await waitFor(() => expect(bridge.setSettings).toHaveBeenCalledWith({ enabled: true }))
    await waitFor(() => expect($quickEntry.get()).toMatchObject({ enabled: true, registered: true }))
    expect(screen.getByRole('switch', { name: SWITCH }).getAttribute('aria-checked')).toBe('true')
    expect(screen.getByText('快捷键已生效。')).toBeTruthy()
  })

  it('commits a new chord through the shell', async () => {
    setMode('product')
    const bridge = installBridge({ enabled: true, registered: true })
    renderSettings('config:appearance')

    const field = (await screen.findByRole('textbox', { name: CHORD })) as HTMLInputElement

    await waitFor(() => expect(field.disabled).toBe(false))
    fireEvent.change(field, { target: { value: 'Alt+Space' } })
    fireEvent.blur(field)

    await waitFor(() => expect(bridge.setSettings).toHaveBeenCalledWith({ shortcut: 'Alt+Space' }))
  })

  it.each<{ error: QuickEntryStatus['error']; line: string }>([
    { error: 'taken', line: '这个快捷键已被别的应用占用，请换一个。' },
    { error: 'invalid', line: '快捷键格式不对，至少要带一个修饰键。' }
  ])('says so under the chord when it is $error', async ({ error, line }) => {
    setMode('product')
    installBridge({ enabled: true, error, registered: false })
    renderSettings('config:appearance')

    expect(await screen.findByText(line)).toBeTruthy()
    expect(screen.getByText(PRODUCT_INTRO)).toBeTruthy()
  })

  it('shows no 快速输入 heading where the shell has no Quick Entry', async () => {
    setMode('product')
    renderSettings('config:appearance')

    expect(await screen.findByText(APPEARANCE_ROW)).toBeTruthy()
    expect(screen.queryByText(PRODUCT_INTRO)).toBeNull()
    expect(screen.queryByText(SWITCH)).toBeNull()
  })
})
