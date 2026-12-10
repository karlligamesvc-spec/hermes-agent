/**
 * hc-1349: copy for the product-mode policy table's session layer, the ⌘K row
 * that shows the developer view in this window only
 * (app/shell/developer-view-row.ts).
 *
 * Kept beside the main catalogs instead of inside them: those files are past
 * the code-health size cap (they may only shrink). zh, zh-hant and en are
 * complete; ja and ar read en.
 */

import { getRuntimeI18nLocale } from './runtime'
import type { Locale } from './types'

export interface ProductPolicyCopy {
  /** The row while the developer view is put away. */
  developerView: string
  /** The row while it is out. */
  endDeveloperView: string
  /** After the row: it lasts for this window only. */
  sessionOnly: string
}

const en: ProductPolicyCopy = {
  developerView: 'Show the developer view for now',
  endDeveloperView: 'Put the developer view away',
  sessionOnly: 'This window, until restart'
}

const zh: ProductPolicyCopy = {
  developerView: '临时看开发者视图',
  endDeveloperView: '收起开发者视图',
  sessionOnly: '只在这个窗口，重启后恢复'
}

const zhHant: ProductPolicyCopy = {
  developerView: '臨時看開發者視圖',
  endDeveloperView: '收起開發者視圖',
  sessionOnly: '只在這個視窗，重新啟動後恢復'
}

export const PRODUCT_POLICY_COPY: Readonly<Record<Locale, ProductPolicyCopy>> = {
  ar: en,
  en,
  ja: en,
  zh,
  'zh-hant': zhHant
}

/** Outside React: palette rows register once and read their words when the palette opens. */
export function productPolicyCopyNow(): ProductPolicyCopy {
  return PRODUCT_POLICY_COPY[getRuntimeI18nLocale()] ?? en
}
