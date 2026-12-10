/**
 * hc-1352 助手模板: the `desktop_features.multi_bot_templates` switch.
 *
 * On, the new-assistant sheet opens on a list of ready-made roles
 * (app/single-thread/bot-template-picker.tsx) before the name and look. Off
 * unless something says on: the admin client config's literal `true`, or this
 * install's APEXNODES_MULTI_BOT_TEMPLATES=1 (`=0` keeps it off whatever the
 * platform says), which main hands over as `installSwitches`
 * (electron/apex-desktop-features.ts).
 *
 * Read when the multi-assistant sidebar mounts and again at every 「+」 press:
 * each read is a local disk read through main, no network. Nothing is
 * persisted, so the off path writes nothing.
 */

import { atom } from 'nanostores'

import type { DesktopClientConfigState } from '@/global'
import { desktopFeatureOn } from '@/lib/desktop-features'

export const BOT_TEMPLATES_FEATURE = 'multi_bot_templates'

export const $botTemplatesFlag = atom<boolean>(false)

/** The switch for one cached client-config state: an install switch wins, else the platform's literal `true`. */
export function botTemplatesSwitchFrom(
  state: null | Pick<DesktopClientConfigState, 'installSwitches' | 'payload'> | undefined
): boolean {
  const install = state?.installSwitches?.[BOT_TEMPLATES_FEATURE]

  return typeof install === 'boolean' ? install : desktopFeatureOn(state?.payload, BOT_TEMPLATES_FEATURE)
}

/** Read the switch now. Never throws: no bridge or a failed read keeps the value already held. */
export async function readBotTemplatesFlag(): Promise<boolean> {
  try {
    const state = await window.hermesDesktop?.clientConfig?.get()

    if (state) {
      $botTemplatesFlag.set(botTemplatesSwitchFrom(state))
    }
  } catch {
    // A broken bridge is not the platform turning the feature off.
  }

  return $botTemplatesFlag.get()
}

/** Tests only: back to off. */
export function resetBotTemplatesForTest(): void {
  $botTemplatesFlag.set(false)
}
