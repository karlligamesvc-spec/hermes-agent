/**
 * hc-1346 identity guard (hard rule 11), main-process side: what main writes
 * into the engine's spawn env at launch while the unattended gate is off.
 *
 * `__identity__/unattended-gate/launch-env-off.json` was recorded on fork main
 * ded15f7da3 with this file, before the switch was wired. Every case in it must
 * stay byte-identical.
 *
 * Run with: npx vitest run electron/apex-unattended-gate-identity.test.ts --project electron
 */

import { describe, expect, test } from 'vitest'

import { applyDesktopFeatureSwitches } from './apex-model-tiers'

type Env = Record<string, string | undefined>

const features = (flags: Record<string, unknown>) => ({ desktop_features: flags })

/** One launch: what main settles into the spawn env, and what it logs. */
function launch(env: Env, payload: unknown) {
  const spawnEnv: Env = { ...env }
  const lines: string[] = []
  const set = applyDesktopFeatureSwitches(spawnEnv, payload, line => lines.push(line))

  return {
    env: Object.fromEntries(
      Object.entries(spawnEnv)
        .filter(([key]) => key.startsWith('APEX'))
        .sort(([a], [b]) => a.localeCompare(b))
    ),
    lines,
    set
  }
}

const OFF_CASES: [string, Env, unknown][] = [
  ['nothing', {}, null],
  ['no such flag', {}, features({})],
  ['explicitly false', {}, features({ unattended_gate: false })],
  ['a non-literal true: string', {}, features({ unattended_gate: 'true' })],
  ['a non-literal true: number', {}, features({ unattended_gate: 1 })],
  ['a top-level key is not the switch', {}, { unattended_gate: true }],
  [
    'off on this install while the platform says on',
    { APEXNODES_UNATTENDED_GATE: '0' },
    features({ unattended_gate: true })
  ],
  ['beside 抖音', {}, features({ douyin: true })],
  [
    'beside everything else',
    {},
    features({ chatcut: true, douyin: true, jianying: true, model_tiers: true, single_thread: true })
  ]
]

describe('launch switches with the unattended gate off: byte-identical to fork main', () => {
  test('every off case', async () => {
    const recorded = Object.fromEntries(OFF_CASES.map(([label, env, payload]) => [label, launch(env, payload)]))

    await expect(`${JSON.stringify(recorded, null, 2)}\n`).toMatchFileSnapshot(
      './__identity__/unattended-gate/launch-env-off.json'
    )
  })
})
