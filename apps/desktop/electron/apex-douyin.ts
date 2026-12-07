/**
 * apex-douyin.ts — the 抖音 launch switch (hc-1329).
 *
 * The switch is the platform client config's `desktop_features.douyin`, off by
 * default; `APEXNODES_DOUYIN` overrides it for one install. Main settles it into
 * APEX_DOUYIN_ACTIVE=1 before the engine spawns. Then, for an account the
 * Scheduler has opened Douyin to (entitlement `douyin_read`), the engine
 * (apex_overlay/douyin_read.py) offers its three read tools and Settings shows
 * the Douyin connection (apex-douyin-account.ts). Off, the variable is removed:
 * the engine registers nothing and Settings shows nothing.
 *
 * Electron-free: unit-tested with `vitest --project electron`.
 */

import { desktopFeatureOnForLaunch } from './apex-desktop-features'

/** Written by main for the engine; never an input. */
export const DOUYIN_ACTIVE_ENV = 'APEX_DOUYIN_ACTIVE'

export const DOUYIN_FEATURE = 'douyin'

/** Settle the switch for this launch: 1 when on, removed when off. Returns whether it is on. */
export function applyDouyinSwitch(
  env: Record<string, string | undefined>,
  clientConfigPayload: unknown,
  log: (line: string) => void = () => undefined
): boolean {
  if (!desktopFeatureOnForLaunch(DOUYIN_FEATURE, env, clientConfigPayload)) {
    delete env[DOUYIN_ACTIVE_ENV]

    return false
  }

  env[DOUYIN_ACTIVE_ENV] = '1'
  log(`[client-config] ${DOUYIN_ACTIVE_ENV}=1 (desktop_features.douyin)`)

  return true
}
