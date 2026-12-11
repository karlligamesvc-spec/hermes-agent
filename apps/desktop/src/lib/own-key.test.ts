import { createHash } from 'node:crypto'

import { beforeEach, describe, expect, it } from 'vitest'

import type { ModelAssignmentRequest, ModelAssignmentResponse } from '@/types/hermes'

import {
  apexModelFor,
  currentModelChoice,
  DEFAULT_APEX_MODEL,
  keyLooksLikePreset,
  ModelChoiceConfirmRequired,
  modelChoiceProfiles,
  type ModelChoiceWriter,
  OWN_KEY_PRESETS,
  ownKeyEnvWrites,
  ownKeyPreset,
  presetForProvider,
  relayProvider,
  rememberApexModel,
  rememberedApexModel,
  switchToApexModel,
  switchToOwnKey
} from './own-key'
import { DOMESTIC_PROVIDER_SLUGS, isPickerVisibleProvider, MANAGED_PROVIDER_SLUG } from './provider-allowlist'

/**
 * hc-1309: the six presets as the vendors documented them on 2026-11-29 (the
 * addresses re-read on each vendor's own docs site that day), and hc-1326's
 * MiniMax M Plan as platform.minimax.cn documented it on 2026-12-04. Written out
 * here, not read from own-key-presets.json, so a typo in the table goes red.
 * tests/apex_overlay/test_own_key_presets.py checks the same addresses through
 * the real engine.
 *
 * hc-1359: every preset's models, in order (the first is the one the page fills
 * in), as each vendor's model page listed them on 2026-12-10. The web's own-key
 * forms offer the same seven presets with the same models; apex-nodes
 * tests/test_hc1359_own_key_presets_parity.py writes out the same table, and
 * both pin TABLE_DIGEST below.
 */
const VENDOR_TABLE = [
  {
    id: 'aliyun-token-plan',
    // The engine's own Token Plan provider (mainland endpoint), not the older Coding Plan's.
    provider: 'alibaba-token-plan-cn',
    keyEnv: 'ALIBABA_TOKEN_PLAN_CN_API_KEY',
    baseUrlEnv: 'ALIBABA_TOKEN_PLAN_CN_BASE_URL',
    baseUrl: 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',
    // Aliyun's 效果 / 均衡 / 成本 picks, then the plan's DeepSeek and GLM. `auto` takes no
    // tool_choice; qwen3.7-max and qwen3.8-max are still on the plan and can be typed in.
    models: ['qwen4-max', 'qwen3.7-plus', 'qwen3.8-flash', 'deepseek-v4-pro', 'glm-5.4'],
    plan: true
  },
  {
    id: 'tencent-token-plan',
    provider: 'tencent-tokenplan',
    keyEnv: 'TOKENPLAN_API_KEY',
    baseUrlEnv: 'TOKENPLAN_BASE_URL',
    // The Anthropic-shaped address: the engine speaks Anthropic Messages to this provider.
    baseUrl: 'https://tokenhub.tencentmaas.com/plan/anthropic',
    models: ['tc-code-latest', 'glm-5.4', 'kimi-k3.1-pro', 'deepseek-v4-pro-0813', 'minimax-m4', 'hy4'],
    plan: true
  },
  {
    id: 'kimi-code',
    provider: 'kimi-coding',
    keyEnv: 'KIMI_API_KEY',
    baseUrlEnv: 'KIMI_BASE_URL',
    // The Anthropic-shaped address: the engine's Kimi Code route appends /v1/messages itself.
    baseUrl: 'https://api.kimi.com/coding',
    // k3 and k3-256k leave the plan on 2026-12-18.
    models: ['k3.1-pro', 'kimi-for-coding'],
    plan: true
  },
  {
    id: 'glm-coding-plan',
    provider: 'zai',
    keyEnv: 'GLM_API_KEY',
    baseUrlEnv: 'GLM_BASE_URL',
    baseUrl: 'https://open.bigmodel.cn/api/coding/paas/v4',
    models: ['glm-5.4', 'glm-5.3', 'glm-5.3-flash'],
    plan: true
  },
  {
    id: 'mimo-token-plan',
    provider: 'xiaomi',
    keyEnv: 'XIAOMI_API_KEY',
    baseUrlEnv: 'XIAOMI_BASE_URL',
    baseUrl: 'https://token-plan-cn.xiaomimimo.com/v1',
    models: ['mimo-v2.6-pro', 'mimo-v2.6-flash'],
    plan: true
  },
  {
    id: 'minimax-m-plan',
    provider: 'minimax-cn',
    keyEnv: 'MINIMAX_CN_API_KEY',
    baseUrlEnv: 'MINIMAX_CN_BASE_URL',
    // The Anthropic-shaped address MiniMax documents for M Plan keys; the engine's default is the older host.
    baseUrl: 'https://api.minimax.cn/anthropic',
    models: ['MiniMax-M4', 'MiniMax-M3.1-Flash'],
    plan: true
  },
  {
    id: 'deepseek',
    provider: 'deepseek',
    keyEnv: 'DEEPSEEK_API_KEY',
    baseUrlEnv: 'DEEPSEEK_BASE_URL',
    baseUrl: 'https://api.deepseek.com',
    models: ['deepseek-flash', 'deepseek-v4-pro'],
    plan: false
  }
] as const

/** sha256 of [id, plan, models] for each row above, as compact JSON. The web's twin test pins the
 *  same digest: when it has to change, the web's presets and that test need the same change. */
const TABLE_DIGEST = '3c0886fcd32a21007764a8e57c76cb66b746c7f318146dfaceb362b9323e1749'

describe('the own-key presets', () => {
  it('are exactly the vendors the user named, in order', () => {
    expect(OWN_KEY_PRESETS.map(preset => preset.id)).toEqual(VENDOR_TABLE.map(row => row.id))
  })

  it.each(VENDOR_TABLE)('$id talks to its documented address on the engine’s own provider', row => {
    const preset = ownKeyPreset(row.id)!

    expect({
      baseUrl: preset.baseUrl,
      baseUrlEnv: preset.baseUrlEnv,
      keyEnv: preset.keyEnv,
      models: preset.models,
      plan: preset.plan,
      provider: preset.provider
    }).toEqual({
      baseUrl: row.baseUrl,
      baseUrlEnv: row.baseUrlEnv,
      keyEnv: row.keyEnv,
      models: row.models,
      plan: row.plan,
      provider: row.provider
    })
    expect(preset.consoleUrl).toMatch(/^https:\/\//)
  })

  it('are the table the web’s own-key presets are pinned to (hc-1359)', () => {
    const shared = JSON.stringify(VENDOR_TABLE.map(row => [row.id, row.plan, row.models]))

    expect(createHash('sha256').update(shared).digest('hex')).toBe(TABLE_DIGEST)
  })

  it('shows every preset’s provider in the China-first picker (tencent-tokenplan was missing)', () => {
    for (const preset of OWN_KEY_PRESETS) {
      expect(DOMESTIC_PROVIDER_SLUGS.has(preset.provider)).toBe(true)
      expect(isPickerVisibleProvider(preset.provider)).toBe(true)
    }
  })

  it('maps a configured provider back to its preset, and nothing else', () => {
    expect(presetForProvider('KIMI-CODING')?.id).toBe('kimi-code')
    expect(presetForProvider(MANAGED_PROVIDER_SLUG)).toBeNull()
    expect(presetForProvider('openrouter')).toBeNull()
    expect(presetForProvider('')).toBeNull()
  })
})

describe('the key a user pastes', () => {
  it.each([
    ['aliyun-token-plan', 'sk-sp-abc', true],
    ['aliyun-token-plan', 'sk-abc', false],
    ['tencent-token-plan', 'sk-tp-abc', true],
    ['kimi-code', 'sk-kimi-abc', true],
    ['kimi-code', 'sk-moonshot', false],
    ['mimo-token-plan', 'tp-abc', true],
    ['mimo-token-plan', 'ttp-abc', true],
    ['mimo-token-plan', 'sk-abc', false],
    ['minimax-m-plan', 'sk-cp-abc', true],
    ['minimax-m-plan', 'sk-api-abc', false],
    // Vendors that document no prefix never get the hint.
    ['glm-coding-plan', 'abc.def', true],
    ['deepseek', 'sk-anything', true],
    // Nothing typed yet is not a wrong key.
    ['aliyun-token-plan', '   ', true]
  ] as const)('%s with %s looks right: %s', (id, key, looksRight) => {
    expect(keyLooksLikePreset(ownKeyPreset(id)!, key)).toBe(looksRight)
  })

  it('goes to .env with the plan’s address; an empty key keeps the saved one', () => {
    const preset = ownKeyPreset('mimo-token-plan')!

    expect(ownKeyEnvWrites(preset, '  tp-new  ')).toEqual([
      { key: 'XIAOMI_API_KEY', value: 'tp-new' },
      { key: 'XIAOMI_BASE_URL', value: 'https://token-plan-cn.xiaomimimo.com/v1' }
    ])
    expect(ownKeyEnvWrites(preset, '')).toEqual([
      { key: 'XIAOMI_BASE_URL', value: 'https://token-plan-cn.xiaomimimo.com/v1' }
    ])
  })
})

describe('what an assistant runs on now', () => {
  it.each([
    // The relay, any tier alias, an old managed id: APEX's models.
    ['apex-flash', MANAGED_PROVIDER_SLUG],
    ['apex-pro', MANAGED_PROVIDER_SLUG],
    ['deepseek-v4-pro-APEX', 'custom'],
    ['', '']
  ])('%s on %s is APEX', (model, provider) => {
    expect(currentModelChoice(model, provider)).toEqual({ kind: 'apex' })
  })

  it('names the preset in use, or the provider for a model set up elsewhere', () => {
    expect(currentModelChoice('deepseek-flash', 'deepseek')).toEqual({
      kind: 'own',
      model: 'deepseek-flash',
      preset: ownKeyPreset('deepseek'),
      provider: 'deepseek'
    })
    expect(currentModelChoice('gpt-x', 'openrouter')).toEqual({
      kind: 'own',
      model: 'gpt-x',
      preset: null,
      provider: 'openrouter'
    })
  })
})

describe('which assistants the account’s setting covers', () => {
  it('is APEX and every assistant following APEX’s tier when several assistants are on', () => {
    expect(modelChoiceProfiles(true, undefined, 'default', ['apex-bot-2', 'apex-bot-3'], 'default')).toEqual([
      'default',
      'apex-bot-2',
      'apex-bot-3'
    ])
    // A follower's screen edits APEX's setting (useAccountModelScope), which covers the same set.
    expect(modelChoiceProfiles(true, 'default', 'apex-bot-2', ['apex-bot-2'], 'default')).toEqual([
      'default',
      'apex-bot-2'
    ])
  })

  it('is the window’s own assistant otherwise', () => {
    expect(modelChoiceProfiles(false, undefined, 'default', ['apex-bot-2'], 'default')).toEqual([undefined])
    // An assistant that keeps its own tier is edited where it reads it.
    expect(modelChoiceProfiles(true, 'dev-profile', 'dev-profile', ['apex-bot-2'], 'default')).toEqual(['dev-profile'])
  })
})

interface Call {
  kind: 'env' | 'model'
  profile: string | undefined
  value: ModelAssignmentRequest | { key: string; value: string }
}

function recordingWriter(answer: (body: ModelAssignmentRequest) => Partial<ModelAssignmentResponse> = () => ({})) {
  const calls: Call[] = []

  const writer: ModelChoiceWriter = {
    setEnv: async (key, value, profile) => {
      calls.push({ kind: 'env', profile, value: { key, value } })
    },
    setModel: async (body, profile) => {
      calls.push({ kind: 'model', profile, value: body })

      return { ok: true, ...answer(body) } as ModelAssignmentResponse
    }
  }

  return { calls, writer }
}

describe('the relay the account left', () => {
  beforeEach(() => localStorage.clear())

  it('is remembered at the switch, and nothing before', () => {
    expect(rememberedApexModel()).toBeNull()

    rememberApexModel({ model: 'apex-pro', provider: 'custom:local-(127.0.0.1:9)' })

    expect(rememberedApexModel()).toEqual({ model: 'apex-pro', provider: 'custom:local-(127.0.0.1:9)' })
  })

  it('ignores a half-written memory', () => {
    localStorage.setItem('apex.desktop.own-key.apex-model', JSON.stringify({ provider: 'custom:x' }))

    expect(rememberedApexModel()).toBeNull()
  })
})

describe('finding the relay among the engine’s providers', () => {
  const RELAY = 'https://apex-nodes.com/relay/v1'

  it('goes by address, whatever the entry is called', () => {
    const rows = [
      { api_url: 'https://api.kimi.com/coding', slug: 'kimi-coding' },
      // OneClickSetup's entry: called APEX, on the account's relay.
      { api_url: `${RELAY}/`, slug: 'custom:apex' },
      { api_url: 'https://relay.example.test/v1', slug: 'custom:apex-nodes.com' }
    ]

    expect(relayProvider(rows, RELAY)).toBe('custom:apex')
    expect(relayProvider(rows, 'HTTPS://APEX-NODES.COM/relay/v1/')).toBe('custom:apex')
  })

  it('finds nothing without the relay’s address or a row on it', () => {
    const rows = [{ api_url: RELAY, slug: 'custom:apex-nodes.com' }]

    expect(relayProvider(rows, '')).toBeNull()
    expect(relayProvider(rows, 'http://127.0.0.1:7000/v1')).toBeNull()
    expect(relayProvider([{ api_url: null, slug: 'custom:apex-nodes.com' }], RELAY)).toBeNull()
  })
})

describe('what switching back assigns', () => {
  const remembered = { model: 'apex-pro', provider: 'custom:old-relay.example.test' }

  it('is the relay as the engine lists it now, on the model the account left', () => {
    expect(apexModelFor(remembered, 'custom:local-(127.0.0.1:9)')).toEqual({
      model: 'apex-pro',
      provider: 'custom:local-(127.0.0.1:9)'
    })
    expect(apexModelFor(null, 'custom:local-(127.0.0.1:9)')).toEqual({
      model: 'apex-flash',
      provider: 'custom:local-(127.0.0.1:9)'
    })
  })

  it('falls back to what was remembered, then to the shipped relay on the default tier', () => {
    expect(apexModelFor(remembered, null)).toEqual(remembered)
    expect(apexModelFor(null, null)).toEqual(DEFAULT_APEX_MODEL)
    expect(DEFAULT_APEX_MODEL).toEqual({ model: 'apex-flash', provider: MANAGED_PROVIDER_SLUG })
  })
})

describe('switching', () => {
  it('writes each assistant’s key and address before its model, so the engine can check the model', async () => {
    const { calls, writer } = recordingWriter()
    const preset = ownKeyPreset('kimi-code')!

    await switchToOwnKey(writer, { key: 'sk-kimi-1', model: 'kimi-for-coding', preset }, ['default', 'apex-bot-2'])

    expect(calls).toEqual(
      ['default', 'apex-bot-2'].flatMap(profile => [
        { kind: 'env', profile, value: { key: 'KIMI_API_KEY', value: 'sk-kimi-1' } },
        { kind: 'env', profile, value: { key: 'KIMI_BASE_URL', value: 'https://api.kimi.com/coding' } },
        { kind: 'model', profile, value: { model: 'kimi-for-coding', provider: 'kimi-coding', scope: 'main' } }
      ])
    )
  })

  it('stops at a selection-guard question, and confirms only when told to', async () => {
    const { calls, writer } = recordingWriter(body =>
      body.confirm_expensive_model ? {} : { confirm_message: 'This tier trains on your data.', confirm_required: true }
    )

    const preset = ownKeyPreset('deepseek')!

    await expect(switchToOwnKey(writer, { key: 'sk-1', model: 'deepseek-flash', preset }, [undefined])).rejects.toEqual(
      new ModelChoiceConfirmRequired('This tier trains on your data.')
    )

    await switchToOwnKey(writer, { confirmed: true, key: '', model: 'deepseek-flash', preset }, [undefined])

    expect(calls.filter(call => call.kind === 'model').map(call => call.value)).toEqual([
      { model: 'deepseek-flash', provider: 'deepseek', scope: 'main' },
      { confirm_expensive_model: true, model: 'deepseek-flash', provider: 'deepseek', scope: 'main' }
    ])
  })

  it('back to APEX is the relay on the default tier alias, for every assistant, and leaves the keys alone', async () => {
    const { calls, writer } = recordingWriter()

    await switchToApexModel(writer, ['default', 'apex-bot-2'])

    expect(calls).toEqual(
      ['default', 'apex-bot-2'].map(profile => ({
        kind: 'model',
        profile,
        value: { model: 'apex-flash', provider: MANAGED_PROVIDER_SLUG, scope: 'main' }
      }))
    )
  })
})
