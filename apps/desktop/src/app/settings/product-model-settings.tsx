/**
 * hc-1309: Settings › 模型 for an APEX account in product mode — chat on
 * 「APEX 模型（自动）」 or on the user's own key, switched either way at any time.
 *
 * Two cards. 「APEX 模型（自动）」 says whether it is in use, else offers to switch
 * back. 「用我自己的 Key」 picks one of the six vendors (lib/own-key.ts), takes the
 * key, a model and, for a Token Plan, shows that vendor's plan terms before
 * 「保存并使用」. The setting is the account's: with several assistants it is
 * written to APEX and every assistant that follows APEX's tier, the way the tier
 * is (hc-1080, K3); the page says so.
 *
 * After a switch the on-screen conversation is moved at once (`config.set model
 * reset`: drop any pin, adopt the profile's model). Every other one follows on
 * its next turn: the engine adopts a config.yaml model change at turn start, and
 * apex_overlay/main_thread_model.py keeps a resumed one thread from pinning
 * the model it last used.
 */

import { useStore } from '@nanostores/react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { getEnvVars, getGlobalModelInfo, getGlobalModelOptions, setEnvVar, setModelAssignment } from '@/hermes'
import { useI18n } from '@/i18n'
import { type OwnKeyCopy, useOwnKeyCopy } from '@/i18n/own-key'
import { openExternalLink } from '@/lib/external-link'
import { triggerHaptic } from '@/lib/haptics'
import { Sparkles } from '@/lib/icons'
import {
  type ApexModel,
  apexModelFor,
  currentModelChoice,
  type CurrentModelChoice,
  keyLooksLikePreset,
  ModelChoiceConfirmRequired,
  modelChoiceProfiles,
  type ModelChoiceWriter,
  OWN_KEY_PRESETS,
  type OwnKeyChoice,
  type OwnKeyPreset,
  type OwnKeyPresetId,
  relayProvider,
  rememberApexModel,
  rememberedApexModel,
  switchToApexModel,
  switchToOwnKey
} from '@/lib/own-key'
import { queryClient } from '@/lib/query-client'
import { cn } from '@/lib/utils'
import { confirm } from '@/store/confirm'
import { activeGatewayProfileKey, requestGatewayForProfile } from '@/store/gateway'
import { notify, notifyError } from '@/store/notifications'
import { $activeGatewayProfile } from '@/store/profile'
import { $activeSessionId } from '@/store/session'
import { $settingsScopeProfile } from '@/store/settings-scope'
import {
  $botRoster,
  APEX_PROFILE,
  followsApexTier,
  useAccountModelScope,
  useMultiBotMode
} from '@/store/single-thread-bots'

import { useOnProfileSwitch } from '../hooks/use-on-profile-switch'

import { ListRow, Pill, SectionHeading, SettingsContent } from './primitives'
import { SETTINGS_MODEL_ROUTE } from './product-settings'

const OTHER_MODEL = '__other__'

const WRITER: ModelChoiceWriter = {
  setEnv: (key, value, profile) => setEnvVar(key, value, profile),
  setModel: (body, profile) => setModelAssignment(body, profile)
}

/** Move the on-screen conversation now; any other one adopts the setting on its next turn. */
async function moveLiveConversation(): Promise<void> {
  const sessionId = $activeSessionId.get()

  if (!sessionId) {
    return
  }

  try {
    await requestGatewayForProfile(activeGatewayProfileKey(), 'config.set', {
      key: 'model',
      session_id: sessionId,
      value: 'reset'
    })
  } catch {
    // Best effort: the engine's turn-start config sync makes the same move on the next message.
  }
}

/**
 * The relay's provider as this assistant's engine lists it, found by the
 * account's relay address. Null when either read fails; the switch then uses
 * what was remembered.
 */
async function relaySlug(scope: null | string | undefined): Promise<null | string> {
  try {
    const [status, options] = await Promise.all([
      window.hermesDesktop?.managed?.status(),
      getGlobalModelOptions(undefined, scope)
    ])

    return relayProvider(options.providers ?? [], status?.baseUrl ?? '')
  } catch {
    return null
  }
}

/** The profiles the setting is written to, and whether the page should say it is shared. */
function useModelChoiceTargets() {
  const scopeProfile = useStore($settingsScopeProfile)
  const scope = useAccountModelScope(scopeProfile)
  const multiBot = useMultiBotMode()
  const active = useStore($activeGatewayProfile)
  const roster = useStore($botRoster)

  const profiles = useMemo(
    () =>
      modelChoiceProfiles(
        multiBot,
        scope,
        active,
        roster.filter(followsApexTier).map(bot => bot.profile),
        APEX_PROFILE
      ),
    [active, multiBot, roster, scope]
  )

  return { profiles, scope, shared: profiles.length > 1 }
}

/** 用量's 对话模型 row (an APEX account): what the chats run on now, and the way to 模型. */
export function ModelChoiceUsageRow() {
  const copy = useOwnKeyCopy()
  const navigate = useNavigate()
  const { scope } = useModelChoiceTargets()
  const [current, setCurrent] = useState<CurrentModelChoice | null>(null)

  useEffect(() => {
    let live = true

    void (async () => {
      try {
        const info = await getGlobalModelInfo(scope)

        if (live) {
          setCurrent(currentModelChoice(info.model, info.provider))
        }
      } catch {
        // Unread: the row still opens 模型, which says it could not read the setting and offers a retry.
      }
    })()

    return () => {
      live = false
    }
  }, [scope])

  const own = current?.kind === 'own' ? current : null
  const vendor = own && (own.preset ? copy.vendorNames[own.preset.id] : own.provider)

  return (
    <ListRow
      action={
        <Button onClick={() => navigate(SETTINGS_MODEL_ROUTE)} size="sm" type="button" variant="outline">
          {own ? copy.usageRowChange : copy.useOwnKeyAction}
        </Button>
      }
      description={current ? (vendor ? copy.usageRowOwn(vendor) : copy.apexTitle) : undefined}
      title={copy.usageRowTitle}
    />
  )
}

export function ProductModelSettings() {
  const { t } = useI18n()
  const copy = useOwnKeyCopy()
  const { profiles, scope, shared } = useModelChoiceTargets()
  const [current, setCurrent] = useState<CurrentModelChoice | null>(null)
  // The relay as configured right now, remembered when the account leaves it (see rememberApexModel).
  const [apexNow, setApexNow] = useState<ApexModel | null>(null)
  const [savedKeys, setSavedKeys] = useState<ReadonlySet<string>>(() => new Set())
  const [loadFailed, setLoadFailed] = useState(false)
  const [busy, setBusy] = useState<'apex' | 'own' | null>(null)
  // A read still in flight when the page re-scopes must not paint the previous assistant's setting.
  const epoch = useRef(0)

  const load = useCallback(async () => {
    const mine = ++epoch.current
    setLoadFailed(false)

    try {
      const [info, env] = await Promise.all([
        getGlobalModelInfo(scope),
        getEnvVars(scope).catch(() => ({}) as Awaited<ReturnType<typeof getEnvVars>>)
      ])

      if (mine === epoch.current) {
        const choice = currentModelChoice(info.model, info.provider)
        setCurrent(choice)
        setApexNow(
          choice.kind === 'apex' && info.provider && info.model ? { model: info.model, provider: info.provider } : null
        )
        setSavedKeys(new Set(Object.entries(env).flatMap(([name, info]) => (info?.is_set ? [name] : []))))
      }
    } catch {
      if (mine === epoch.current) {
        setLoadFailed(true)
      }
    }
  }, [scope])

  useEffect(() => {
    void load()
  }, [load])

  useOnProfileSwitch(() => {
    setCurrent(null)
    void load()
  })

  const switched = async (message: string) => {
    await moveLiveConversation()
    void queryClient.invalidateQueries({ queryKey: ['model-options'] })
    triggerHaptic('success')
    notify({ kind: 'success', message })
    await load()
  }

  const chooseApex = async () => {
    setBusy('apex')

    try {
      await switchToApexModel(WRITER, profiles, apexModelFor(rememberedApexModel(), await relaySlug(scope)))
      await switched(copy.savedApex)
    } catch (error) {
      notifyError(error, copy.saveFailed)
    } finally {
      setBusy(null)
    }
  }

  const chooseOwnKey = async (choice: OwnKeyChoice) => {
    setBusy('own')

    if (apexNow) {
      rememberApexModel(apexNow)
    }

    try {
      try {
        await switchToOwnKey(WRITER, choice, profiles)
      } catch (error) {
        if (!(error instanceof ModelChoiceConfirmRequired)) {
          throw error
        }

        const ok = await confirm({
          confirmLabel: copy.confirmLabel,
          description: error.confirmMessage,
          title: copy.confirmTitle
        })

        if (!ok) {
          return
        }

        await switchToOwnKey(WRITER, { ...choice, confirmed: true }, profiles)
      }

      await switched(copy.savedOwn(copy.vendorNames[choice.preset.id]))
    } catch (error) {
      notifyError(error, copy.saveFailed)
    } finally {
      setBusy(null)
    }
  }

  return (
    <SettingsContent>
      <div data-testid="product-model-settings">
        <SectionHeading icon={Sparkles} title={copy.title} />
        <p className="p5-section-intro">{copy.intro}</p>
        {shared && <p className="mt-1.5 text-xs leading-5 text-(--ui-text-tertiary)">{copy.sharedNote}</p>}
        {loadFailed && (
          <div className="mt-3 flex items-center gap-2 text-xs text-destructive">
            <span>{copy.loadFailed}</span>
            <Button onClick={() => void load()} size="sm" variant="textStrong">
              {t.common.retry}
            </Button>
          </div>
        )}
        <ApexCard busy={busy} copy={copy} current={current} onUseApex={() => void chooseApex()} />
        <OwnKeyCard
          busy={busy}
          copy={copy}
          current={current}
          onSave={choice => void chooseOwnKey(choice)}
          savedKeys={savedKeys}
        />
      </div>
    </SettingsContent>
  )
}

function CardHeader({ inUse, inUseLabel, title }: { inUse: boolean; inUseLabel: string; title: string }) {
  return (
    <div className="flex items-center gap-2">
      <div className="p5-row-title">{title}</div>
      {inUse && <Pill tone="primary">{inUseLabel}</Pill>}
    </div>
  )
}

function ApexCard({
  busy,
  copy,
  current,
  onUseApex
}: {
  busy: 'apex' | 'own' | null
  copy: OwnKeyCopy
  current: CurrentModelChoice | null
  onUseApex: () => void
}) {
  const inUse = current?.kind === 'apex'

  return (
    <section className="p5-card mt-3.5 grid gap-2 py-3.5" data-apex-model-choice="apex">
      <CardHeader inUse={inUse} inUseLabel={copy.current} title={copy.apexTitle} />
      <p className="p5-row-desc">{copy.apexDescription}</p>
      {current?.kind === 'own' && (
        <Button
          className="w-fit"
          disabled={busy !== null}
          onClick={onUseApex}
          size="sm"
          type="button"
          variant="outline"
        >
          {busy === 'apex' ? copy.saving : copy.useApex}
        </Button>
      )}
    </section>
  )
}

function ownLine(copy: OwnKeyCopy, current: CurrentModelChoice | null): null | string {
  if (current?.kind !== 'own') {
    return null
  }

  return current.preset
    ? `${copy.vendorNames[current.preset.id]} · ${current.model}`
    : copy.otherProvider(current.provider || current.model)
}

function OwnKeyCard({
  busy,
  copy,
  current,
  onSave,
  savedKeys
}: {
  busy: 'apex' | 'own' | null
  copy: OwnKeyCopy
  current: CurrentModelChoice | null
  onSave: (choice: OwnKeyChoice) => void
  savedKeys: ReadonlySet<string>
}) {
  const inUse = current?.kind === 'own'
  const line = ownLine(copy, current)

  return (
    <section className="p5-card mt-3 grid gap-2 py-3.5" data-apex-model-choice="own">
      <CardHeader inUse={inUse} inUseLabel={copy.current} title={copy.ownTitle} />
      <p className="p5-row-desc">{copy.ownDescription}</p>
      <p className="p5-row-desc">{copy.toolsNote}</p>
      {line && (
        <p className="text-xs leading-5 text-foreground" data-own-key-current="">
          {line}
        </p>
      )}
      {/* Remounted when the setting in use arrives or changes, so the form opens on that vendor and model. */}
      <OwnKeyForm
        busy={busy}
        copy={copy}
        current={current}
        key={formKey(current)}
        onSave={onSave}
        savedKeys={savedKeys}
      />
    </section>
  )
}

function formKey(current: CurrentModelChoice | null): string {
  return current?.kind === 'own' ? `${current.provider}:${current.model}` : (current?.kind ?? 'loading')
}

/** The vendor and model the form opens on: the setting in use when it is a preset, else the first preset. */
function initialChoice(current: CurrentModelChoice | null): { model: string; other: string; preset: OwnKeyPreset } {
  const preset = (current?.kind === 'own' && current.preset) || OWN_KEY_PRESETS[0]

  if (current?.kind !== 'own' || current.preset !== preset) {
    return { model: '', other: '', preset }
  }

  return preset.models.includes(current.model)
    ? { model: current.model, other: '', preset }
    : { model: OTHER_MODEL, other: current.model, preset }
}

function OwnKeyForm({
  busy,
  copy,
  current,
  onSave,
  savedKeys
}: {
  busy: 'apex' | 'own' | null
  copy: OwnKeyCopy
  current: CurrentModelChoice | null
  onSave: (choice: OwnKeyChoice) => void
  savedKeys: ReadonlySet<string>
}) {
  const [initial] = useState(() => initialChoice(current))
  const [presetId, setPresetId] = useState<OwnKeyPresetId>(initial.preset.id)
  const [key, setKey] = useState('')
  const [modelPick, setModelPick] = useState(initial.model)
  const [otherModel, setOtherModel] = useState(initial.other)
  const preset = OWN_KEY_PRESETS.find(candidate => candidate.id === presetId) ?? OWN_KEY_PRESETS[0]

  const pick = (id: OwnKeyPresetId) => {
    setPresetId(id)
    setKey('')
    setModelPick('')
    setOtherModel('')
  }

  const selectedModel = modelPick || preset.models[0]
  const model = selectedModel === OTHER_MODEL ? otherModel.trim() : selectedModel
  const keySaved = savedKeys.has(preset.keyEnv)
  const ready = Boolean(model) && (Boolean(key.trim()) || keySaved) && busy === null

  return (
    <div className="mt-1 grid gap-3">
      <div aria-label={copy.vendor} className="flex flex-wrap gap-1.5" role="radiogroup">
        {OWN_KEY_PRESETS.map(candidate => (
          <Button
            aria-checked={candidate.id === preset.id}
            data-own-key-preset={candidate.id}
            key={candidate.id}
            onClick={() => pick(candidate.id)}
            role="radio"
            size="sm"
            type="button"
            variant={candidate.id === preset.id ? 'default' : 'outline'}
          >
            {copy.vendorNames[candidate.id]}
          </Button>
        ))}
      </div>
      <KeyField copy={copy} keySaved={keySaved} onChange={setKey} preset={preset} value={key} />
      <ModelField
        copy={copy}
        onOtherChange={setOtherModel}
        onPick={setModelPick}
        otherModel={otherModel}
        preset={preset}
        value={selectedModel}
      />
      <div className="text-[0.6875rem] leading-4 text-(--ui-text-tertiary)">
        {copy.address}: <span className="font-mono">{preset.baseUrl}</span>
      </div>
      <PlanTerms copy={copy} preset={preset} />
      <Button
        className="w-fit"
        data-own-key-save=""
        disabled={!ready}
        onClick={() => onSave({ key, model, preset })}
        size="sm"
        type="button"
      >
        {busy === 'own' ? copy.saving : copy.save}
      </Button>
    </div>
  )
}

function KeyField({
  copy,
  keySaved,
  onChange,
  preset,
  value
}: {
  copy: OwnKeyCopy
  keySaved: boolean
  onChange: (value: string) => void
  preset: OwnKeyPreset
  value: string
}) {
  const wrongShape = !keyLooksLikePreset(preset, value)

  return (
    <label className="grid gap-1.5">
      <span className="flex items-center justify-between gap-2 text-xs font-medium text-foreground">
        {copy.key}
        <Button
          className="h-auto p-0 text-xs"
          onClick={() => openExternalLink(preset.consoleUrl)}
          size="inline"
          type="button"
          variant="link"
        >
          {copy.getKey}
        </Button>
      </span>
      <Input
        autoComplete="off"
        data-own-key-input=""
        onChange={event => onChange(event.target.value)}
        placeholder={copy.keyPlaceholder}
        spellCheck={false}
        type="password"
        value={value}
      />
      {keySaved && !value && <span className="text-xs leading-5 text-(--ui-text-tertiary)">{copy.keySaved}</span>}
      {wrongShape && (
        <span className="text-xs leading-5 text-destructive" data-own-key-shape-hint="">
          {copy.keyPrefixHint(preset.keyPrefixes.join(' / '))}
        </span>
      )}
    </label>
  )
}

function ModelField({
  copy,
  onOtherChange,
  onPick,
  otherModel,
  preset,
  value
}: {
  copy: OwnKeyCopy
  onOtherChange: (value: string) => void
  onPick: (value: string) => void
  otherModel: string
  preset: OwnKeyPreset
  value: string
}) {
  return (
    <div className="grid gap-1.5">
      <span className="text-xs font-medium text-foreground">{copy.model}</span>
      <Select onValueChange={onPick} value={value}>
        <SelectTrigger aria-label={copy.model} className="w-64" data-own-key-model="">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {preset.models.map(model => (
            <SelectItem key={model} value={model}>
              {model}
            </SelectItem>
          ))}
          <SelectItem value={OTHER_MODEL}>{copy.otherModel}</SelectItem>
        </SelectContent>
      </Select>
      {value === OTHER_MODEL && (
        <Input
          aria-label={copy.otherModelPlaceholder}
          className="w-64"
          onChange={event => onOtherChange(event.target.value)}
          placeholder={copy.otherModelPlaceholder}
          spellCheck={false}
          value={otherModel}
        />
      )}
    </div>
  )
}

function PlanTerms({ copy, preset }: { copy: OwnKeyCopy; preset: OwnKeyPreset }) {
  if (!preset.plan) {
    return <p className="text-xs leading-5 text-(--ui-text-tertiary)">{copy.payAsYouGo}</p>
  }

  return (
    <div
      className={cn(
        'grid gap-1 rounded-md border border-(--ui-stroke-tertiary) bg-(--ui-bg-tertiary)/40 px-3 py-2',
        'text-xs leading-5 text-foreground'
      )}
      data-own-key-terms={preset.id}
      role="note"
    >
      <span className="font-medium">{copy.termsTitle}</span>
      <span>{copy.termsCommon}</span>
      {copy.termsVendor[preset.id] && <span>{copy.termsVendor[preset.id]}</span>}
    </div>
  )
}
