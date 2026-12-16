/**
 * APEX never borrows another app's login: `auth.adopt_external_logins: false` is a product default.
 *
 * The engine's own default is true. With it, building the model list reads the Claude Code login (the macOS
 * Keychain item "Claude Code-credentials" and ~/.claude/.credentials.json); a user on their own key could
 * then pick Anthropic, and the engine would call api.anthropic.com with that subscription token and rotate
 * it. The key reaches a config.yaml two ways, and these tests run both on real files:
 *
 * - a first install: the seed block (SEED_PRODUCT_DEFAULTS_BLOCK), on the account path and the own-key path;
 * - every later start: the add-only boot guard (guardProductBlocksInHomes), for the root and for each named
 *   profile on the APEX relay.
 *
 * A value already in the file is the user's and stays. A named profile on the user's own provider is not
 * listed by the guard, so it is not written (apex-profile-config.test.ts pins that for every block).
 *
 * The engine half is tests/apex_overlay/test_product_no_borrowed_logins.py: it loads this same seed block
 * and counts the Keychain and file reads behind the model list.
 *
 * Run with: npx vitest run --project electron electron/apex-no-borrowed-logins.test.ts
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import yaml from 'js-yaml'
import { afterEach, describe, test } from 'vitest'

import {
  APEX_PRODUCT_DEFAULTS,
  ensureProductDefaultsYaml,
  resolveApexEndpoints,
  SEED_PRODUCT_DEFAULTS_BLOCK
} from './apex-managed'
import { guardProductBlocksInHomes, type ProductBlocksContext } from './apex-profile-config'
import { DEFAULT_PROFILE, managedProfileHomes } from './apex-profile-homes'

const RELAY = 'https://apex-nodes.com/relay/v1'
const KEY = 'sk-relay-test'
const SEED_LINES = 'auth:\n  adopt_external_logins: false\n'
const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    fs.rmSync(root, { force: true, recursive: true })
  }
})

interface Config {
  auth?: { adopt_external_logins?: unknown; codex_login_flow?: unknown }
  model?: { provider?: string }
}

const parse = (raw: string) => (yaml.load(raw) ?? {}) as Config

// What a seed written before this key existed looks like: today's block without the two lines.
function seedBlockBeforeThisKey() {
  const comment = '# Never read or refresh the Claude Code / Codex CLI logins kept on this computer.\n'

  assert.equal(SEED_PRODUCT_DEFAULTS_BLOCK.split(comment + SEED_LINES).length, 2, 'the seed carries the key once')

  return SEED_PRODUCT_DEFAULTS_BLOCK.replace(comment + SEED_LINES, '')
}

const ACCOUNT_MODEL =
  `model:\n  default: apex-flash\n  provider: custom\n  base_url: "${RELAY}"\n  api_key: "${KEY}"\n` +
  `custom_providers:\n  - name: Apex-nodes.com\n    base_url: "${RELAY}"\n    api_key: "${KEY}"\n    model: apex-flash\n`

const OWN_KEY_MODEL = 'model:\n  default: deepseek-v4-flash\n  provider: deepseek\n'

function signedIn(): ProductBlocksContext {
  return { managed: { baseUrl: RELAY, key: KEY }, endpoints: resolveApexEndpoints({}), env: {}, entitled: null }
}

// 「使用自己的密钥」 and signed out: no managed credential.
function ownKey(): ProductBlocksContext {
  return { managed: {}, endpoints: resolveApexEndpoints({}), env: {}, entitled: null }
}

function hermesRoot(rootConfig: string, profiles: Record<string, string> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apex-no-borrowed-logins-'))
  roots.push(dir)
  fs.writeFileSync(path.join(dir, 'config.yaml'), rootConfig)

  for (const [name, config] of Object.entries(profiles)) {
    const home = path.join(dir, 'profiles', name)
    fs.mkdirSync(home, { recursive: true })
    fs.writeFileSync(path.join(home, 'SOUL.md'), `# ${name}\n`)
    fs.writeFileSync(path.join(home, 'config.yaml'), config)
  }

  return dir
}

const configOf = (dir: string, profile: string = DEFAULT_PROFILE) =>
  fs.readFileSync(
    profile === DEFAULT_PROFILE ? path.join(dir, 'config.yaml') : path.join(dir, 'profiles', profile, 'config.yaml'),
    'utf8'
  )

// The boot pass as main.ts runs it: the homes are the root plus the profiles on the relay.
function bootGuard(dir: string, ctx: ProductBlocksContext, lines: string[] = []) {
  return guardProductBlocksInHomes(managedProfileHomes(dir, RELAY), ctx, 'boot', line => lines.push(line))
}

describe('a first install', () => {
  test('the default is the boolean false, in the map and in the seed block', () => {
    assert.equal(APEX_PRODUCT_DEFAULTS['auth.adopt_external_logins'], false)
    assert.equal(parse(SEED_PRODUCT_DEFAULTS_BLOCK).auth?.adopt_external_logins, false)
    assert.equal((SEED_PRODUCT_DEFAULTS_BLOCK.match(/^auth:/gm) || []).length, 1)
  })

  test.each([
    ['the account seed', ACCOUNT_MODEL, signedIn()],
    ['the own-key seed', OWN_KEY_MODEL, ownKey()]
  ])('%s is written with the key false, and the first start leaves it there', (_label, modelBlock, ctx) => {
    const dir = hermesRoot(modelBlock + SEED_PRODUCT_DEFAULTS_BLOCK)

    assert.equal(parse(configOf(dir)).auth?.adopt_external_logins, false)

    bootGuard(dir, ctx)

    assert.equal(parse(configOf(dir)).auth?.adopt_external_logins, false)
    assert.equal((configOf(dir).match(/^auth:/gm) || []).length, 1)
  })
})

describe('an install seeded before this key existed', () => {
  test('the root and each profile on the relay gain the key on the next start; a second start writes nothing', () => {
    const old = ACCOUNT_MODEL + seedBlockBeforeThisKey()
    const dir = hermesRoot(old, { writer: old })
    const lines: string[] = []

    for (const profile of [DEFAULT_PROFILE, 'writer']) {
      assert.equal(parse(configOf(dir, profile)).auth, undefined, `${profile} starts without the key`)
    }

    const first = bootGuard(dir, signedIn(), lines)

    assert.deepEqual(first, { default: 'healed', writer: 'healed' })

    for (const profile of [DEFAULT_PROFILE, 'writer']) {
      assert.equal(parse(configOf(dir, profile)).auth?.adopt_external_logins, false, profile)
    }

    assert.equal(lines.filter(line => /product-defaults\([^)]*\bauth\.adopt_external_logins\b/.test(line)).length, 2)
    assert.deepEqual(bootGuard(dir, signedIn()), { default: 'clean', writer: 'clean' })
  })

  test('the root of an own-key install gains it too: the pass needs no APEX account', () => {
    const dir = hermesRoot(OWN_KEY_MODEL + seedBlockBeforeThisKey())

    bootGuard(dir, ownKey())

    assert.equal(parse(configOf(dir)).auth?.adopt_external_logins, false)
    assert.equal(parse(configOf(dir)).model?.provider, 'deepseek')
  })

  test('the key lands inside an auth block that already holds another setting', () => {
    const dir = hermesRoot(OWN_KEY_MODEL + seedBlockBeforeThisKey() + 'auth:\n  codex_login_flow: browser\n')

    bootGuard(dir, ownKey())

    assert.deepEqual(parse(configOf(dir)).auth, { adopt_external_logins: false, codex_login_flow: 'browser' })
    assert.equal((configOf(dir).match(/^auth:/gm) || []).length, 1)
  })
})

describe('a value the user set', () => {
  test.each([['true'], ['false']])('adopt_external_logins: %s stays as written, start after start', value => {
    const explicit = `auth:\n  adopt_external_logins: ${value}  # my choice\n`

    const dir = hermesRoot(ACCOUNT_MODEL + seedBlockBeforeThisKey() + explicit, {
      writer: ACCOUNT_MODEL + seedBlockBeforeThisKey() + explicit
    })

    bootGuard(dir, signedIn())
    bootGuard(dir, signedIn())

    for (const profile of [DEFAULT_PROFILE, 'writer']) {
      assert.ok(configOf(dir, profile).includes(explicit), `${profile} keeps the user's line`)
      assert.equal(parse(configOf(dir, profile)).auth?.adopt_external_logins, value === 'true', profile)
      assert.equal((configOf(dir, profile).match(/adopt_external_logins/g) || []).length, 1, profile)
    }
  })

  test('the reconcile reports nothing to add for it', () => {
    const r = ensureProductDefaultsYaml(SEED_PRODUCT_DEFAULTS_BLOCK.replace(SEED_LINES, 'auth:\n  adopt_external_logins: true\n'))

    assert.ok(!r.added.includes('auth.adopt_external_logins'), r.added.join(' '))
  })
})
