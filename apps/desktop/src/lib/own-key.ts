/**
 * hc-1309: an APEX account may chat on its own model key (Settings › 模型 in
 * product mode). Six presets, the vendors the user named on 2026-11-29: the
 * Token Plans of 阿里云百炼, 腾讯云, Kimi Code, 智谱 GLM Coding Plan and 小米 MiMo,
 * plus DeepSeek's pay-as-you-go key. hc-1326 added MiniMax's M Plan (China).
 *
 * Each preset is a provider the engine already knows (hermes_cli/auth.py and
 * plugins/model-providers/), so the engine keeps its own handling of that
 * vendor: Kimi Code's `api.kimi.com/coding` route with the engine's own
 * User-Agent (the vendor counts a changed one as a violation), Anthropic
 * Messages for Kimi, Tencent's Token Plan and MiniMax (Bearer auth, MiniMax's
 * own thinking blocks sent back each turn), the DashScope profile and its
 * reasoning retries for Alibaba's Token Plan. What a preset adds is the plan's
 * address: a plan key works only on the plan's own host, never on the vendor's
 * pay-as-you-go one.
 * The engine reads that address from the provider's `<PROVIDER>_BASE_URL`; the
 * `base_url` field of /api/model/set is honored only for custom endpoints, so
 * it is written to `.env` beside the key, and the engine copies the resolved
 * address into `model.base_url` when the model is set. The table lives in
 * own-key-presets.json, which tests/apex_overlay/test_own_key_presets.py drives
 * through the real engine against the vendors' documented addresses.
 *
 * Chat on the user's key goes straight to the vendor: no APEX relay, no weekly
 * credit. The platform tools (video, voice, social data, drafts) keep the
 * account's key, which the main process injects at spawn from the stored
 * credential, not from config.yaml (electron/apex-platform-tools.ts), so they
 * go on counting against the week. 「APEX 模型（自动）」 is the managed relay as
 * the account left it (remembered at the switch), else on the default tier
 * alias; the relay then picks the tier (hc-1037).
 */

import { MANAGED_PROVIDER_SLUG } from '@/lib/provider-allowlist'
import { readJson, writeJson } from '@/lib/storage'
import type { ModelAssignmentRequest, ModelAssignmentResponse } from '@/types/hermes'

import { assistantModelChoice, DEFAULT_MODEL_TIER, MODEL_TIER_ALIAS } from './model-tiers'
import presets from './own-key-presets.json'

export type OwnKeyPresetId =
  | 'aliyun-token-plan'
  | 'deepseek'
  | 'glm-coding-plan'
  | 'kimi-code'
  | 'mimo-token-plan'
  | 'minimax-m-plan'
  | 'tencent-token-plan'

export interface OwnKeyPreset {
  id: OwnKeyPresetId
  /** The engine's provider slug. */
  provider: string
  /** The `.env` variable the engine reads the key from, first in the provider's list. */
  keyEnv: string
  /** The `.env` variable that overrides the provider's address. */
  baseUrlEnv: string
  /** The vendor's documented address for this key. */
  baseUrl: string
  /** Model ids the vendor lists for this key; the first is the default. */
  models: readonly string[]
  /** A subscription plan whose terms limit where it may be used (the notice shows for these). */
  plan: boolean
  /** Prefixes the vendor documents for this key; a key without one gets a hint, never a refusal. */
  keyPrefixes: readonly string[]
  /** Where the user creates or copies the key. */
  consoleUrl: string
}

export const OWN_KEY_PRESETS: readonly OwnKeyPreset[] = presets as readonly OwnKeyPreset[]

export function ownKeyPreset(id: null | string | undefined): OwnKeyPreset | null {
  return OWN_KEY_PRESETS.find(preset => preset.id === id) ?? null
}

/** The preset a configured provider belongs to; null for the relay or any other provider. */
export function presetForProvider(provider: null | string | undefined): OwnKeyPreset | null {
  const slug = String(provider || '')
    .trim()
    .toLowerCase()

  return OWN_KEY_PRESETS.find(preset => preset.provider === slug) ?? null
}

/** What an assistant runs on now: APEX's models (the relay, any tier or old id), or the user's own model. */
export type CurrentModelChoice =
  { kind: 'apex' } | { kind: 'own'; model: string; preset: null | OwnKeyPreset; provider: string }

export function currentModelChoice(
  model: null | string | undefined,
  provider: null | string | undefined
): CurrentModelChoice {
  if (assistantModelChoice(model, provider).kind === 'tier') {
    return { kind: 'apex' }
  }

  return {
    kind: 'own',
    model: String(model || ''),
    preset: presetForProvider(provider),
    provider: String(provider || '')
  }
}

/**
 * The assistants the account's model setting is written to. With several
 * assistants (hc-1077) and APEX's setting on screen, APEX and every assistant
 * that follows APEX's tier (hc-1080, `followsApexTier`); otherwise the one the
 * page is scoped to, `undefined` for the window's own.
 */
export function modelChoiceProfiles(
  multiBot: boolean,
  scope: string | undefined,
  activeProfile: string,
  followers: readonly string[],
  apexProfile: string
): readonly (string | undefined)[] {
  if (multiBot && (scope ?? activeProfile) === apexProfile) {
    return [apexProfile, ...followers.filter(profile => profile !== apexProfile)]
  }

  return [scope]
}

/** False only when the vendor documents a prefix and the key has none of them. */
export function keyLooksLikePreset(preset: OwnKeyPreset, key: string): boolean {
  const trimmed = key.trim()

  return !trimmed || preset.keyPrefixes.length === 0 || preset.keyPrefixes.some(prefix => trimmed.startsWith(prefix))
}

/** What one assistant's `.env` gets: the address always, the key when a new one was typed. */
export function ownKeyEnvWrites(preset: OwnKeyPreset, key: string): Array<{ key: string; value: string }> {
  const trimmed = key.trim()

  return [
    ...(trimmed ? [{ key: preset.keyEnv, value: trimmed }] : []),
    { key: preset.baseUrlEnv, value: preset.baseUrl }
  ]
}

export interface ModelChoiceWriter {
  setEnv: (key: string, value: string, profile?: string) => Promise<unknown>
  setModel: (body: ModelAssignmentRequest, profile?: string) => Promise<ModelAssignmentResponse>
}

/** The selection guard asked first (an expensive or data-training tier); nothing was written for that assistant. */
export class ModelChoiceConfirmRequired extends Error {
  constructor(readonly confirmMessage: string) {
    super(confirmMessage)
  }
}

async function assignMain(
  writer: ModelChoiceWriter,
  body: ModelAssignmentRequest,
  profile: string | undefined
): Promise<ModelAssignmentResponse> {
  const result = await writer.setModel(body, profile)

  if (result.confirm_required) {
    throw new ModelChoiceConfirmRequired(result.confirm_message || '')
  }

  return result
}

export interface OwnKeyChoice {
  preset: OwnKeyPreset
  /** A newly typed key, or '' to keep the one already saved. */
  key: string
  model: string
  /** Confirm a selection-guard warning the user has seen. */
  confirmed?: boolean
}

/**
 * Point every assistant the account's model setting covers at the user's key:
 * the `.env` entries first (the model check needs the key and the address), then
 * the main model. `profiles` is the account's assistants (one `undefined` for
 * the window's own when there is only one).
 */
export async function switchToOwnKey(
  writer: ModelChoiceWriter,
  choice: OwnKeyChoice,
  profiles: readonly (string | undefined)[]
): Promise<void> {
  const writes = ownKeyEnvWrites(choice.preset, choice.key)

  for (const profile of profiles) {
    for (const write of writes) {
      await writer.setEnv(write.key, write.value, profile)
    }

    await assignMain(
      writer,
      {
        model: choice.model,
        provider: choice.preset.provider,
        scope: 'main',
        ...(choice.confirmed ? { confirm_expensive_model: true } : {})
      },
      profile
    )
  }
}

/** What 「APEX 模型（自动）」 is assigned as: the managed relay's provider and the model it ran. */
export interface ApexModel {
  model: string
  provider: string
}

/** The relay as the account's config names it everywhere APEX ships (MANAGED_PROVIDER_SLUG), on the default tier. */
export const DEFAULT_APEX_MODEL: ApexModel = {
  model: MODEL_TIER_ALIAS[DEFAULT_MODEL_TIER],
  provider: MANAGED_PROVIDER_SLUG
}

const APEX_MODEL_STORAGE_KEY = 'apex.desktop.own-key.apex-model'

/**
 * Remember the relay's provider and model the moment the account leaves it, so
 * switching back keeps the model the account was on. Only a hint: the page may
 * not have read the setting yet, and a quit can lose it before it reaches disk.
 */
export function rememberApexModel(model: ApexModel): void {
  writeJson(APEX_MODEL_STORAGE_KEY, model)
}

/** The relay the account left, when this machine still remembers it. */
export function rememberedApexModel(): ApexModel | null {
  const stored = readJson<Partial<ApexModel>>(APEX_MODEL_STORAGE_KEY)
  const provider = String(stored?.provider || '').trim()
  const model = String(stored?.model || '').trim()

  return provider && model ? { model, provider } : null
}

/** A provider as the engine's model options list it; a custom endpoint carries its address. */
export interface ProviderRow {
  api_url?: null | string
  slug: string
}

const endpoint = (url: null | string | undefined) =>
  String(url || '')
    .trim()
    .replace(/\/+$/, '')
    .toLowerCase()

/**
 * The provider the engine registered for the account's relay, found by address.
 * The name cannot be trusted: an engine names a custom endpoint after its host
 * (`custom:apex-nodes.com`, `custom:local-(127.0.0.1:7000)` for a local relay)
 * and OneClickSetup called its entry `APEX`.
 */
export function relayProvider(rows: readonly ProviderRow[], relayBaseUrl: string): null | string {
  const relay = endpoint(relayBaseUrl)

  if (!relay) {
    return null
  }

  return rows.find(row => row.slug && endpoint(row.api_url) === relay)?.slug ?? null
}

/**
 * What 「切回 APEX 模型（自动）」 assigns: the relay's entry as the engine lists it
 * now, else the one remembered at the switch, else the shipped name; on the
 * model the account left, else the default tier.
 */
export function apexModelFor(remembered: ApexModel | null, relaySlug: null | string): ApexModel {
  return {
    model: remembered?.model || DEFAULT_APEX_MODEL.model,
    provider: relaySlug || remembered?.provider || DEFAULT_APEX_MODEL.provider
  }
}

/** 「APEX 模型（自动）」: back on the managed relay, for every assistant the setting covers. */
export async function switchToApexModel(
  writer: ModelChoiceWriter,
  profiles: readonly (string | undefined)[],
  apex: ApexModel = DEFAULT_APEX_MODEL
): Promise<void> {
  for (const profile of profiles) {
    await assignMain(writer, { model: apex.model, provider: apex.provider, scope: 'main' }, profile)
  }
}
