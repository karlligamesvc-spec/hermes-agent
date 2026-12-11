/**
 * hc-1349: the switch for what the product-mode policy table borrows from
 * upstream v1's Simple layout (app/shell/product-policy.ts `BORROWED`).
 *
 * Hard rule 11: an upstream look we judge worth trying is wired but off, and
 * only turns default after Kael has tried it. Off unless something says on: the
 * admin client config's `desktop_features.product_policy_borrowed === true`
 * (one global row, so every install), or this install's
 * APEXNODES_PRODUCT_POLICY_BORROWED=1 (`=0` keeps it off whatever the platform
 * says), which main hands over as `installSwitches`
 * (electron/apex-desktop-features.ts). The same rule as hc-1014's switch.
 */

import { atom } from 'nanostores'

import type { DesktopClientConfigState } from '@/global'
import { desktopFeatureOn, onLateClientConfig } from '@/lib/desktop-features'
import { persistBoolean, storedBoolean } from '@/lib/storage'

export const PRODUCT_BORROWED_FEATURE = 'product_policy_borrowed'

/** The value this install last settled on, so the next launch paints the same before the config read lands. */
export const PRODUCT_BORROWED_HINT_KEY = 'apex.desktop.feature.product-policy-borrowed'

export const $productBorrowed = atom<boolean>(storedBoolean(PRODUCT_BORROWED_HINT_KEY, false))

/** The switch for one cached client-config state: an install switch wins, else the platform's literal `true`. */
export function productBorrowedSwitchFrom(
  state: null | Pick<DesktopClientConfigState, 'installSwitches' | 'payload'> | undefined
): boolean {
  const install = state?.installSwitches?.[PRODUCT_BORROWED_FEATURE]

  return typeof install === 'boolean' ? install : desktopFeatureOn(state?.payload, PRODUCT_BORROWED_FEATURE)
}

function settle(on: boolean): void {
  $productBorrowed.set(on)
  persistBoolean(PRODUCT_BORROWED_HINT_KEY, on)
}

let reading: null | Promise<boolean> = null

/** Read the switch once per window (a local disk read through main); never throws, a failed read keeps the hint. */
export function loadProductBorrowed(): Promise<boolean> {
  reading ??= (async () => {
    try {
      const state = await window.hermesDesktop?.clientConfig?.get()

      if (state) {
        settle(productBorrowedSwitchFrom(state))
      }
    } catch {
      // Keep the hint: a broken bridge is not the platform turning it off.
    }

    return $productBorrowed.get()
  })()

  return reading
}

/** Tests only: forget the read and set the switch. */
export function setProductBorrowedForTest(on: boolean): void {
  reading = null
  settle(on)
}

onLateClientConfig(state => {
  reading = null
  settle(productBorrowedSwitchFrom(state))
})
void loadProductBorrowed()
