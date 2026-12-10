import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { $productSettingsViews } from '@/app/settings/product-settings'
import { $sidebarRowMeta, type SidebarRowMeta } from '@/store/layout'
import { $productBorrowed, setProductBorrowedForTest } from '@/store/product-borrowed'
import { $reasoningCollapsedByDefault, setReasoningCollapsedByDefault } from '@/store/reasoning-disclosure'
import { $shownSidebarRowMeta } from '@/store/shown-row-meta'
import { setSingleThreadFlagForTest } from '@/store/single-thread'
import { $statusbarVisible } from '@/store/statusbar-prefs'
import { $toolViewMode, setToolViewMode } from '@/store/tool-view'

import { $productFold } from './product-fold'
import {
  $developerViewEntry,
  $developerViewRevealed,
  $heldContributions,
  $thoughtsHidden,
  CONTROL_PALETTE_ROW_PREFIXES,
  CONTROL_PALETTE_ROWS,
  CONTROL_SHORTCUTS,
  DEVELOPER_VIEW,
  endSessionReveal,
  type LayoutContext,
  OWN,
  pageClosed,
  type PolicyLayers,
  productPolicySnapshot,
  resolvePolicy,
  revealDeveloperViewForSession
} from './product-policy'

/**
 * hc-1349: one table decides what single-thread product mode shows, with one
 * precedence: this session's reveal ?? product mode's policy ?? the user's own.
 * table.json is the pin for what product mode shows; census.json
 * (product-policy-census.test.tsx) proves the four modules that read it decide
 * what they decided before it existed.
 */

const LAYOUT_KEYS = ['flipped', 'rightOpen', 'statusbarShown', 'terminalShown', 'logsShown'] as const

const everyLayout = (): LayoutContext[] =>
  Array.from(
    { length: 1 << LAYOUT_KEYS.length },
    (_, bits) =>
      Object.fromEntries(LAYOUT_KEYS.map((key, i) => [key, Boolean(bits & (1 << i))])) as unknown as LayoutContext
  )

const layoutName = (layout: LayoutContext) => LAYOUT_KEYS.filter(key => layout[key]).join('+') || 'resting'

const RESTING: LayoutContext = everyLayout()[0]

const LAYERS: Record<string, PolicyLayers> = {
  developer: { borrowed: false, productMode: false, reveals: {} },
  'developer-borrowed': { borrowed: true, productMode: false, reveals: {} },
  product: { borrowed: false, productMode: true, reveals: {} },
  'product-borrowed': { borrowed: true, productMode: true, reveals: {} },
  'product-developer-view': {
    borrowed: false,
    productMode: true,
    reveals: Object.fromEntries(DEVELOPER_VIEW.map(key => [key, OWN[key]]))
  }
}

function tableGolden() {
  const modes = Object.fromEntries(
    Object.entries(LAYERS).map(([name, layers]) => {
      const {
        controls: _controls,
        settingsViews: _views,
        ...plain
      } = productPolicySnapshot(layers, {
        controls: RESTING,
        settingsViews: { modelChoiceHidden: true }
      })

      return [
        name,
        {
          ...plain,
          controls: Object.fromEntries(
            everyLayout().map(layout => [layoutName(layout), resolvePolicy('controls', layers, layout)])
          ),
          settingsViews: {
            'apex-account': resolvePolicy('settingsViews', layers, { modelChoiceHidden: true }),
            'own-key': resolvePolicy('settingsViews', layers, { modelChoiceHidden: false })
          }
        }
      ]
    })
  )

  return {
    controlPaletteRowPrefixes: CONTROL_PALETTE_ROW_PREFIXES,
    controlPaletteRows: CONTROL_PALETTE_ROWS,
    controlShortcuts: CONTROL_SHORTCUTS,
    developerView: DEVELOPER_VIEW,
    modes
  }
}

const ROUND_TRIP_META: SidebarRowMeta[] = ['cost', 'tokens', 'pr']

function setMode(mode: 'developer' | 'product' | 'switch-off') {
  setToolViewMode(mode === 'developer' ? 'technical' : 'product')
  setSingleThreadFlagForTest(mode !== 'switch-off')
}

/** Who owns setItem here: Storage.prototype in jsdom, a plain object under Node 26's vitest setup. */
const storageOwner = () => (localStorage instanceof Storage ? Storage.prototype : localStorage)

beforeEach(() => {
  setProductBorrowedForTest(false)
  setMode('switch-off')
  endSessionReveal()
})

afterEach(() => {
  vi.restoreAllMocks()
  setProductBorrowedForTest(false)
  setMode('switch-off')
  endSessionReveal()
  $sidebarRowMeta.set(['preview', 'updated'])
  setReasoningCollapsedByDefault(true)
  $statusbarVisible.set(true)
})

describe('the policy table', () => {
  it('is the one pin for what product mode shows, ours and borrowed, for every context', async () => {
    await expect(`${JSON.stringify(tableGolden(), null, 2)}\n`).toMatchFileSnapshot(
      '../../__identity__/product-policy/table.json'
    )
  })

  it('applies only in product mode: developer mode and the switch off are the user’s own, borrowed or not', () => {
    for (const layers of [LAYERS.developer, LAYERS['developer-borrowed']]) {
      expect(productPolicySnapshot(layers, { controls: RESTING, settingsViews: { modelChoiceHidden: true } })).toEqual(
        OWN
      )
    }
  })

  it.each([
    ['closedPages', []],
    ['settingsViews', null]
  ] as const)('a session reveal of %s outranks the policy', (key, revealed) => {
    const layers: PolicyLayers = { borrowed: false, productMode: true, reveals: { [key]: revealed } }

    expect(
      key === 'settingsViews' ? resolvePolicy(key, layers, { modelChoiceHidden: true }) : resolvePolicy(key, layers)
    ).toEqual(revealed)
    expect(
      key === 'settingsViews'
        ? resolvePolicy(key, { ...layers, reveals: {} }, { modelChoiceHidden: true })
        : resolvePolicy(key, { ...layers, reveals: {} })
    ).not.toEqual(revealed)
  })

  it('borrows only the three entries it names, and only while the switch is on', () => {
    const ours = productPolicySnapshot(LAYERS.product, {
      controls: RESTING,
      settingsViews: { modelChoiceHidden: true }
    })

    const borrowed = productPolicySnapshot(LAYERS['product-borrowed'], {
      controls: RESTING,
      settingsViews: { modelChoiceHidden: true }
    })

    const changed = (Object.keys(ours) as (keyof typeof ours)[]).filter(
      key => JSON.stringify(ours[key]) !== JSON.stringify(borrowed[key])
    )

    expect(changed.sort()).toEqual(['developerViewEntry', 'sidebarRowMeta', 'thoughts'])
    expect([ours.thoughts, borrowed.thoughts]).toEqual(['hidden', 'folded'])
  })
})

describe('the user’s own survives developer mode → product mode → developer mode', () => {
  it('shows the user’s own session-row details in product mode while the borrowed switch is off', () => {
    $sidebarRowMeta.set(ROUND_TRIP_META)
    setMode('product')

    expect($shownSidebarRowMeta.get()).toEqual(ROUND_TRIP_META)

    setProductBorrowedForTest(true)

    expect($shownSidebarRowMeta.get()).toEqual(['preview', 'updated'])
  })

  it('keeps every preference the user set, and product mode writes none of them', () => {
    setMode('developer')
    $sidebarRowMeta.set(ROUND_TRIP_META)
    setReasoningCollapsedByDefault(false)
    $statusbarVisible.set(false)

    const storedMeta = localStorage.getItem('hermes.desktop.sidebarRowMeta')
    const setItem = vi.spyOn(storageOwner(), 'setItem')

    setProductBorrowedForTest(true)
    setItem.mockClear()

    // The user turns 开发者模式 off…
    setToolViewMode('product')
    // Product mode shows its own (the borrowed rows' preview and time)…
    expect($shownSidebarRowMeta.get()).toEqual(['preview', 'updated'])
    expect($thoughtsHidden.get()).toBe(false)
    expect($productFold.get().devCommands).toBe(true)
    // …while the user's own stays as they left it.
    expect($sidebarRowMeta.get()).toEqual(ROUND_TRIP_META)
    expect($reasoningCollapsedByDefault.get()).toBe(false)
    expect($statusbarVisible.get()).toBe(false)

    revealDeveloperViewForSession()
    endSessionReveal()
    // …and back on.
    setToolViewMode('technical')

    expect($shownSidebarRowMeta.get()).toEqual(ROUND_TRIP_META)
    expect($productFold.get().devCommands).toBe(false)
    expect($reasoningCollapsedByDefault.get()).toBe(false)
    expect($statusbarVisible.get()).toBe(false)

    // The only writes on the way were 开发者模式's own switch.
    const keys = new Set(setItem.mock.calls.map(([key]) => key))

    expect([...keys]).toEqual(['hermes.desktop.toolView.technical'])
    expect(storedMeta).toContain('tokens')
    expect(localStorage.getItem('hermes.desktop.sidebarRowMeta')).toBe(storedMeta)
  })
})

describe('「临时看开发者视图」: the session layer', () => {
  it('opens the developer pages, Settings tabs and controls in this window, and nothing that changes a send', () => {
    setMode('product')
    expect(pageClosed('skills')).toBe(true)
    expect($productSettingsViews.get()).not.toBeNull()

    const setItem = vi.spyOn(storageOwner(), 'setItem')

    revealDeveloperViewForSession()

    expect($developerViewRevealed.get()).toBe(true)
    expect(pageClosed('skills')).toBe(false)
    expect(pageClosed('workflows')).toBe(false)
    expect($productSettingsViews.get()).toBeNull()
    expect(Object.values($productFold.get()).some(Boolean)).toBe(false)
    // Bot Mode's @ middleware changes what is sent: it stays held.
    expect([...$heldContributions.get()]).toContain('hermes-bots:mention-middleware')
    // Still product mode: nothing stored, and 开发者模式 (which tells the engine, hc-1131) never moved.
    expect($toolViewMode.get()).toBe('product')
    expect(setItem).not.toHaveBeenCalled()

    endSessionReveal()

    expect(pageClosed('skills')).toBe(true)
    expect($productSettingsViews.get()).not.toBeNull()
  })

  it('ends when the mode changes, so developer mode and back is the resting state again', () => {
    setMode('product')
    revealDeveloperViewForSession()
    setMode('developer')

    expect($developerViewRevealed.get()).toBe(false)

    setMode('product')

    expect(pageClosed('skills')).toBe(true)
    expect($productFold.get().devCommands).toBe(true)
  })

  it('lives in this window’s memory only: a fresh window starts at the policy', async () => {
    setMode('product')
    revealDeveloperViewForSession()
    vi.resetModules()

    const fresh = await import('./product-policy')

    expect(fresh.$developerViewRevealed.get()).toBe(false)
  })

  it('offers its ⌘K row only in product mode with the borrowed defaults on', () => {
    const seen: Record<string, boolean> = {}

    for (const mode of ['switch-off', 'developer', 'product'] as const) {
      for (const borrowed of [false, true]) {
        setProductBorrowedForTest(borrowed)
        setMode(mode)
        seen[`${mode}${borrowed ? '+borrowed' : ''}`] = $developerViewEntry.get()
      }
    }

    expect(seen).toEqual({
      developer: false,
      'developer+borrowed': false,
      product: false,
      'product+borrowed': true,
      'switch-off': false,
      'switch-off+borrowed': false
    })
    expect($productBorrowed.get()).toBe(true)
  })
})
