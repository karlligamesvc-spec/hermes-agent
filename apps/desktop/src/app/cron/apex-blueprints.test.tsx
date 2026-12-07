/**
 * hc-1321: 定时运行 › 选择模板 offers only APEX's templates in product mode, matched on the
 * engine's key namespace (never a title), and an APEX link field is a text area. The engine
 * plugin's side of shared/apex-automation-template-cases.json is checked by
 * tests/plugins/test_apexnodes_automation_blueprints.py.
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  type AutomationBlueprint,
  type AutomationBlueprintField,
  getAutomationBlueprints,
  getCronDeliveryTargets,
  getCronJobs,
  instantiateAutomationBlueprint
} from '@/hermes'
import { I18nProvider } from '@/i18n'
import { zh } from '@/i18n/zh'
import { setCronJobs } from '@/store/cron'
import { setSingleThreadFlagForTest } from '@/store/single-thread'
import { setToolViewMode } from '@/store/tool-view'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

import {
  APEX_BLUEPRINT_PLUGIN,
  blueprintsForMode,
  isApexBlueprint,
  isLinksField,
  LINKS_FIELD_SUFFIX
} from './apex-blueprints'

import { CronView } from '.'

vi.mock('@/hermes', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getAutomationBlueprints: vi.fn(),
  getCronDeliveryTargets: vi.fn(),
  getCronJobs: vi.fn(),
  instantiateAutomationBlueprint: vi.fn()
}))
vi.mock('@/lib/model-options', () => ({ requestModelOptions: vi.fn().mockResolvedValue({ providers: [] }) }))

interface TemplateCases {
  links_field_suffix: string
  plugin: string
  templates: { fields: [string, AutomationBlueprintField['type']][]; key: string; link_fields: string[] }[]
}

const CASES = JSON.parse(
  readFileSync(join(__dirname, '..', '..', '..', 'shared', 'apex-automation-template-cases.json'), 'utf8')
) as TemplateCases

type Mode = 'developer' | 'product' | 'switch-off'

function setMode(mode: Mode): void {
  // Tool view first: switch-on-then-developer would pass through product mode on the way.
  setToolViewMode(mode === 'developer' ? 'technical' : 'product')
  setSingleThreadFlagForTest(mode !== 'switch-off')
}

function field(name: string, type: AutomationBlueprintField['type'], label: string, value = ''): AutomationBlueprintField {
  return { name, type, label, default: value || null, options: [], optional: false, help: '' }
}

function template(key: string, title: string, fields: AutomationBlueprintField[]): AutomationBlueprint {
  return { key, title, description: '', category: '', tags: [], fields, command: '', appUrl: '' }
}

const DELIVER: AutomationBlueprintField = {
  ...field('deliver', 'enum', '结果发到哪里', 'origin'),
  options: ['origin', 'local']
}

const UPSTREAM = template('weekly-review', 'Weekly review', [field('time', 'time', 'What time?', '18:00'), DELIVER])

const TOPIC_IDEAS = template(`${APEX_BLUEPRINT_PLUGIN}:daily-topic-ideas`, '每天 3 个选题', [
  field('niche', 'text', '你的赛道/领域'),
  field('time', 'time', '每天几点发给你', '09:00'),
  DELIVER
])

const PEER_UPDATES = template(`${APEX_BLUEPRINT_PLUGIN}:peer-account-updates`, '对标账号更新提醒', [
  field('account_links', 'text', '对标账号主页链接'),
  field('time', 'time', '每天几点检查', '20:00'),
  DELIVER
])

// Another plugin's template wearing an APEX title and key: product mode must not take it for APEX's.
const DECOY = template('someone-else:weekly-data-review', '每周数据复盘', [field('time', 'time', '几点', '09:00')])

beforeEach(() => {
  stubResizeObserver()
  stubMenuDomApis()
  vi.clearAllMocks()
  setCronJobs([])
  vi.mocked(getCronJobs).mockResolvedValue([])
  vi.mocked(getCronDeliveryTargets).mockResolvedValue([
    { id: 'local', name: 'Local (save only)', home_target_set: true, home_env_var: null }
  ])
  // The engine's order: its own catalog, then plugin templates sorted by key.
  vi.mocked(getAutomationBlueprints).mockResolvedValue({ blueprints: [UPSTREAM, TOPIC_IDEAS, PEER_UPDATES, DECOY] })
  vi.mocked(instantiateAutomationBlueprint).mockResolvedValue({ id: 'new-job', name: '对标账号更新提醒', enabled: true })
})

afterEach(() => {
  cleanup()
  setMode('switch-off')
  vi.unstubAllGlobals()
})

async function openCreateDialog() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nProvider configClient={null} initialLocale="zh">
        <CronView />
      </I18nProvider>
    </QueryClientProvider>
  )
  await screen.findByText(zh.cron.emptyTitleNew)
  fireEvent.click(screen.getAllByRole('button', { name: zh.cron.newCron })[0])
  const dialog = await screen.findByRole('dialog')
  const picker = await within(dialog).findByRole('combobox', { name: zh.cron.blueprints.startFrom })

  return { dialog, picker }
}

function openPicker(picker: HTMLElement): HTMLElement[] {
  fireEvent.pointerDown(picker, { button: 0, ctrlKey: false, pointerType: 'mouse' })

  return within(screen.getByRole('listbox')).getAllByRole('option')
}

describe('which templates 选择模板 offers', () => {
  it.each([
    ['product', [zh.cron.blueprints.custom, '每天 3 个选题', '对标账号更新提醒']],
    ['developer', [zh.cron.blueprints.custom, '每周回顾', '每天 3 个选题', '对标账号更新提醒', '每周数据复盘']],
    ['switch-off', [zh.cron.blueprints.custom, '每周回顾', '每天 3 个选题', '对标账号更新提醒', '每周数据复盘']]
  ] as const)('%s mode', async (mode, expected) => {
    setMode(mode)
    const { picker } = await openCreateDialog()

    await waitFor(() => expect(getAutomationBlueprints).toHaveBeenCalled())
    const options = openPicker(picker)

    expect(options.map(option => option.textContent)).toEqual(expected)
  })

  it.each([
    [true, [TOPIC_IDEAS.key, PEER_UPDATES.key]],
    [false, [UPSTREAM.key, TOPIC_IDEAS.key, PEER_UPDATES.key, DECOY.key]]
  ])('blueprintsForMode(productMode=%s) keeps the engine order', (productMode, keys) => {
    expect(blueprintsForMode([UPSTREAM, TOPIC_IDEAS, PEER_UPDATES, DECOY], productMode).map(item => item.key)).toEqual(
      keys
    )
  })

  it.each([
    [`${APEX_BLUEPRINT_PLUGIN}:weekly-data-review`, true],
    [APEX_BLUEPRINT_PLUGIN, false], // the bare plugin name is not a template key
    [`${APEX_BLUEPRINT_PLUGIN}-extra:weekly-data-review`, false], // a longer plugin name sharing the prefix
    ['weekly-review', false],
    [`someone-else:${APEX_BLUEPRINT_PLUGIN}`, false]
  ])('isApexBlueprint(%s) is %s', (key, expected) => {
    expect(isApexBlueprint(key)).toBe(expected)
  })
})

describe('the engine plugin and Desktop agree (shared/apex-automation-template-cases.json)', () => {
  it('product mode keeps exactly the plugin templates, in the engine order', () => {
    const keys = CASES.templates.map(item => `${CASES.plugin}:${item.key}`)
    const listed = [UPSTREAM, ...keys.map(key => template(key, key, [])), DECOY]

    expect(APEX_BLUEPRINT_PLUGIN).toBe(CASES.plugin)
    expect(blueprintsForMode(listed, true).map(item => item.key)).toEqual(keys)
  })

  it.each(CASES.templates.map(item => [item.key, item] as const))('%s: the link fields are text areas', (_, item) => {
    const drawnAsTextArea = item.fields
      .filter(([name, type]) => isLinksField(`${CASES.plugin}:${item.key}`, { name, type }))
      .map(([name]) => name)

    expect(LINKS_FIELD_SUFFIX).toBe(CASES.links_field_suffix)
    expect(drawnAsTextArea).toEqual(item.link_fields)
  })
})

describe('APEX link fields', () => {
  it.each([
    [PEER_UPDATES.key, 'account_links', 'text', true],
    [PEER_UPDATES.key, 'account_link', 'text', false],
    [PEER_UPDATES.key, 'account_links', 'enum', false],
    ['someone-else:watch', 'product_links', 'text', false]
  ] as const)('isLinksField(%s, %s, %s) is %s', (key, name, type, expected) => {
    expect(isLinksField(key, { name, type })).toBe(expected)
  })

  it('takes one link per line in a text area and sends the lines as typed', async () => {
    setMode('product')
    const { dialog, picker } = await openCreateDialog()
    await waitFor(() => expect(getAutomationBlueprints).toHaveBeenCalled())

    fireEvent.click(openPicker(picker).find(option => option.textContent === '每天 3 个选题')!)
    expect((await within(dialog).findByLabelText('你的赛道/领域')).tagName).toBe('INPUT')

    fireEvent.pointerDown(within(dialog).getByRole('combobox', { name: zh.cron.blueprints.startFrom }), {
      button: 0,
      ctrlKey: false,
      pointerType: 'mouse'
    })
    fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name: '对标账号更新提醒' }))
    const links = await within(dialog).findByLabelText('对标账号主页链接')

    expect(links.tagName).toBe('TEXTAREA')
    fireEvent.change(links, { target: { value: 'https://v.douyin.com/aaa111/\nhttps://v.douyin.com/bbb222/' } })
    fireEvent.click(within(dialog).getByRole('button', { name: zh.cron.blueprints.scheduleIt }))

    await waitFor(() =>
      expect(instantiateAutomationBlueprint).toHaveBeenCalledWith(
        {
          blueprint: PEER_UPDATES.key,
          values: {
            account_links: 'https://v.douyin.com/aaa111/\nhttps://v.douyin.com/bbb222/',
            time: '20:00',
            deliver: 'local'
          }
        },
        'default'
      )
    )
  })
})
