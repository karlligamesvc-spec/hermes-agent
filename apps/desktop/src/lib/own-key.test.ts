import { beforeEach, describe, expect, it } from 'vitest'

import type { ModelAssignmentRequest, ModelAssignmentResponse } from '@/types/hermes'

import {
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
  recallApexModel,
  rememberApexModel,
  switchToApexModel,
  switchToOwnKey
} from './own-key'
import { DOMESTIC_PROVIDER_SLUGS, isPickerVisibleProvider, MANAGED_PROVIDER_SLUG } from './provider-allowlist'

/**
 * hc-1309: the six presets as the vendors documented them on 2026-11-29 (the
 * addresses re-read on each vendor's own docs site that day). Written out here,
 * not read from own-key-presets.json, so a typo in the table goes red.
 * tests/apex_overlay/test_own_key_presets.py checks the same addresses through
 * the real engine.
 */
const VENDOR_TABLE = [
  {
    id: 'aliyun-token-plan',
    // The engine's own Token Plan provider (mainland endpoint), not the older Coding Plan's.
    provider: 'alibaba-token-plan-cn',
    keyEnv: 'ALIBABA_TOKEN_PLAN_CN_API_KEY',
    baseUrlEnv: 'ALIBABA_TOKEN_PLAN_CN_BASE_URL',
    baseUrl: 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen3.7-plus',
    plan: true
  },
  {
    id: 'tencent-token-plan',
    provider: 'tencent-tokenplan',
    keyEnv: 'TOKENPLAN_API_KEY',
    baseUrlEnv: 'TOKENPLAN_BASE_URL',
    // The Anthropic-shaped address: the engine speaks Anthropic Messages to this provider.
    baseUrl: 'https://tokenhub.tencentmaas.com/plan/anthropic',
    defaultModel: 'tc-code-latest',
    plan: true
  },
  {
    id: 'kimi-code',
    provider: 'kimi-coding',
    keyEnv: 'KIMI_API_KEY',
    baseUrlEnv: 'KIMI_BASE_URL',
    // The Anthropic-shaped address: the engine's Kimi Code route appends /v1/messages itself.
    baseUrl: 'https://api.kimi.com/coding',
    defaultModel: 'kimi-for-coding',
    plan: true
  },
  {
    id: 'glm-coding-plan',
    provider: 'zai',
    keyEnv: 'GLM_API_KEY',
    baseUrlEnv: 'GLM_BASE_URL',
    baseUrl: 'https://open.bigmodel.cn/api/coding/paas/v4',
    defaultModel: 'glm-5.3',
    plan: true
  },
  {
    id: 'mimo-token-plan',
    provider: 'xiaomi',
    keyEnv: 'XIAOMI_API_KEY',
    baseUrlEnv: 'XIAOMI_BASE_URL',
    baseUrl: 'https://token-plan-cn.xiaomimimo.com/v1',
    defaultModel: 'mimo-v2.6-pro',
    plan: true
  },
  {
    id: 'deepseek',
    provider: 'deepseek',
    keyEnv: 'DEEPSEEK_API_KEY',
    baseUrlEnv: 'DEEPSEEK_BASE_URL',
    baseUrl: 'https://api.deepseek.com',
    defaultModel: 'deepseek-flash',
    plan: false
  }
] as const

describe('the six own-key presets', () => {
  it('are exactly the vendors the user named, in order', () => {
    expect(OWN_KEY_PRESETS.map(preset => preset.id)).toEqual(VENDOR_TABLE.map(row => row.id))
  })

  it.each(VENDOR_TABLE)('$id talks to its documented address on the engine’s own provider', row => {
    const preset = ownKeyPreset(row.id)!

    expect({
      baseUrl: preset.baseUrl,
      baseUrlEnv: preset.baseUrlEnv,
      defaultModel: preset.models[0],
      keyEnv: preset.keyEnv,
      plan: preset.plan,
      provider: preset.provider
    }).toEqual({
      baseUrl: row.baseUrl,
      baseUrlEnv: row.baseUrlEnv,
      defaultModel: row.defaultModel,
      keyEnv: row.keyEnv,
      plan: row.plan,
      provider: row.provider
    })
    expect(preset.consoleUrl).toMatch(/^https:\/\//)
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

  it('is the shipped relay on the default tier until one is remembered', () => {
    expect(recallApexModel()).toEqual({ model: 'apex-flash', provider: MANAGED_PROVIDER_SLUG })
    expect(DEFAULT_APEX_MODEL).toEqual({ model: 'apex-flash', provider: MANAGED_PROVIDER_SLUG })
  })

  it('is what was remembered at the switch', () => {
    rememberApexModel({ model: 'apex-pro', provider: 'custom:local-(127.0.0.1:9)' })

    expect(recallApexModel()).toEqual({ model: 'apex-pro', provider: 'custom:local-(127.0.0.1:9)' })
  })

  it('ignores a half-written memory', () => {
    localStorage.setItem('apex.desktop.own-key.apex-model', JSON.stringify({ provider: 'custom:x' }))

    expect(recallApexModel()).toEqual(DEFAULT_APEX_MODEL)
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
