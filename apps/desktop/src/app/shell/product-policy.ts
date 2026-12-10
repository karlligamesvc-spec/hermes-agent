/**
 * hc-1349: the one table that decides what single-thread product mode shows.
 *
 * Product mode (hc-1014's switch on, 开发者模式 off) used to be decided by four
 * modules, each with its own lists: product-fold.ts (the developer controls,
 * their shortcuts and ⌘K rows), product-mode-gate.ts (the plugin
 * contributions held back), product-settings.ts (the Settings tabs kept) and
 * product-route-gate.tsx with use-overlay-routing.ts (the pages and overlays
 * closed). They now read `PRODUCT_POLICY` below, and so does hc-1324's
 * `/journey` fold (lib/desktop-slash-commands.ts, by the page it opens); the
 * tests pin this table (product-policy.test.ts) instead of each module's lists.
 *
 * The idea is upstream v1's Simple layout (apps/desktop/src/store/interface-mode.ts),
 * borrowed as an idea only: none of its shell, navigation or sidebar groups.
 * Three layers, one precedence:
 *
 *   shown(key) = this session's reveal ?? product mode's policy ?? the user's own
 *
 * - The user's own (`OWN`) is what developer mode and the switch off show:
 *   every control, page, tab and plugin contribution, and the user's own
 *   display preferences (null = read theirs). Product mode never writes it, so
 *   switching to developer mode and back loses nothing the user set.
 * - The policy (`PRODUCT_POLICY`) applies in product mode only. An entry may
 *   look at the user's own arrangement (`PolicyContexts`): a control the user
 *   already brought out keeps its way back until it is put away (0.17.66
 *   showed all of them, so a saved layout may be off the product default).
 * - The session layer (`revealDeveloperViewForSession`) lives in this window's
 *   memory only: nothing is stored, a restart or a switch to developer mode and
 *   back returns to the policy, and the engine is never told (the 开发者模式
 *   marker, hc-1131, follows the stored switch alone). It is for a support call
 *   that needs the user to look at a developer page or Settings tab for a moment.
 *
 * Mode changes what is shown, never what APEX can do: no tool, permission,
 * prompt rule or send path reads this table, and the session layer opens only
 * display (`DEVELOPER_VIEW`), never the plugin contributions, whose @ middleware
 * changes what is sent.
 */

import { useStore } from '@nanostores/react'
import { atom, computed, type ReadableAtom } from 'nanostores'

import type { SettingsView } from '@/app/settings/types'
import type { SidebarRowMeta } from '@/store/layout'
import { $productBorrowed } from '@/store/product-borrowed'
import { $singleThreadMode } from '@/store/single-thread'

/** The developer controls product-fold.ts folds; true = folded (off screen, shortcut inert, ⌘K rows gone). */
export interface FoldControls {
  devCommands: boolean
  flip: boolean
  hud: boolean
  layout: boolean
  logs: boolean
  rightEdge: boolean
  statusbar: boolean
  terminal: boolean
}

export type FoldControl = keyof FoldControls

/** The pages and overlays product-route-gate.tsx can close; each gated route in surfaces.tsx names one. */
export type ProductPage =
  | 'agents'
  | 'analysis'
  | 'deliverable-drawer'
  | 'deliverables'
  | 'messaging'
  | 'profiles'
  | 'project-drawer'
  | 'projects'
  | 'session-import'
  | 'skills'
  | 'starmap'
  | 'webhooks'
  | 'workflows'

export interface ProductPolicy {
  /** product-route-gate.tsx and use-overlay-routing.ts: pages that turn back to the conversation. */
  closedPages: readonly ProductPage[]
  /** product-fold.ts: the titlebar's and ⌘K's developer controls. */
  controls: FoldControls
  /** hc-1349: the ⌘K row that opens the developer view for this session. */
  developerViewEntry: boolean
  /** product-mode-gate.ts: scoped plugin contribution ids (`<plugin id>:<id>`) kept out of the registry. */
  heldContributions: readonly string[]
  /** product-settings.ts: the Settings tabs kept, in rail order; null = every tab, as developer mode has them. */
  settingsViews: null | readonly SettingsView[]
  /** The session rows' details; null = the user's own (the sessions list's 显示 menu). */
  sidebarRowMeta: null | readonly SidebarRowMeta[]
  /** The model's thoughts in the conversation; null = the user's own (外观 › 默认折叠推理过程). */
  thoughts: 'folded' | 'hidden' | null
}

export type PolicyKey = keyof ProductPolicy

/** The user's own arrangement the fold looks at. */
export interface LayoutContext {
  /** The sessions sit right of the chat (交换侧边栏位置 used). */
  flipped: boolean
  logsShown: boolean
  /** The right side (file tree, review, terminal) is open. */
  rightOpen: boolean
  statusbarShown: boolean
  terminalShown: boolean
}

/** Which account is signed in: an APEX account's model is the platform's (hc-1015 `$modelChoiceHidden`). */
export interface AccountContext {
  modelChoiceHidden: boolean
}

/** What each entry may look at; an entry absent here is a plain value. */
export interface PolicyContexts {
  controls: LayoutContext
  settingsViews: AccountContext
}

/** Keys whose entry is a plain value, whatever the context. */
type PlainKey = Exclude<PolicyKey, keyof PolicyContexts>

type PolicyEntry<K extends PolicyKey> = K extends keyof PolicyContexts
  ? ((context: PolicyContexts[K]) => ProductPolicy[K]) | ProductPolicy[K]
  : ProductPolicy[K]

type PolicyTable = { readonly [K in PolicyKey]: PolicyEntry<K> }

const NOTHING_FOLDED: FoldControls = {
  devCommands: false,
  flip: false,
  hud: false,
  layout: false,
  logs: false,
  rightEdge: false,
  statusbar: false,
  terminal: false
}

/** The user's own: developer mode and the switch off. Everything shows; display preferences are theirs. */
export const OWN: ProductPolicy = {
  closedPages: [],
  controls: NOTHING_FOLDED,
  developerViewEntry: false,
  heldContributions: [],
  settingsViews: null,
  sidebarRowMeta: null,
  thoughts: null
}

const COMMON_SETTINGS_VIEWS: readonly SettingsView[] = [
  'config:personalization',
  'config:memory',
  'config:voice',
  'notifications',
  'config:appearance',
  'im'
]

/**
 * hc-1109 / hc-1133 / hc-1309: an APEX account's Settings, in rail order. 模型 comes after 用量, whose rail entry
 * it lights; 套餐 has no rail entry and lights 账号 (product-settings.ts `railEntryFor`).
 */
export const ACCOUNT_SETTINGS_VIEWS: readonly SettingsView[] = [
  ...COMMON_SETTINGS_VIEWS,
  'activity',
  'usage',
  'config:model',
  'account',
  'plans',
  'about'
]

/** Someone on their own key without an account: no 助手与记录 or 账号; 模型 and 提供方 are theirs to set. */
export const OWN_KEY_SETTINGS_VIEWS: readonly SettingsView[] = [
  ...COMMON_SETTINGS_VIEWS,
  'usage',
  'config:model',
  'providers',
  'about'
]

/** Product mode. Each entry names the ticket that decided it; product-fold.ts and friends explain the why. */
const PRODUCT_POLICY: PolicyTable = {
  closedPages: [
    // hc-1070 沉浸式分析; hc-1123 项目 and 工作流, with a project's drawer.
    'analysis',
    'projects',
    'project-drawer',
    'workflows',
    // hc-1129 交付物, with a deliverable's drawer, until it has real content to show.
    'deliverables',
    'deliverable-drawer',
    // hc-1324 技能与工具, 消息平台, and the overlays 代理, 配置档案, 导入会话, 记忆图谱, Webhooks.
    'skills',
    'messaging',
    'agents',
    'profiles',
    'session-import',
    'starmap',
    'webhooks'
  ],
  // hc-1085: 布局编辑器, HUD 模式 and ⌘K's developer commands always; the others keep their way back while out.
  controls: ({ flipped, logsShown, rightOpen, statusbarShown, terminalShown }) => ({
    devCommands: true,
    flip: !flipped,
    hud: true,
    layout: true,
    logs: !logsShown,
    rightEdge: !flipped && !rightOpen,
    statusbar: statusbarShown,
    terminal: !terminalShown
  }),
  developerViewEntry: false,
  // hc-1085: Bot Mode's 「助手」 pane, its ⌘K row, and its 「@助手」 popover and send-time note.
  heldContributions: [
    'hermes-bots:pane',
    'hermes-bots:new-agent',
    'hermes-bots:mention-completions',
    'hermes-bots:mention-middleware'
  ],
  settingsViews: ({ modelChoiceHidden }) => (modelChoiceHidden ? ACCOUNT_SETTINGS_VIEWS : OWN_KEY_SETTINGS_VIEWS),
  // Product mode lists assistants, not sessions (hc-1061): no opinion, the user's own.
  sidebarRowMeta: null,
  // hc-1015 「只有问题和回复」: thoughts are not shown at all.
  thoughts: 'hidden'
}

/**
 * hc-1349: what upstream v1's Simple layout would show instead, wired and off until Kael has tried it (hard rule
 * 11; `$productBorrowed`, APEXNODES_PRODUCT_POLICY_BORROWED=1 on one install):
 * - thoughts as a folded 「想了 N 秒」 row (upstream `reasoningCollapsedByDefault`), where product mode shows none;
 * - session rows with only their preview and time (upstream `sidebarRowMeta`); product mode lists no sessions, so
 *   nothing changes on screen today;
 * - a ⌘K row that opens the developer view for this session (upstream's developer-view offer).
 * Upstream's third default, tool calls as product summaries (`toolViewMode: 'product'`), is what product mode
 * already is: 开发者模式 is exactly `toolViewMode === 'technical'`.
 */
const BORROWED: Partial<PolicyTable> = {
  developerViewEntry: true,
  sidebarRowMeta: ['preview', 'updated'],
  thoughts: 'folded'
}

/** What 「临时看开发者视图」 opens: the developer pages, Settings tabs and controls around the conversation. */
export const DEVELOPER_VIEW: readonly PolicyKey[] = ['closedPages', 'controls', 'settingsViews']

export interface PolicyLayers {
  borrowed: boolean
  productMode: boolean
  /** This window's session layer: keys revealed here, with the value shown instead of the policy's. */
  reveals: Partial<ProductPolicy>
}

/** The table's raw entry for a key in product mode, borrowed or ours. */
function productEntry<K extends PolicyKey>(key: K, borrowed: boolean): PolicyEntry<K> {
  const entry = borrowed && key in BORROWED ? BORROWED[key] : PRODUCT_POLICY[key]

  return entry as PolicyEntry<K>
}

/** shown(key) = session reveal ?? product mode's policy ?? the user's own. */
/* eslint-disable no-redeclare -- overload signatures; the rule predates TS */
export function resolvePolicy<K extends keyof PolicyContexts>(
  key: K,
  layers: PolicyLayers,
  context: PolicyContexts[K]
): ProductPolicy[K]
export function resolvePolicy<K extends PlainKey>(key: K, layers: PolicyLayers): ProductPolicy[K]

export function resolvePolicy(key: PolicyKey, layers: PolicyLayers, context?: PolicyContexts[keyof PolicyContexts]) {
  if (key in layers.reveals) {
    return layers.reveals[key]
  }

  if (!layers.productMode) {
    return OWN[key]
  }

  const entry: unknown = productEntry(key, layers.borrowed)

  return typeof entry === 'function' ? (entry as (context: unknown) => unknown)(context) : entry
}
/* eslint-enable no-redeclare */

/** The whole table as product mode shows it, for one set of contexts: what the tests pin. */
export function productPolicySnapshot(layers: PolicyLayers, contexts: PolicyContexts): ProductPolicy {
  return {
    closedPages: resolvePolicy('closedPages', layers),
    controls: resolvePolicy('controls', layers, contexts.controls),
    developerViewEntry: resolvePolicy('developerViewEntry', layers),
    heldContributions: resolvePolicy('heldContributions', layers),
    settingsViews: resolvePolicy('settingsViews', layers, contexts.settingsViews),
    sidebarRowMeta: resolvePolicy('sidebarRowMeta', layers),
    thoughts: resolvePolicy('thoughts', layers)
  }
}

const $sessionReveals = atom<Partial<ProductPolicy>>({})

// A reveal never outlives the mode it was made in: switching to developer mode and back is the resting state again.
$singleThreadMode.listen(() => $sessionReveals.set({}))

export const $policyLayers: ReadableAtom<PolicyLayers> = computed(
  [$singleThreadMode, $productBorrowed, $sessionReveals],
  (productMode, borrowed, reveals) => ({ borrowed, productMode, reveals })
)

/** Show the developer view in this window until it is put away, the window closes or the mode changes. */
export function revealDeveloperViewForSession(): void {
  $sessionReveals.set(Object.fromEntries(DEVELOPER_VIEW.map(key => [key, OWN[key]])) as Partial<ProductPolicy>)
}

export function endSessionReveal(): void {
  $sessionReveals.set({})
}

export const $developerViewRevealed: ReadableAtom<boolean> = computed($sessionReveals, reveals =>
  DEVELOPER_VIEW.every(key => key in reveals)
)

/** A plain-valued key as a store, recomputed only when the layers change. */
function shownStore<K extends PlainKey>(key: K): ReadableAtom<ProductPolicy[K]> {
  return computed($policyLayers, layers => resolvePolicy(key, layers))
}

const $closedPages = computed(shownStore('closedPages'), pages => new Set(pages))

export const $heldContributions: ReadableAtom<ReadonlySet<string>> = computed(
  shownStore('heldContributions'),
  ids => new Set(ids)
)

export const $thoughtsHidden: ReadableAtom<boolean> = computed(
  shownStore('thoughts'),
  thoughts => thoughts === 'hidden'
)

export const $policySidebarRowMeta = shownStore('sidebarRowMeta')

export const $developerViewEntry = shownStore('developerViewEntry')

/** Is this page closed right now (product mode, not revealed)? */
export function pageClosed(page: ProductPage): boolean {
  return $closedPages.get().has(page)
}

export function usePageClosed(page: ProductPage): boolean {
  return useClosedPages().has(page)
}

export function useClosedPages(): ReadonlySet<ProductPage> {
  return useStore($closedPages)
}

/**
 * Which control each shortcut reaches (use-keybinds' action ids): it is inert while that control is folded, and
 * leaves the shortcut lists (hc-960's model-picker chord did the same).
 */
export const CONTROL_SHORTCUTS: Readonly<Record<string, FoldControl>> = {
  'keybinds.openPanel': 'devCommands',
  'layout.editMode': 'layout',
  'nav.agents': 'devCommands',
  'nav.cron': 'devCommands',
  'nav.messaging': 'devCommands',
  'nav.profiles': 'devCommands',
  'nav.skills': 'devCommands',
  'view.flipPanes': 'flip',
  'view.newTerminal': 'terminal',
  'view.showTerminal': 'terminal',
  'view.toggleHud': 'hud',
  'view.toggleRightSidebar': 'rightEdge',
  'view.toggleStatusbar': 'statusbar',
  'view.toggleTabStrip': 'devCommands',
  'workspace.openFolder': 'devCommands'
}

/** Which control each ⌘K row belongs to, by palette id (contributed rows as `${source}:${id}`). */
export const CONTROL_PALETTE_ROWS: Readonly<Record<string, FoldControl>> = {
  'core:keybinds.panel': 'devCommands',
  'core:layout.editMode': 'layout',
  'core:layout.reset': 'layout',
  'core:logs.toggle': 'logs',
  'core:plugins.reload': 'devCommands',
  'core:profile.export': 'devCommands',
  'core:profile.import': 'devCommands',
  'core:session.yolo': 'devCommands',
  'core:view.showTerminal': 'terminal',
  'core:view.toggleStatusbar': 'statusbar',
  'core:view.toggleTabStrip': 'devCommands',
  'cap-mcp': 'devCommands',
  'cap-plugins': 'devCommands',
  'cap-skills': 'devCommands',
  'cap-toolsets': 'devCommands',
  'cc-restart-gateway': 'devCommands',
  'cc-sessions': 'devCommands',
  'cc-system': 'devCommands',
  'nav-agents': 'devCommands',
  'nav-cron': 'devCommands',
  'nav-messaging': 'devCommands',
  'nav-profiles': 'devCommands',
  'nav-skills': 'devCommands',
  'nav-starmap': 'devCommands',
  'session-import': 'devCommands'
}

/**
 * ⌘K rows that go with ⌘K's developer commands by id prefix: Open folder as project and every coding project under
 * it, the hide-only tabs' Toggle rows, and hc-1324's typed folder path and MCP-server and installed-plugin rows.
 * The rows into folded Settings tabs go with them too (product-settings.ts `settingsRowFolded`).
 */
export const CONTROL_PALETTE_ROW_PREFIXES: readonly string[] = [
  'project-',
  'core:strip-tab.',
  'open-folder-',
  'mcp-',
  'sp-plugin:'
]
