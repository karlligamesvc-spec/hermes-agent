/**
 * hc-1346: the launch switch main settles from `desktop_features.unattended_gate`
 * (apex-unattended-gate.ts). The off path is pinned against fork main by
 * apex-unattended-gate-identity.test.ts.
 *
 * Run with: npx vitest run electron/apex-unattended-gate.test.ts --project electron
 */

import assert from 'node:assert/strict'

import { describe, test } from 'vitest'

import { DESKTOP_FEATURE_ENV } from './apex-desktop-features'
import { applyDesktopFeatureSwitches } from './apex-model-tiers'
import { applyUnattendedGateSwitch, UNATTENDED_GATE_ACTIVE_ENV, UNATTENDED_GATE_FEATURE } from './apex-unattended-gate'

const ON = { desktop_features: { unattended_gate: true } }

describe('the launch switch', () => {
  test('the engine reads the variable main writes', () => {
    // apex_overlay/unattended_gate.py: SWITCH_ENV = "APEX_UNATTENDED_GATE_ACTIVE", on only when "1".
    assert.equal(UNATTENDED_GATE_ACTIVE_ENV, 'APEX_UNATTENDED_GATE_ACTIVE')
    assert.equal(DESKTOP_FEATURE_ENV[UNATTENDED_GATE_FEATURE], 'APEXNODES_UNATTENDED_GATE')
  })

  test('the platform turns it on with a literal true, and it is logged once', () => {
    const env: Record<string, string | undefined> = {}
    const lines: string[] = []

    assert.equal(
      applyUnattendedGateSwitch(env, ON, line => lines.push(line)),
      true
    )
    assert.equal(env[UNATTENDED_GATE_ACTIVE_ENV], '1')
    assert.deepEqual(lines, ['[client-config] APEX_UNATTENDED_GATE_ACTIVE=1 (desktop_features.unattended_gate)'])
  })

  test.each([
    ['no config', null],
    ['false', { desktop_features: { unattended_gate: false } }],
    ['a string', { desktop_features: { unattended_gate: 'true' } }],
    ['a top-level key', { unattended_gate: true }]
  ])('%s leaves it off, and a value left from before is removed', (_label, payload) => {
    const env: Record<string, string | undefined> = { [UNATTENDED_GATE_ACTIVE_ENV]: '1' }

    assert.equal(applyUnattendedGateSwitch(env, payload), false)
    assert.equal(UNATTENDED_GATE_ACTIVE_ENV in env, false)
  })

  test('this install wins in both directions', () => {
    assert.equal(applyUnattendedGateSwitch({ APEXNODES_UNATTENDED_GATE: '1' }, null), true)
    assert.equal(applyUnattendedGateSwitch({ APEXNODES_UNATTENDED_GATE: '0' }, ON), false)
  })

  test('the launch settles it with the other switches, and only it', () => {
    const env: Record<string, string | undefined> = {}

    assert.deepEqual(applyDesktopFeatureSwitches(env, ON), [UNATTENDED_GATE_ACTIVE_ENV])
    assert.equal(env[UNATTENDED_GATE_ACTIVE_ENV], '1')
    assert.deepEqual(
      Object.keys(env).filter(key => key.startsWith('APEX_')),
      [UNATTENDED_GATE_ACTIVE_ENV]
    )
  })
})
