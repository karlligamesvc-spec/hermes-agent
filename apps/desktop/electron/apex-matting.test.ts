/**
 * hc-1382: the background-removal launch switch main settles from `desktop_features.matting`
 * (apex-matting.ts). The engine reads the same variable (apex_overlay/matting.py SWITCH_ENV).
 *
 * Run with: npx vitest run electron/apex-matting.test.ts --project electron
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

import { describe, test } from 'vitest'

import { applyMattingSwitch, MATTING_ACTIVE_ENV } from './apex-matting'
import { applyDesktopFeatureSwitches } from './apex-model-tiers'

const ON = { desktop_features: { matting: true } }

describe('the launch switch', () => {
  test('the platform turns it on with a literal true, and it is logged once', () => {
    const env: Record<string, string | undefined> = {}
    const lines: string[] = []

    assert.equal(applyMattingSwitch(env, ON, line => lines.push(line)), true)
    assert.equal(env[MATTING_ACTIVE_ENV], '1')
    assert.deepEqual(lines, ['[client-config] APEX_MATTING_ACTIVE=1 (desktop_features.matting)'])
  })

  test.each([
    ['no config', null],
    ['false', { desktop_features: { matting: false } }],
    ['a string', { desktop_features: { matting: 'true' } }],
    ['a top-level key', { matting: true }]
  ])('%s leaves it off, and a value left from before is removed', (_label, payload) => {
    const env: Record<string, string | undefined> = { [MATTING_ACTIVE_ENV]: '1' }

    assert.equal(applyMattingSwitch(env, payload), false)
    assert.equal(MATTING_ACTIVE_ENV in env, false)
  })

  test('this install wins in both directions', () => {
    assert.equal(applyMattingSwitch({ APEXNODES_MATTING: '1' }, null), true)
    assert.equal(applyMattingSwitch({ APEXNODES_MATTING: '0' }, ON), false)
  })

  test('the launch settles it with the other switches, and only it', () => {
    const env: Record<string, string | undefined> = {}

    assert.deepEqual(applyDesktopFeatureSwitches(env, ON), [MATTING_ACTIVE_ENV])
    assert.deepEqual(
      Object.keys(env).filter(key => key.startsWith('APEX_')),
      [MATTING_ACTIVE_ENV]
    )
  })

  test('the engine reads the variable main writes', () => {
    const engine = fs.readFileSync(path.resolve(__dirname, '../../../apex_overlay/matting.py'), 'utf8')

    assert.match(engine, new RegExp(`^SWITCH_ENV = ['"]${MATTING_ACTIVE_ENV}['"]$`, 'm'))
  })
})
