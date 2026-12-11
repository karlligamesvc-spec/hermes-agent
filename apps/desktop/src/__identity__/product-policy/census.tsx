/**
 * hc-1349: what single-thread product mode decides, read off the modules that
 * act on it, for every input they read.
 *
 * Recorded on fork main before the policy table existed (census.json), from
 * the four modules that each held their own lists then: product-fold.ts (the
 * developer controls, their shortcuts and ⌘K rows), product-mode-gate.ts (the
 * plugin contributions held back), product-settings.ts (the Settings tabs
 * kept) and product-route-gate.tsx with its twin in use-overlay-routing.ts (the
 * developer pages and overlays). With the table in place, nothing revealed and
 * its borrowed defaults off, every value here must come out the same.
 *
 * Uses only APIs fork main already had, so the same file records on main and
 * replays on the branch. The test file swaps the fold's layout inputs for
 * plain atoms (product-policy-census.test.tsx) so every combination is
 * reachable without building layout trees.
 */

import { renderHook } from '@testing-library/react'
import { atom, type WritableAtom } from 'nanostores'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router'

import { SECTIONS } from '@/app/settings/constants'
import {
  $productSettingsViews,
  railEntryFor,
  settingsModelPageIsAccounts,
  settingsRowFolded,
  settingsTabFolded
} from '@/app/settings/product-settings'
import { useOverlayRouting } from '@/app/shell/hooks/use-overlay-routing'
import { $productFold, titlebarClusterCounts, withFoldedShortcuts, withoutFoldedRows } from '@/app/shell/product-fold'
import { useRunDrawerHome } from '@/app/single-thread/product-route-gate'
import { pluginPaneVisibility, PRODUCT_MODE_HIDDEN, registerPluginContributions } from '@/contrib/product-mode-gate'
import { registry } from '@/contrib/registry'
import { KEYBIND_ACTION_IDS } from '@/lib/keybinds/actions'
import { setSingleThreadFlagForTest } from '@/store/single-thread'
import { $statusbarVisible } from '@/store/statusbar-prefs'
import { setToolViewMode } from '@/store/tool-view'

/** The layout inputs the fold reads, as the test file hands them over. */
export interface CensusInputs {
  fileBrowserOpen: WritableAtom<boolean>
  logsShown: WritableAtom<boolean>
  modelChoiceHidden: WritableAtom<boolean>
  panesFlipped: WritableAtom<boolean>
  terminalShown: WritableAtom<boolean>
}

/** The modes: the switch off (both tool views), developer mode, product mode. */
export const CENSUS_MODES = {
  'switch-off': { singleThread: false, toolView: 'product' },
  'switch-off-technical': { singleThread: false, toolView: 'technical' },
  developer: { singleThread: true, toolView: 'technical' },
  product: { singleThread: true, toolView: 'product' }
} as const

export type CensusMode = keyof typeof CENSUS_MODES

const LAYOUT_KEYS = ['flipped', 'rightOpen', 'statusbarShown', 'terminalShown', 'logsShown'] as const

type Layout = Record<(typeof LAYOUT_KEYS)[number], boolean>

function everyLayout(): Layout[] {
  return Array.from(
    { length: 1 << LAYOUT_KEYS.length },
    (_, bits) => Object.fromEntries(LAYOUT_KEYS.map((key, index) => [key, Boolean(bits & (1 << index))])) as Layout
  )
}

const layoutName = (layout: Layout) => LAYOUT_KEYS.filter(key => layout[key]).join('+') || 'resting'

export function setCensusMode(mode: CensusMode): void {
  const { singleThread, toolView } = CENSUS_MODES[mode]

  setToolViewMode(toolView)
  setSingleThreadFlagForTest(singleThread)
}

/** Every Settings tab the overlay knows, plus a field link into each config section. */
function settingsTabs(): string[] {
  const config = SECTIONS.flatMap(section => [
    `config:${section.id}`,
    ...(section.keys.length ? [`config:${section.id}&field=${section.keys[0]}`] : [])
  ])

  return [
    ...config,
    'about',
    'account',
    'activity',
    'billing',
    'connections',
    'gateway',
    'im',
    'keybinds',
    'keys',
    'keys&kview=tools',
    'notifications',
    'plans',
    'providers',
    'sessions',
    'usage',
    'vault'
  ]
}

/** ⌘K row ids: every kind the fold names, every settings row kind, and rows it must leave alone. */
function paletteRows(): string[] {
  const settings = settingsTabs().flatMap(tab =>
    tab.includes('&') ? [] : [`set-${tab.replace(/^config:/, 'config-')}`, `sp-${tab.replace(/^config:/, 'config-')}`]
  )

  const fields = SECTIONS.flatMap(section =>
    section.keys.slice(0, 2).flatMap(key => [`field-${key}`, `sp-config-field:${key}`])
  )

  return [
    'core:keybinds.panel',
    'core:layout.editMode',
    'core:layout.reset',
    'core:logs.toggle',
    'core:plugins.reload',
    'core:profile.export',
    'core:profile.import',
    'core:session.yolo',
    'core:view.showTerminal',
    'core:view.toggleStatusbar',
    'core:view.toggleTabStrip',
    'core:strip-tab.sessions',
    'core:settings.open',
    'core:updates.check',
    'cap-mcp',
    'cap-plugins',
    'cap-skills',
    'cap-toolsets',
    'cc-restart-gateway',
    'cc-sessions',
    'cc-system',
    'cc-usage',
    'nav-agents',
    'nav-artifacts',
    'nav-cron',
    'nav-messaging',
    'nav-profiles',
    'nav-settings',
    'nav-skills',
    'nav-starmap',
    'session-import',
    'project-new',
    'project-abc',
    'open-folder-/Users/x',
    'mcp-server-a',
    'sp-plugin:kanban',
    'sp-credential:OPENAI_API_KEY',
    'sp-setting:theme',
    'archived-session-1',
    'theme-nous',
    'session-123',
    ...settings,
    ...fields
  ]
}

/** Every rebindable action, plus the layout editor's chord, which the controller contributes. */
const SHORTCUT_IDS = [...new Set([...KEYBIND_ACTION_IDS, 'layout.editMode'])]

function foldEntry() {
  const handlers = Object.fromEntries(SHORTCUT_IDS.map(id => [id, () => ran.add(id)]))
  const ran = new Set<string>()

  for (const run of Object.values(withFoldedShortcuts(handlers))) {
    run()
  }

  const rows = paletteRows()

  const kept = new Set(
    withoutFoldedRows([{ items: rows.map(id => ({ id })) }]).flatMap(group => group.items.map(item => item.id))
  )

  const fold = $productFold.get()

  return {
    clusterCounts: {
      left: titlebarClusterCounts('left', 0, fold),
      leftWithExtras: titlebarClusterCounts('left', 2, fold),
      right: titlebarClusterCounts('right', 0, fold)
    },
    fold,
    foldedRows: rows.filter(id => !kept.has(id)),
    inertShortcuts: SHORTCUT_IDS.filter(id => !ran.has(id))
  }
}

function settingsEntry() {
  const views = $productSettingsViews.get()

  return {
    foldedRows: paletteRows().filter(id => settingsRowFolded(id)),
    foldedTabs: settingsTabs().filter(tab => settingsTabFolded(tab)),
    modelPageIsAccounts: settingsModelPageIsAccounts(),
    railEntries: views ? Object.fromEntries(views.map(view => [view, railEntryFor(view, views)])) : null,
    views
  }
}

const CENSUS_AREA = 'hc-1349-census'

function pluginEntry() {
  const ids = [...PRODUCT_MODE_HIDDEN, 'hermes-bots:sessions', 'kanban:pane']
  const dispose = registerPluginContributions(ids.map(id => ({ area: CENSUS_AREA, id })))
  const registered = registry.getArea(CENSUS_AREA).map(contribution => contribution.id)

  dispose()

  return {
    hidden: [...PRODUCT_MODE_HIDDEN],
    paneOnScreen: Object.fromEntries(
      ['hermes-bots:pane', 'kanban:pane'].map(id => [id, pluginPaneVisibility(id, atom(true)).get()])
    ),
    registered
  }
}

const OVERLAY_PATHS = [
  '/agents',
  '/starmap',
  '/profiles',
  '/session-import',
  '/webhooks',
  '/settings',
  '/command-center',
  '/'
]

function routeEntry() {
  const overlays = Object.fromEntries(
    OVERLAY_PATHS.map(path => {
      const wrapper = ({ children }: { children: ReactNode }) => (
        <MemoryRouter initialEntries={[path]}>{children}</MemoryRouter>
      )

      const { result, unmount } = renderHook(() => useOverlayRouting(), { wrapper })
      const { agentsOpen, profilesOpen, sessionImportOpen, settingsOpen, starmapOpen, webhooksOpen } = result.current

      unmount()

      return [path, { agentsOpen, profilesOpen, sessionImportOpen, settingsOpen, starmapOpen, webhooksOpen }]
    })
  )

  const { result, unmount } = renderHook(() => useRunDrawerHome())
  const runDrawerHome = result.current

  unmount()

  return { overlays, runDrawerHome }
}

/** The whole census: per mode, the fold under every layout, Settings under each account kind, plugins and pages. */
export function productModeCensus(inputs: CensusInputs) {
  const census: Record<string, unknown> = {}

  for (const mode of Object.keys(CENSUS_MODES) as CensusMode[]) {
    setCensusMode(mode)
    inputs.modelChoiceHidden.set(true)

    const fold = Object.fromEntries(
      everyLayout().map(layout => {
        inputs.panesFlipped.set(layout.flipped)
        inputs.fileBrowserOpen.set(layout.rightOpen)
        $statusbarVisible.set(layout.statusbarShown)
        inputs.terminalShown.set(layout.terminalShown)
        inputs.logsShown.set(layout.logsShown)

        return [layoutName(layout), foldEntry()]
      })
    )

    inputs.panesFlipped.set(false)
    inputs.fileBrowserOpen.set(false)
    $statusbarVisible.set(true)
    inputs.terminalShown.set(false)
    inputs.logsShown.set(false)

    const settings = Object.fromEntries(
      [true, false].map(hidden => {
        inputs.modelChoiceHidden.set(hidden)

        return [hidden ? 'apex-account' : 'own-key', settingsEntry()]
      })
    )

    inputs.modelChoiceHidden.set(true)
    census[mode] = { fold, plugins: pluginEntry(), routes: routeEntry(), settings }
  }

  return census
}
