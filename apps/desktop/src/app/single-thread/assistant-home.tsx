/**
 * hc-1353 助手主页: with `desktop_features.assistant_home` on (store/assistant-home.ts), the pill
 * over the conversation can be pressed, and opens the home of the assistant on screen — three
 * things about it, read from what the app already knows:
 *
 * - 分工: the role its first-open questions (hc-1079) left in `ui_meta['apex-intake']`; APEX takes
 *   anything.
 * - 现在: what its sidebar row says (bot-status.ts): waiting for the user, working, or its last line.
 * - 定时运行: its scheduled runs, read when the home opens, soonest first, with the way to the page
 *   that manages them. Read-only here: pausing, editing and deleting stay on that page.
 *
 * Nothing is written and nothing is kept: closing the home drops what it read.
 */

import { useStore } from '@nanostores/react'
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router'

import { ApexAvatar } from '@/components/apex-avatar'
import type { ApexAvatarShape } from '@/components/apex-avatar-look'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { type CronJob, getCronJobs } from '@/hermes'
import { useI18n } from '@/i18n'
import { type AssistantHomeCopy, useAssistantHomeCopy } from '@/i18n/single-thread-assistant-home'
import { BOT_INTAKE_META_KEY, parseBotIntakeRecord } from '@/store/bot-intake'
import { $botRoster, $currentBot, APEX_PROFILE, type ApexBot, botFor } from '@/store/single-thread-bots'

import { CRON_ROUTE, navigateToWorkspacePage } from '../routes'

import { type BotIntakeCopy, useBotIntakeCopy } from './bot-intake-copy'
import { botRoleWork } from './bot-intake-status'
import { type BotRowStatus, useBotRowStatus } from './bot-status'

/** How many scheduled runs the home lists before 「还有 N 个」. */
export const HOME_RUNS_SHOWN = 3

const SECTION_LABEL_CLASS = 'm-0 text-[0.6875rem] font-medium tracking-wide text-(--ui-text-tertiary)'

interface Look {
  color?: string
  shape?: ApexAvatarShape
}

/** What the home says the assistant is for. */
export function homeRoleLine(bot: Pick<ApexBot, 'isApex' | 'uiMeta'>, copy: AssistantHomeCopy, intake: BotIntakeCopy) {
  if (bot.isApex) {
    return copy.roleApex
  }

  const record = parseBotIntakeRecord(bot.uiMeta[BOT_INTAKE_META_KEY])
  const work = record?.status === 'noted' ? botRoleWork(record.answers, intake) : ''

  if (work) {
    return work
  }

  return record?.status === 'undone' ? copy.roleUndone : copy.roleOpen
}

/** What the home says the assistant is doing: the headline, and a quieter line under it when there is one. */
export function homeNowLines(status: Pick<BotRowStatus, 'kind' | 'line'>, copy: AssistantHomeCopy) {
  switch (status.kind) {
    case 'waiting':
      // The row's own words name what it waits for (「等你确认」, 「等你决定」).
      return { detail: null, headline: status.line || copy.now.waiting }

    case 'working':

    case 'idle':
      return { detail: status.line, headline: copy.now[status.kind] }

    default:
      return { detail: null, headline: copy.now[status.kind] }
  }
}

function isOn(job: CronJob): boolean {
  return job.enabled && job.state !== 'paused'
}

function nextRunMs(job: CronJob): number {
  const ms = job.next_run_at ? Date.parse(job.next_run_at) : Number.NaN

  return Number.isNaN(ms) ? Number.POSITIVE_INFINITY : ms
}

/** Runs that are on first, the soonest of them first; paused ones after, in the order the engine lists them. */
export function homeRunsOrder(jobs: readonly CronJob[]): CronJob[] {
  return [...jobs].sort((a, b) => Number(isOn(b)) - Number(isOn(a)) || (isOn(a) ? nextRunMs(a) - nextRunMs(b) : 0))
}

/** 「12/11 09:00」 in the app's language; empty when the engine gave no usable time. */
export function homeNextRunTime(iso: null | string | undefined, locale: string, timeZone?: string): string {
  const ms = iso ? Date.parse(iso) : Number.NaN

  if (Number.isNaN(ms)) {
    return ''
  }

  return new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    hour: '2-digit',
    hourCycle: 'h23',
    minute: '2-digit',
    month: 'numeric',
    timeZone
  }).format(ms)
}

function runTitle(job: CronJob, copy: AssistantHomeCopy): string {
  return job.name?.trim() || job.prompt?.trim().split('\n')[0] || copy.untitledRun
}

type Runs = { status: 'failed' | 'loading' } | { jobs: CronJob[]; status: 'ready' }

const LOADING: Runs = { status: 'loading' }

/**
 * The assistant's scheduled runs, read once per opening. The read names the assistant's profile:
 * without one the engine lists every profile's runs, and during a switch the engine answering may
 * still be another assistant's. What was read for one assistant is never shown under another.
 */
function useHomeRuns(profile: string): Runs {
  const [read, setRead] = useState<null | { profile: string; runs: Runs }>(null)

  useEffect(() => {
    let live = true

    getCronJobs(profile).then(
      // An answer that is not a list (an older engine, an error body) is not "no runs".
      jobs =>
        live &&
        setRead({
          profile,
          runs: Array.isArray(jobs) ? { jobs: homeRunsOrder(jobs), status: 'ready' } : { status: 'failed' }
        }),
      () => live && setRead({ profile, runs: { status: 'failed' } })
    )

    return () => {
      live = false
    }
  }, [profile])

  return read?.profile === profile ? read.runs : LOADING
}

function RunsSection({ onOpenAll, profile }: { onOpenAll: () => void; profile: string }) {
  const copy = useAssistantHomeCopy()
  const { locale } = useI18n()
  const runs = useHomeRuns(profile)
  const jobs = runs.status === 'ready' ? runs.jobs : []
  const more = jobs.length - HOME_RUNS_SHOWN

  return (
    <section className="grid gap-1.5" data-assistant-home-runs={runs.status}>
      <p className={SECTION_LABEL_CLASS}>{copy.scheduledLabel}</p>
      {runs.status === 'loading' ? <p className="m-0 text-xs text-(--ui-text-tertiary)">{copy.scheduledLoading}</p> : null}
      {runs.status === 'failed' ? <p className="m-0 text-xs text-(--ui-text-tertiary)">{copy.scheduledFailed}</p> : null}
      {runs.status === 'ready' && jobs.length === 0 ? (
        <p className="m-0 text-xs text-(--ui-text-tertiary)">{copy.scheduledNone}</p>
      ) : null}
      {jobs.length > 0 ? (
        <ul className="m-0 grid list-none gap-1 p-0">
          {jobs.slice(0, HOME_RUNS_SHOWN).map(job => {
            const next = isOn(job) ? homeNextRunTime(job.next_run_at, locale) : ''

            return (
              <li
                className="flex items-baseline justify-between gap-3 text-[0.8125rem]"
                data-assistant-home-run={isOn(job) ? 'on' : 'off'}
                key={job.id}
              >
                <span className="min-w-0 truncate text-(--ui-text-primary)">{runTitle(job, copy)}</span>
                <span className="shrink-0 text-xs text-(--ui-text-tertiary)">
                  {isOn(job) ? (next ? copy.nextRun(next) : copy.scheduledOn) : copy.scheduledOff}
                </span>
              </li>
            )
          })}
        </ul>
      ) : null}
      {more > 0 ? <p className="m-0 text-xs text-(--ui-text-tertiary)">{copy.scheduledMore(more)}</p> : null}
      <Button className="justify-self-start px-0" onClick={onOpenAll} size="sm" type="button" variant="link">
        {copy.scheduledAll}
      </Button>
    </section>
  )
}

function AssistantHomePanel({ bot, look, name, onClose }: { bot: ApexBot; look: Look; name: string; onClose: () => void }) {
  const copy = useAssistantHomeCopy()
  const intake = useBotIntakeCopy()
  const navigate = useNavigate()
  // The home opens over the conversation on screen, so it reads what that assistant's row reads.
  const now = homeNowLines(useBotRowStatus(bot, { current: true, onScreen: true }), copy)

  return (
    <div className="grid gap-3.5 p-3.5" data-assistant-home={bot.profile}>
      <header className="flex items-center gap-2.5">
        <ApexAvatar className="size-9 shrink-0" {...look} />
        <h2 className="m-0 min-w-0 truncate text-[0.9375rem] font-semibold text-(--ui-text-primary)">{name}</h2>
      </header>
      <section className="grid gap-1" data-assistant-home-role="">
        <p className={SECTION_LABEL_CLASS}>{copy.roleLabel}</p>
        <p className="m-0 text-[0.8125rem] text-(--ui-text-primary)">{homeRoleLine(bot, copy, intake)}</p>
      </section>
      <section className="grid gap-1" data-assistant-home-now="">
        <p className={SECTION_LABEL_CLASS}>{copy.nowLabel}</p>
        <p className="m-0 text-[0.8125rem] text-(--ui-text-primary)">{now.headline}</p>
        {now.detail ? <p className="m-0 line-clamp-2 text-xs text-(--ui-text-tertiary)">{now.detail}</p> : null}
      </section>
      <RunsSection
        onOpenAll={() => {
          onClose()
          navigateToWorkspacePage(navigate, CRON_ROUTE)
        }}
        profile={bot.profile}
      />
    </div>
  )
}

/** The header's pill as a button: the same face and name, and the home under it. */
export function AssistantHomePill({ look, name }: { look: Look; name: string }) {
  const copy = useAssistantHomeCopy()
  const [open, setOpen] = useState(false)
  const current = useStore($currentBot)
  const roster = useStore($botRoster)
  // With one assistant there is no current one in the roster's terms: it is APEX.
  const bot = current ?? botFor(roster, APEX_PROFILE)

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger asChild>
        <button
          aria-label={copy.open(name)}
          className="pointer-events-auto flex min-w-0 items-center gap-2 rounded-full border border-(--ui-stroke-tertiary) bg-(--ui-chat-surface-background) py-0.5 pl-0.5 pr-3 shadow-xs [-webkit-app-region:no-drag] hover:bg-(--ui-control-hover-background)"
          data-assistant-home-trigger=""
          type="button"
        >
          <ApexAvatar className="size-[1.625rem]" {...look} />
          <span className="truncate text-[0.875rem] font-semibold text-(--ui-text-primary)">{name}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent aria-label={copy.title(name)} className="w-[21rem] p-0">
        <AssistantHomePanel bot={bot} look={look} name={name} onClose={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  )
}
