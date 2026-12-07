/**
 * hc-1109: Settings in single-thread product mode.
 *
 * Product mode keeps ten sections, in this order: 个性化, 记忆, 语音, 通知, 外观,
 * 连接微信和飞书, 助手与记录, 用量, 账号, 关于. 助手与记录 and 账号 (hc-1133) hold what
 * the account menu used to list, plus the plans page, which is reached from 升级
 * and has no rail entry. An APEX account's 模型 (hc-1309: 「APEX 模型（自动）」 or
 * its own key, product-model-settings.tsx) has none either: it is reached from
 * 用量's 对话模型 row, from the error card's 「用我自己的 Key」 and from ⌘K, and
 * 用量 stays lit while it is open. It shows none of the engine's model fields, so
 * their ⌘K rows stay folded. Someone on their own key without an account
 * (「使用自己的密钥」, so no account menu either) has neither 助手与记录 nor 账号
 * and keeps 模型 (the engine's full page) and 提供方 in the rail: the model is
 * theirs to set, the same rule as the composer's model pill (hc-1015,
 * `$modelChoiceHidden`).
 * 档位, 对话, 工作区, 安全, 浏览器, 密码与登录, 高级, 网关, 键盘快捷键, 工具与密钥,
 * 已归档对话 and the rail's export / import / reset stay in 开发者模式. The switch
 * off and developer mode are untouched.
 *
 * 记忆 is the 它记得什么 ledger here (it used to sit on 个性化); the engine's
 * memory and context knobs are developer settings. 个性化 drops its copy of 关于,
 * which keeps its own section (更新日志 is announced there). hc-1319: 高级's
 * 快速输入 rows (this computer's global shortcut) show on 外观 instead, under
 * their own heading (product-quick-entry.tsx).
 *
 * The overlay only knows the kept tabs, so every way into a folded one — a
 * hermes://open/settings deep link, a remembered route, a plugin's
 * host.navigate, history, a button on another page — lands on 个性化. The doors
 * product mode still shows fold with their page: ⌘K's settings rows, fields,
 * keys and archived chats (`settingsRowFolded`, through product-fold's palette
 * filter), ⌘/ and ⌘K's Keyboard shortcuts, and the pool-slot error's
 * 打开高级设置.
 */

import { useStore } from '@nanostores/react'
import { computed } from 'nanostores'
import { useCallback } from 'react'

import { useI18n } from '@/i18n'
import { useModelTierCopy } from '@/i18n/model-tier'
import { useSettingsProductCopy } from '@/i18n/settings-product'
import { $modelChoiceHidden } from '@/store/model-choice'
import { useModelTierMode } from '@/store/model-tiers'
import { $singleThreadMode } from '@/store/single-thread'

import { SETTINGS_ROUTE } from '../routes'

import { SECTIONS } from './constants'
import type { DesktopConfigSection, SettingsView } from './types'

/** hc-1133: the account menu's ways into Settings. */
export const SETTINGS_PLANS_ROUTE = `${SETTINGS_ROUTE}?tab=plans`
export const SETTINGS_USAGE_ROUTE = `${SETTINGS_ROUTE}?tab=usage`
/** hc-1309: an APEX account's 模型, where 用量's 对话模型 row and the error card's 「用我自己的 Key」 lead. */
export const SETTINGS_MODEL_ROUTE = `${SETTINGS_ROUTE}?tab=config:model`

const COMMON_VIEWS: readonly SettingsView[] = [
  'config:personalization',
  'config:memory',
  'config:voice',
  'notifications',
  'config:appearance',
  'im'
]

// hc-1309: an APEX account's 模型 comes after 用量, whose rail entry it lights (railEntryFor).
const MODEL_AND_ACCOUNT: readonly SettingsView[] = ['config:model', 'account', 'plans']

const PRODUCT_VIEWS: readonly SettingsView[] = [...COMMON_VIEWS, 'activity', 'usage', ...MODEL_AND_ACCOUNT, 'about']

const OWN_KEY_VIEWS: readonly SettingsView[] = [...COMMON_VIEWS, 'usage', 'config:model', 'providers', 'about']

/** The tabs product mode keeps, in rail order; null outside product mode, where every tab is as it was. */
export const $productSettingsViews = computed(
  [$singleThreadMode, $modelChoiceHidden],
  (productMode, modelChoiceHidden): null | readonly SettingsView[] =>
    productMode ? (modelChoiceHidden ? PRODUCT_VIEWS : OWN_KEY_VIEWS) : null
)

/** hc-1133: the pages about the account, the same whichever assistant is on screen. */
const ACCOUNT_WIDE_VIEWS: ReadonlySet<string> = new Set(['account', 'plans', 'usage'])

/** Is this `?tab=` value a page about the account? Only product mode has these tabs, and several assistants. */
export function settingsTabAccountWide(tab: null | string): boolean {
  return tab !== null && ACCOUNT_WIDE_VIEWS.has(tab)
}

/** Kept tabs whose product page shows none of the section's config fields: 记忆 is the ledger. */
const FIELDLESS_VIEWS: ReadonlySet<string> = new Set(['config:memory'])

/** An APEX account's 模型 is product-model-settings.tsx, not the engine's model fields. */
const ACCOUNT_FIELDLESS_VIEWS: ReadonlySet<string> = new Set([...FIELDLESS_VIEWS, 'config:model'])

/** hc-1309: is 模型 the account's own-key page right now (product mode, an APEX account)? */
export function settingsModelPageIsAccounts(): boolean {
  return $productSettingsViews.get() === PRODUCT_VIEWS
}

/**
 * Kept tabs with no rail entry of their own, each with the entry that stays lit
 * while it is open: the plans page belongs to 账号 (hc-1133), an APEX account's
 * 模型 to 用量 (hc-1309). Null for a tab that has its own entry.
 */
export function railEntryFor(view: string, views: readonly SettingsView[]): null | SettingsView {
  if (view === 'plans') {
    return 'account'
  }

  return view === 'config:model' && views === PRODUCT_VIEWS ? 'usage' : null
}

/** Every tab the overlay knows, by base name; a ⌘K row that leads anywhere else is not Settings'. */
const SETTINGS_TABS: ReadonlySet<string> = new Set([
  ...SECTIONS.map(section => `config:${section.id}`),
  'about',
  'account',
  'activity',
  'billing',
  'connections',
  'gateway',
  'im',
  'keybinds',
  'keys',
  'notifications',
  'plans',
  'providers',
  'sessions',
  'usage',
  'vault'
])

/** Does `tab` (`gateway`, `keys&kview=tools`, `config:memory&field=memory.provider`) open a folded page right now? */
export function settingsTabFolded(tab: string): boolean {
  const views = $productSettingsViews.get()

  if (!views) {
    return false
  }

  const [base, ...params] = tab.split('&')
  const fieldless = views === PRODUCT_VIEWS ? ACCOUNT_FIELDLESS_VIEWS : FIELDLESS_VIEWS

  return !views.includes(base as SettingsView) || (fieldless.has(base) && params.some(p => p.startsWith('field=')))
}

function fieldTab(key: string): null | string {
  const section = SECTIONS.find(candidate => candidate.keys.includes(key))

  return section ? `config:${section.id}&field=${key}` : null
}

/**
 * The settings tab a ⌘K row opens, read off the row's id (command-palette
 * builds them): `set-config-<section>` / `sp-config-<section>`, `set-<tab>` /
 * `sp-<tab>`, `field-<key>` / `sp-config-field:<key>`, `sp-credential:<key>`,
 * `sp-setting:<appearance id>` and `archived-<session>`. Null for a row that
 * opens anything else.
 */
export function paletteRowSettingsTab(id: string): null | string {
  const field = /^(?:field-|sp-config-field:)(.+)$/.exec(id)

  if (field) {
    return fieldTab(field[1])
  }

  if (id.startsWith('sp-credential:')) {
    return 'keys'
  }

  if (id.startsWith('sp-setting:')) {
    return 'config:appearance'
  }

  if (id.startsWith('archived-')) {
    return 'sessions'
  }

  const page = /^(?:set|sp)-(config-)?(.+)$/.exec(id)
  const tab = page ? `${page[1] ? 'config:' : ''}${page[2]}` : null

  return tab && SETTINGS_TABS.has(tab.split('&')[0]) ? tab : null
}

/** A ⌘K row that opens a page product mode folds right now. */
export function settingsRowFolded(id: string): boolean {
  const tab = paletteRowSettingsTab(id)

  return tab !== null && settingsTabFolded(tab)
}

/** The section's name in the rail and in ⌘K: 档位 in tier mode, 记忆 in product mode; 模型 stays 模型 in product mode (hc-1309). */
export function useSettingsSectionLabel(): (section: DesktopConfigSection) => string {
  const { t } = useI18n()
  const tierMode = useModelTierMode()
  const tierCopy = useModelTierCopy()
  const productMode = useStore($singleThreadMode)
  const copy = useSettingsProductCopy()

  return useCallback(
    (section: DesktopConfigSection) =>
      productMode && section.id === 'memory'
        ? copy.memory
        : tierMode && !productMode && section.id === 'model'
          ? tierCopy.navLabel
          : (t.settings.sections[section.id] ?? section.label),
    [copy, productMode, t.settings.sections, tierCopy, tierMode]
  )
}
