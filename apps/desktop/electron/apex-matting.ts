/**
 * apex-matting.ts — the background-removal launch switch (hc-1382).
 *
 * The switch is the platform client config's `desktop_features.matting`, off by
 * default; `APEXNODES_MATTING` overrides it for one install. Main settles it into
 * APEX_MATTING_ACTIVE=1 before the engine spawns. Then the engine's
 * `python -m apex_overlay.matting` cuts the subject out of a photo on this computer
 * (on an Apple-silicon Mac with macOS 14 or later, or Windows x64), and the
 * platform-skills sync asks for the skill that uses it (`caps=matting`,
 * apex-platform-skills.ts). Off, the variable is removed: the command refuses with
 * one plain sentence and the server sends no skill that mentions it.
 *
 * Electron-free: unit-tested with `vitest --project electron`.
 */

import { desktopFeatureOnForLaunch } from './apex-desktop-features'

/** Written by main for the engine; never an input. */
export const MATTING_ACTIVE_ENV = 'APEX_MATTING_ACTIVE'

export const MATTING_FEATURE = 'matting'

/** Settle the switch for this launch: 1 when on, removed when off. Returns whether it is on. */
export function applyMattingSwitch(
  env: Record<string, string | undefined>,
  clientConfigPayload: unknown,
  log: (line: string) => void = () => undefined
): boolean {
  if (!desktopFeatureOnForLaunch(MATTING_FEATURE, env, clientConfigPayload)) {
    delete env[MATTING_ACTIVE_ENV]

    return false
  }

  env[MATTING_ACTIVE_ENV] = '1'
  log(`[client-config] ${MATTING_ACTIVE_ENV}=1 (desktop_features.matting)`)

  return true
}
