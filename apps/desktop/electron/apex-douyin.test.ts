/**
 * hc-1329: the launch switch main settles from `desktop_features.douyin` (apex-douyin.ts). The off
 * path is pinned against fork main by apex-douyin-identity.test.ts.
 *
 * Run with: npx vitest run electron/apex-douyin.test.ts --project electron
 */

import assert from 'node:assert/strict'

import { describe, test } from 'vitest'

import { applyDouyinSwitch, DOUYIN_ACTIVE_ENV } from './apex-douyin'
import { applyDesktopFeatureSwitches } from './apex-model-tiers'

const ON = { desktop_features: { douyin: true } }

describe('the launch switch', () => {
  test('the platform turns it on with a literal true, and it is logged once', () => {
    const env: Record<string, string | undefined> = {}
    const lines: string[] = []

    assert.equal(applyDouyinSwitch(env, ON, line => lines.push(line)), true)
    assert.equal(env[DOUYIN_ACTIVE_ENV], '1')
    assert.deepEqual(lines, ['[client-config] APEX_DOUYIN_ACTIVE=1 (desktop_features.douyin)'])
  })

  test.each([
    ['no config', null],
    ['false', { desktop_features: { douyin: false } }],
    ['a string', { desktop_features: { douyin: 'true' } }],
    ['a top-level key', { douyin: true }]
  ])('%s leaves it off, and a value left from before is removed', (_label, payload) => {
    const env: Record<string, string | undefined> = { [DOUYIN_ACTIVE_ENV]: '1' }

    assert.equal(applyDouyinSwitch(env, payload), false)
    assert.equal(DOUYIN_ACTIVE_ENV in env, false)
  })

  test('this install wins in both directions', () => {
    assert.equal(applyDouyinSwitch({ APEXNODES_DOUYIN: '1' }, null), true)
    assert.equal(applyDouyinSwitch({ APEXNODES_DOUYIN: '0' }, ON), false)
  })

  test('the launch settles it with the other switches, and only it', () => {
    const env: Record<string, string | undefined> = {}

    assert.deepEqual(applyDesktopFeatureSwitches(env, ON), [DOUYIN_ACTIVE_ENV])
    assert.equal(env[DOUYIN_ACTIVE_ENV], '1')
    assert.deepEqual(
      Object.keys(env).filter(key => key.startsWith('APEX_')),
      [DOUYIN_ACTIVE_ENV]
    )
  })
})
