/**
 * hc-1353 助手主页: the `desktop_features.assistant_home` switch.
 *
 * On, the pill over the conversation (app/single-thread/thread-header.tsx) can
 * be pressed and opens the home of the assistant on screen
 * (app/single-thread/assistant-home.tsx): what it is for, what it is doing now
 * and its scheduled runs. Off unless something says on: the admin client
 * config's literal `true`, or this install's APEXNODES_ASSISTANT_HOME=1 (`=0`
 * keeps it off whatever the platform says), which main hands over as
 * `installSwitches` (electron/apex-desktop-features.ts).
 *
 * Read when the header mounts: a local disk read through main, no network.
 * Nothing is persisted, so the off path writes nothing.
 */

import { atom } from 'nanostores'

import type { DesktopClientConfigState } from '@/global'
import { desktopFeatureOn } from '@/lib/desktop-features'

export const ASSISTANT_HOME_FEATURE = 'assistant_home'

export const $assistantHomeFlag = atom<boolean>(false)

/** The switch for one cached client-config state: an install switch wins, else the platform's literal `true`. */
export function assistantHomeSwitchFrom(
  state: null | Pick<DesktopClientConfigState, 'installSwitches' | 'payload'> | undefined
): boolean {
  const install = state?.installSwitches?.[ASSISTANT_HOME_FEATURE]

  return typeof install === 'boolean' ? install : desktopFeatureOn(state?.payload, ASSISTANT_HOME_FEATURE)
}

/** Read the switch now. Never throws: no bridge or a failed read keeps the value already held. */
export async function readAssistantHomeFlag(): Promise<boolean> {
  try {
    const state = await window.hermesDesktop?.clientConfig?.get()

    if (state) {
      $assistantHomeFlag.set(assistantHomeSwitchFrom(state))
    }
  } catch {
    // A broken bridge is not the platform turning the feature off.
  }

  return $assistantHomeFlag.get()
}

/** Tests only: back to off. */
export function resetAssistantHomeForTest(): void {
  $assistantHomeFlag.set(false)
}
