/**
 * hc-1349: the session rows' details as shown. The user's own (`$sidebarRowMeta`, the sessions list's 显示 menu)
 * unless the product-mode policy table has an opinion: only with its borrowed defaults on, where product mode
 * shows a row's preview and time alone (upstream v1's Simple layout). The table never writes the user's own, so
 * developer mode keeps it.
 */

import { computed, type ReadableAtom } from 'nanostores'

import { $policySidebarRowMeta } from '@/app/shell/product-policy'
import { $sidebarRowMeta, type SidebarRowMeta } from '@/store/layout'

export const $shownSidebarRowMeta: ReadableAtom<readonly SidebarRowMeta[]> = computed(
  [$policySidebarRowMeta, $sidebarRowMeta],
  (policy, own) => policy ?? own
)
