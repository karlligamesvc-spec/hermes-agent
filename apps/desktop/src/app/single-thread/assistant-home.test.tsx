/**
 * hc-1353 助手主页: with `desktop_features.assistant_home` on, the pill over the conversation is
 * a button that opens the home of the assistant on screen — what it is for, what it is doing now
 * and its scheduled runs, on the real header in zh. The switch off is
 * assistant-home-identity.test.tsx; here it is checked that nothing is read until the home opens.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { type CronJob, getCronJobs } from '@/hermes'
import { I18nProvider, type Locale, setRuntimeI18nLocale } from '@/i18n'
import { ASSISTANT_HOME_COPY } from '@/i18n/single-thread-assistant-home'
import {
  $assistantHomeFlag,
  ASSISTANT_HOME_FEATURE,
  assistantHomeSwitchFrom,
  readAssistantHomeFlag,
  resetAssistantHomeForTest
} from '@/store/assistant-home'
import { BOT_INTAKE_META_KEY } from '@/store/bot-intake'
import { resetMainThreadForTest } from '@/store/main-thread'
import { setSingleThreadFlagForTest } from '@/store/single-thread'
import {
  $botIntent,
  apexBot,
  namedBot,
  resetBotRosterForTest,
  setMultiBotFlagForTest
} from '@/store/single-thread-bots'
import { setToolViewMode } from '@/store/tool-view'

import { HOME_RUNS_SHOWN, homeNextRunTime, homeNowLines, homeRoleLine, homeRunsOrder } from './assistant-home'
import { BOT_INTAKE_COPY } from './bot-intake-copy'
import { SingleThreadHeader } from './thread-header'

vi.mock('@/hermes', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getCronJobs: vi.fn()
}))

const zh = ASSISTANT_HOME_COPY.zh

/** The popover measures its trigger; jsdom has nothing to measure with. */
class TestResizeObserver {
  disconnect() {}
  observe() {}
  unobserve() {}
}

function job(id: string, fields: Partial<CronJob> = {}): CronJob {
  return { enabled: true, id, name: id, next_run_at: '2026-12-11T01:00:00Z', state: 'scheduled', ...fields }
}

const EDITOR = namedBot({
  name: 'apex-bot-2',
  ui_meta: {
    apex: { color: 'teal', created: 1_761_541_200_000, name: '剪辑助手', shape: 'pill' },
    [BOT_INTAKE_META_KEY]: { answers: { platform: 'same', role: 'editing', style: 'brief' }, status: 'noted', v: 1 }
  }
})

function Where() {
  return <output data-testid="where">{useLocation().pathname}</output>
}

function header(locale: Locale = 'zh') {
  render(
    <MemoryRouter initialEntries={['/']}>
      <I18nProvider configClient={null} initialLocale={locale}>
        <SingleThreadHeader />
        <Where />
      </I18nProvider>
    </MemoryRouter>
  )
}

// The home is drawn in a popover outside the header: found by its role, not from the header's node.
const home = () => screen.queryByRole('dialog')?.querySelector<HTMLElement>('[data-assistant-home]') ?? null
const runs = () => [...(home()?.querySelectorAll<HTMLElement>('[data-assistant-home-run]') ?? [])]

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', TestResizeObserver)
  setRuntimeI18nLocale('zh')
  setSingleThreadFlagForTest(true)
  setToolViewMode('product')
  $assistantHomeFlag.set(true)
  vi.mocked(getCronJobs).mockResolvedValue([])
})

afterEach(() => {
  cleanup()
  resetAssistantHomeForTest()
  $botIntent.set(null)
  setMultiBotFlagForTest(false)
  setSingleThreadFlagForTest(false)
  resetBotRosterForTest()
  resetMainThreadForTest()
  vi.mocked(getCronJobs).mockReset()
  vi.unstubAllGlobals()
  delete (window as unknown as { hermesDesktop?: unknown }).hermesDesktop
})

describe('the assistant_home switch', () => {
  it.each([
    ['nothing says on', { installSwitches: {}, payload: { desktop_features: {} } }, false],
    ['the platform says true', { installSwitches: {}, payload: { desktop_features: { assistant_home: true } } }, true],
    ['the platform says "true" in a string', { installSwitches: {}, payload: { desktop_features: { assistant_home: 'true' } } }, false],
    ['this install switches it on', { installSwitches: { assistant_home: true }, payload: null }, true],
    ['this install keeps it off', { installSwitches: { assistant_home: false }, payload: { desktop_features: { assistant_home: true } } }, false],
    ['another switch is on', { installSwitches: { multi_bot: true }, payload: { desktop_features: { multi_bot: true } } }, false]
  ])('%s', (_label, state, expected) => {
    expect(ASSISTANT_HOME_FEATURE).toBe('assistant_home')
    expect(assistantHomeSwitchFrom(state)).toBe(expected)
  })

  it('follows what main hands over, and keeps its value when the read fails', async () => {
    resetAssistantHomeForTest()
    expect(await readAssistantHomeFlag()).toBe(false)

    const get = vi.fn(async () => ({ installSwitches: { assistant_home: true }, payload: null }))

    ;(window as unknown as { hermesDesktop?: unknown }).hermesDesktop = { clientConfig: { get } }
    expect(await readAssistantHomeFlag()).toBe(true)

    get.mockRejectedValueOnce(new Error('bridge down'))
    expect(await readAssistantHomeFlag()).toBe(true)
  })

  it('the header reads it when it mounts: off until then, a button once main says on', async () => {
    resetAssistantHomeForTest()
    ;(window as unknown as { hermesDesktop?: unknown }).hermesDesktop = {
      clientConfig: { get: async () => ({ installSwitches: { assistant_home: true }, payload: null }) }
    }

    header()

    expect(screen.queryByRole('button')).toBeNull()
    await waitFor(() => expect(screen.getByRole('button', { name: '打开APEX的主页' })).toBeTruthy())
  })
})

describe('what the home says', () => {
  it('names the role: APEX takes anything, an assistant has what its first-open questions left', () => {
    const intake = BOT_INTAKE_COPY.zh

    expect(homeRoleLine(apexBot(), zh, intake)).toBe('什么都可以找它，不知道找谁就先找它。')
    expect(homeRoleLine(EDITOR, zh, intake)).toBe('剪辑出片')
    expect(
      homeRoleLine(
        { isApex: false, uiMeta: { [BOT_INTAKE_META_KEY]: { answers: { role: 'other', roleOther: '回评论' }, status: 'noted', v: 1 } } },
        zh,
        intake
      )
    ).toBe('回评论')
    expect(homeRoleLine({ isApex: false, uiMeta: {} }, zh, intake)).toBe('还没定，第一次打开它时会问。')
    expect(
      homeRoleLine({ isApex: false, uiMeta: { [BOT_INTAKE_META_KEY]: { answers: {}, status: 'asking', v: 1 } } }, zh, intake)
    ).toBe('还没定，第一次打开它时会问。')
    expect(
      homeRoleLine({ isApex: false, uiMeta: { [BOT_INTAKE_META_KEY]: { answers: {}, status: 'undone', v: 1 } } }, zh, intake)
    ).toBe('没记分工，随时在对话里告诉它。')
  })

  it.each([
    [{ kind: 'waiting', line: '等你确认' }, { detail: null, headline: '等你确认' }],
    [{ kind: 'waiting', line: null }, { detail: null, headline: '等你' }],
    [{ kind: 'working', line: '在剪第 2 段' }, { detail: '在剪第 2 段', headline: '正在做' }],
    [{ kind: 'idle', line: '剪好了，发你了' }, { detail: '剪好了，发你了', headline: '空闲' }],
    [{ kind: 'idle', line: null }, { detail: null, headline: '空闲' }],
    [{ kind: 'call', line: '通话中' }, { detail: null, headline: '通话中' }],
    [{ kind: 'failed', line: '没发出去' }, { detail: null, headline: '上一条没发出去' }]
  ] as const)('says what it is doing: %j', (status, expected) => {
    expect(homeNowLines(status, zh)).toEqual(expected)
  })

  it('lists runs that are on first, the soonest first, and paused ones after', () => {
    const order = homeRunsOrder([
      job('paused-early', { enabled: true, next_run_at: '2026-12-10T00:00:00Z', state: 'paused' }),
      job('later', { next_run_at: '2026-12-12T01:00:00Z' }),
      job('off', { enabled: false, next_run_at: '2026-12-09T00:00:00Z' }),
      job('sooner', { next_run_at: '2026-12-11T01:00:00Z' }),
      job('no-time', { next_run_at: null })
    ])

    expect(order.map(run => run.id)).toEqual(['sooner', 'later', 'no-time', 'paused-early', 'off'])
  })

  it.each([
    ['2026-12-11T01:05:00Z', 'zh', '12/11 01:05'],
    ['2026-12-11T13:05:00Z', 'en', '12/11, 13:05'],
    ['not a time', 'zh', ''],
    [null, 'zh', ''],
    [undefined, 'zh', '']
  ])('writes the next run %j in %s as %j', (iso, locale, expected) => {
    expect(homeNextRunTime(iso, locale, 'UTC')).toBe(expected)
  })
})

describe('the pill with the home on', () => {
  it('is a button with the same face and name, and reads nothing until it is pressed', () => {
    header()

    const pill = screen.getByRole('button', { name: '打开APEX的主页' })

    expect(pill.textContent).toBe('APEX')
    expect(pill.querySelector('[data-apex-avatar="idle"]')).toBeTruthy()
    // Inside the title bar: it takes clicks and is not part of the window's drag area.
    expect(pill.className).toContain('pointer-events-auto')
    expect(pill.className).toContain('[-webkit-app-region:no-drag]')
    expect(home()).toBeNull()
    expect(getCronJobs).not.toHaveBeenCalled()
  })

  it('opens APEX’s home: its role, what it is doing, and that it has no scheduled runs', async () => {
    header()
    fireEvent.click(screen.getByRole('button', { name: '打开APEX的主页' }))

    await waitFor(() => expect(home()?.querySelector('[data-assistant-home-runs="ready"]')).toBeTruthy())

    expect(home()?.dataset.assistantHome).toBe('default')
    expect(within(home()!).getByRole('heading', { name: 'APEX' })).toBeTruthy()
    expect(home()?.querySelector('[data-assistant-home-role]')?.textContent).toBe(
      '分工什么都可以找它，不知道找谁就先找它。'
    )
    expect(home()?.querySelector('[data-assistant-home-now]')?.textContent).toBe('现在空闲')
    expect(home()?.querySelector('[data-assistant-home-runs]')?.textContent).toBe('定时运行还没有。全部定时运行')
    // Its own runs, by name: without a profile the engine lists every assistant's.
    expect(vi.mocked(getCronJobs).mock.calls).toEqual([['default']])
  })

  it('lists three runs, soonest first, says how many more, and marks a paused one', async () => {
    vi.mocked(getCronJobs).mockResolvedValue([
      job('weekly', { name: '每周复盘', next_run_at: '2026-12-14T01:00:00Z' }),
      job('paused', { enabled: false, name: '停掉的那个' }),
      job('daily', { name: '  ', next_run_at: '2026-12-11T01:00:00Z', prompt: '每天早上看热点\n然后发我' }),
      job('nameless', { name: null, next_run_at: '2026-12-12T01:00:00Z', prompt: null }),
      job('monthly', { name: '每月总结', next_run_at: '2026-12-31T01:00:00Z' })
    ])

    header()
    fireEvent.click(screen.getByRole('button', { name: '打开APEX的主页' }))
    await waitFor(() => expect(runs()).toHaveLength(HOME_RUNS_SHOWN))

    expect(runs().map(run => run.firstElementChild?.textContent)).toEqual(['每天早上看热点', '没起名的定时运行', '每周复盘'])
    expect(runs().map(run => run.dataset.assistantHomeRun)).toEqual(['on', 'on', 'on'])
    expect(runs().every(run => /^下次 \d{1,2}\/\d{1,2} \d{2}:\d{2}$/.test(run.lastElementChild?.textContent ?? ''))).toBe(true)
    expect(within(home()!).getByText('还有 2 个')).toBeTruthy()
  })

  it('a paused run reads 「停了」 and shows no next time', async () => {
    vi.mocked(getCronJobs).mockResolvedValue([job('paused', { enabled: true, name: '停掉的那个', state: 'paused' })])

    header()
    fireEvent.click(screen.getByRole('button', { name: '打开APEX的主页' }))
    await waitFor(() => expect(runs()).toHaveLength(1))

    expect(runs()[0].dataset.assistantHomeRun).toBe('off')
    expect(runs()[0].textContent).toBe('停掉的那个停了')
  })

  it('says so when the runs cannot be read, and keeps the rest of the home', async () => {
    vi.mocked(getCronJobs).mockRejectedValue(new Error('engine down'))

    header()
    fireEvent.click(screen.getByRole('button', { name: '打开APEX的主页' }))

    await waitFor(() => expect(home()?.querySelector('[data-assistant-home-runs="failed"]')).toBeTruthy())
    expect(within(home()!).getByText('没读到，稍后再看。')).toBeTruthy()
    expect(home()?.querySelector('[data-assistant-home-role]')).toBeTruthy()
  })

  it('an answer that is not a list reads as not read, not as no runs', async () => {
    vi.mocked(getCronJobs).mockResolvedValue({ detail: 'Not Found' } as never)

    header()
    fireEvent.click(screen.getByRole('button', { name: '打开APEX的主页' }))

    await waitFor(() => expect(home()?.querySelector('[data-assistant-home-runs="failed"]')).toBeTruthy())
    expect(within(home()!).queryByText('还没有。')).toBeNull()
  })

  it('「全部定时运行」 goes to the scheduled-runs page and closes the home', async () => {
    header()
    fireEvent.click(screen.getByRole('button', { name: '打开APEX的主页' }))
    await waitFor(() => expect(home()).not.toBeNull())

    fireEvent.click(within(home()!).getByRole('button', { name: '全部定时运行' }))

    expect(screen.getByTestId('where').textContent).toBe('/cron')
    await waitFor(() => expect(home()).toBeNull())
  })

  it('with several assistants it is the home of the one on screen, with that one’s runs', async () => {
    setMultiBotFlagForTest(true)
    resetBotRosterForTest([apexBot(), EDITOR])
    $botIntent.set('apex-bot-2')
    vi.mocked(getCronJobs).mockResolvedValue([job('cut', { name: '每天剪一条' })])

    header()
    fireEvent.click(screen.getByRole('button', { name: '打开剪辑助手的主页' }))
    await waitFor(() => expect(runs()).toHaveLength(1))

    expect(home()?.dataset.assistantHome).toBe('apex-bot-2')
    expect(within(home()!).getByRole('heading', { name: '剪辑助手' })).toBeTruthy()
    expect(home()?.querySelector('[data-assistant-home-role]')?.textContent).toBe('分工剪辑出片')
    expect(vi.mocked(getCronJobs).mock.calls).toEqual([['apex-bot-2']])
  })

  it('is written out in English too', async () => {
    setRuntimeI18nLocale('en')
    header('en')
    fireEvent.click(screen.getByRole('button', { name: 'Open APEX’s home' }))

    await waitFor(() => expect(home()?.querySelector('[data-assistant-home-runs="ready"]')).toBeTruthy())
    expect(home()?.querySelector('[data-assistant-home-runs]')?.textContent).toBe('Scheduled runsNone yet.All scheduled runs')
  })
})

describe('the pill with the home off', () => {
  it('is not a button and reads nothing', () => {
    resetAssistantHomeForTest()
    header()

    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByLabelText('APEX').tagName).toBe('DIV')
    expect(getCronJobs).not.toHaveBeenCalled()
  })
})
