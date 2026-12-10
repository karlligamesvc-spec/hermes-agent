/**
 * hc-1349: 「临时看开发者视图」, product mode's way into the policy table's
 * session layer (product-policy.ts `revealDeveloperViewForSession`): a support
 * call can have the user look at a developer page or Settings tab without
 * turning 开发者模式 on. It lasts for this window until it is put away, the
 * window closes or the mode changes; nothing is stored and the engine is not
 * told.
 *
 * The row is in the palette only while the table shows it (`developerViewEntry`:
 * product mode with the borrowed defaults on), so no other palette lists it;
 * registering it then adds it after the other contributed rows without moving
 * any of them.
 */

import { PALETTE_AREA, type PaletteContribution } from '@/app/command-palette/contrib'
import { registry } from '@/contrib/registry'
import { productPolicyCopyNow } from '@/i18n/product-policy'
import { Eye } from '@/lib/icons'

import {
  $developerViewEntry,
  $developerViewRevealed,
  endSessionReveal,
  revealDeveloperViewForSession
} from './product-policy'

export const DEVELOPER_VIEW_ROW_ID = 'developer-view.session'

// Words are read when the palette builds its rows (a getter survives the spread there), so they follow the locale
// and whether the view is out.
const row: PaletteContribution = {
  detail: () => productPolicyCopyNow().sessionOnly,
  icon: Eye,
  id: DEVELOPER_VIEW_ROW_ID,
  keywords: ['developer', 'developer view', 'support', '开发者', '开发者视图', '开發者', '客服'],
  get label() {
    const copy = productPolicyCopyNow()

    return $developerViewRevealed.get() ? copy.endDeveloperView : copy.developerView
  },
  run: () => ($developerViewRevealed.get() ? endSessionReveal() : revealDeveloperViewForSession())
}

let unregister: (() => void) | null = null

$developerViewEntry.subscribe(shown => {
  if (shown) {
    unregister ??= registry.register({ area: PALETTE_AREA, data: row, id: row.id })
  } else {
    unregister?.()
    unregister = null
  }
})
