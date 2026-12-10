/**
 * apex-unattended-gate.ts — the unattended gate launch switch (hc-1346).
 *
 * The switch is the platform client config's `desktop_features.unattended_gate`,
 * off by default; `APEXNODES_UNATTENDED_GATE` overrides it for one install
 * (internal installs first). Main settles it into APEX_UNATTENDED_GATE_ACTIVE=1
 * before the engine spawns. Then the engine (apex_overlay/unattended_gate.py)
 * blocks paid generation and outward publishing in turns no one is watching:
 * 定时运行 (cron) jobs, the subagents they start, and turns the engine starts
 * itself. Off, the variable is removed and the engine registers nothing.
 *
 * Electron-free: unit-tested with `vitest --project electron`.
 */

import { desktopFeatureOnForLaunch } from './apex-desktop-features'

/** Written by main for the engine; never an input. */
export const UNATTENDED_GATE_ACTIVE_ENV = 'APEX_UNATTENDED_GATE_ACTIVE'

export const UNATTENDED_GATE_FEATURE = 'unattended_gate'

/** Settle the switch for this launch: 1 when on, removed when off. Returns whether it is on. */
export function applyUnattendedGateSwitch(
  env: Record<string, string | undefined>,
  clientConfigPayload: unknown,
  log: (line: string) => void = () => undefined
): boolean {
  if (!desktopFeatureOnForLaunch(UNATTENDED_GATE_FEATURE, env, clientConfigPayload)) {
    delete env[UNATTENDED_GATE_ACTIVE_ENV]

    return false
  }

  env[UNATTENDED_GATE_ACTIVE_ENV] = '1'
  log(`[client-config] ${UNATTENDED_GATE_ACTIVE_ENV}=1 (desktop_features.unattended_gate)`)

  return true
}
