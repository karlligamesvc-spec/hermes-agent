/**
 * hc-1322 「学会的做法」 on Settings › 记忆, single-thread product mode: the 做法 the
 * assistant on this computer learned (you asked it to, or it worked one out on
 * its own), never the ones that ship with APEX; delete asks first, archives
 * through the engine's own route and reads the list again. Developer mode and
 * the switch off show nothing new.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { I18nProvider, setRuntimeI18nLocale } from '@/i18n'
import { LEARNED_METHODS_COPY } from '@/i18n/learned-methods'
import { setSingleThreadFlagForTest } from '@/store/single-thread'
import { setToolViewMode } from '@/store/tool-view'
import { englishWords, readableText } from '@/test/zh-copy'
import type { SkillInfo, StarmapGraph, StarmapNode } from '@/types/hermes'

import { learnedMethods } from './learned-methods'
import { LearnedMethodsSection } from './learned-methods-section'

const hermes = vi.hoisted(() => ({
  deleteLearningNode: vi.fn(),
  getSkills: vi.fn(),
  getStarmapGraph: vi.fn()
}))

vi.mock('@/hermes', async importActual => ({ ...(await importActual<Record<string, unknown>>()), ...hermes }))

const COPY = LEARNED_METHODS_COPY.zh.settings

function skillNode(label: string, createdBy: null | string, extra: Partial<StarmapNode> = {}): StarmapNode {
  return {
    category: 'general',
    createdBy,
    id: label,
    kind: 'skill',
    label,
    pinned: false,
    state: 'active',
    timestamp: 100,
    useCount: 0,
    ...extra
  }
}

const graph = (...nodes: StarmapNode[]): StarmapGraph => ({ clusters: [], edges: [], memory: [], nodes, stats: {} })

const skill = (name: string, description: string): SkillInfo => ({
  category: 'general',
  description,
  enabled: true,
  name
})

// What the engine marks: `learn` (you asked: 「把这套做法学下来」), `agent` (it worked it out on its own),
// `installed` (a hub install), none (bundled, and the platform 做法 synced into skills/apexnodes).
const ASKED = skillNode('三条素材剪成一条', 'learn', { timestamp: 200 })
const WORKED_OUT = skillNode('选题复盘', 'agent', { timestamp: 300 })

const SHIPPED = [
  skillNode('topic-research', null, { category: 'apexnodes' }),
  skillNode('bundled-arxiv', null),
  skillNode('hub-installed', 'installed'),
  skillNode('memory-note', null, { kind: 'memory' })
]

const SKILLS = [
  skill(ASKED.label, '按开头、高潮、结尾剪，配字幕。'),
  skill(WORKED_OUT.label, '每周看一次数据，挑下一条的题。')
]

async function renderSection() {
  const view = render(
    <I18nProvider configClient={null} initialLocale="zh">
      <LearnedMethodsSection />
    </I18nProvider>
  )

  // Read once: the list, the empty line or the can't-read line replaces 正在读… (nothing shows outside product mode).
  await waitFor(() => expect(screen.queryByText(COPY.loading)).toBeNull())

  return view
}

const listed = () =>
  [...window.document.querySelectorAll<HTMLElement>('[data-learned-method]')].map(row => row.dataset.learnedMethod)

const rowOf = (name: string) => window.document.querySelector<HTMLElement>(`[data-learned-method="${name}"]`)!

beforeEach(() => {
  setRuntimeI18nLocale('zh')
  setSingleThreadFlagForTest(true)
  setToolViewMode('product')
  hermes.getStarmapGraph.mockResolvedValue(graph(ASKED, WORKED_OUT, ...SHIPPED))
  hermes.getSkills.mockResolvedValue(SKILLS)
  hermes.deleteLearningNode.mockResolvedValue({ message: 'archived', ok: true })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  setSingleThreadFlagForTest(false)
  setToolViewMode('product')
  setRuntimeI18nLocale('en')
})

describe('which 做法 count as learned on this computer', () => {
  it.each<[string, Partial<StarmapNode>, 'itself' | 'you' | null]>([
    ['you asked it to learn it (/learn, or saved mid-conversation)', { createdBy: 'learn' }, 'you'],
    ['it worked it out on its own (background review, /refine)', { createdBy: 'agent' }, 'itself'],
    ['shipped with APEX: bundled or a platform 做法 (no mark)', { createdBy: null }, null],
    ['a platform 做法 it extended (keeps no mark)', { category: 'apexnodes', createdBy: null, useCount: 4 }, null],
    ['installed from the hub', { createdBy: 'installed' }, null],
    ['a mark this version does not know', { createdBy: 'someone-else' }, null],
    ['a memory card, whatever its mark', { createdBy: 'learn', kind: 'memory' }, null]
  ])('%s', (_case, node, origin) => {
    const methods = learnedMethods(graph(skillNode('做法', null, node)), [])

    expect(methods.map(method => method.origin)).toEqual(origin ? [origin] : [])
  })

  it('lists the newest first, with the description the engine has for it', () => {
    const methods = learnedMethods(graph(ASKED, WORKED_OUT, skillNode('更早的', 'learn', { timestamp: 50 })), SKILLS)

    expect(methods.map(method => method.name)).toEqual([WORKED_OUT.label, ASKED.label, '更早的'])
    expect(methods[1]).toEqual({
      description: '按开头、高潮、结尾剪，配字幕。',
      id: ASKED.id,
      name: ASKED.label,
      origin: 'you'
    })
    expect(methods[2]?.description).toBe('')
  })
})

describe('学会的做法 on Settings › 记忆, single-thread product mode', () => {
  it('lists the learned ones, says where they live, and leaves out the ones that ship with APEX', async () => {
    await renderSection()

    expect(screen.getByText(COPY.title)).toBeTruthy()
    expect(screen.getByText(COPY.intro)).toBeTruthy()
    expect(listed()).toEqual([WORKED_OUT.id, ASKED.id])
    expect(rowOf(ASKED.id).textContent).toContain('按开头、高潮、结尾剪，配字幕。')
    expect(rowOf(ASKED.id).textContent).toContain(COPY.origin.you)
    expect(rowOf(WORKED_OUT.id).textContent).toContain(COPY.origin.itself)

    for (const shipped of SHIPPED) {
      expect(screen.queryByText(shipped.label)).toBeNull()
    }
  })

  it('says so in plain words when nothing has been learned yet', async () => {
    hermes.getStarmapGraph.mockResolvedValue(graph(...SHIPPED))
    await renderSection()

    expect(listed()).toEqual([])
    expect(screen.getByText(COPY.empty)).toBeTruthy()
  })

  // Settings' `.p5-row` is a two-column grid at 40rem and up, the second column (13.5-20rem) kept for a
  // control even when there is none; a 做法's description and the empty line wrapped at half the card
  // there (hc-1322 screenshots). `data-wide` rows are one column.
  it('gives a 做法 and the empty line the card’s whole width', async () => {
    await renderSection()

    expect(rowOf(ASKED.id).textContent).toContain('按开头、高潮、结尾剪，配字幕。')
    expect(rowOf(ASKED.id).closest('.p5-row')).toBeNull()
    expect(rowOf(ASKED.id).querySelector('.p5-row')).toBeNull()

    cleanup()
    hermes.getStarmapGraph.mockResolvedValue(graph(...SHIPPED))
    await renderSection()

    const row = screen.getByText(COPY.empty).closest<HTMLElement>('.p5-row')

    expect(row?.dataset.wide).toBe('true')
  })

  it('says it cannot read them when the engine does not answer', async () => {
    hermes.getStarmapGraph.mockRejectedValue(new Error('connect ECONNREFUSED 127.0.0.1:9119'))
    await renderSection()

    expect(screen.getByRole('status').textContent).toBe(COPY.unavailable)
    expect(window.document.body.textContent).not.toContain('ECONNREFUSED')
  })

  it('deletes one only after you confirm, through the engine, then reads the list again', async () => {
    await renderSection()
    hermes.getStarmapGraph.mockResolvedValue(graph(WORKED_OUT, ...SHIPPED))

    fireEvent.click(within(rowOf(ASKED.id)).getByRole('button', { name: COPY.remove }))

    const dialog = await screen.findByRole('dialog')

    expect(dialog.textContent).toContain(COPY.confirmTitle(ASKED.label))
    expect(dialog.textContent).toContain(COPY.confirmBody)
    expect(hermes.deleteLearningNode).not.toHaveBeenCalled()

    fireEvent.click(within(dialog).getByRole('button', { name: COPY.remove }))

    await waitFor(() => expect(listed()).toEqual([WORKED_OUT.id]))
    expect(hermes.deleteLearningNode).toHaveBeenCalledTimes(1)
    expect(hermes.deleteLearningNode.mock.calls[0]).toEqual([ASKED.id])
    expect(hermes.getStarmapGraph).toHaveBeenCalledTimes(2)
  })

  it('cancel deletes nothing', async () => {
    await renderSection()

    fireEvent.click(within(rowOf(ASKED.id)).getByRole('button', { name: COPY.remove }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    expect(hermes.deleteLearningNode).not.toHaveBeenCalled()
    expect(listed()).toEqual([WORKED_OUT.id, ASKED.id])
  })

  it.each([
    [
      'the engine refuses (a pinned one)',
      () =>
        hermes.deleteLearningNode.mockResolvedValue({
          message: "Cannot delete pinned skill '三条素材剪成一条'. Unpin it first.",
          ok: false
        })
    ],
    ['the engine is not there', () => hermes.deleteLearningNode.mockRejectedValue(new Error('connect ECONNREFUSED'))]
  ])('when %s, it says it could not delete, in plain words, and keeps the row', async (_case, arrange) => {
    arrange()
    await renderSection()

    fireEvent.click(within(rowOf(ASKED.id)).getByRole('button', { name: COPY.remove }))

    const dialog = await screen.findByRole('dialog')

    fireEvent.click(within(dialog).getByRole('button', { name: COPY.remove }))

    await waitFor(() => expect(dialog.textContent).toContain(COPY.failed))
    expect(dialog.textContent).not.toMatch(/pinned|ECONNREFUSED/)
    expect(hermes.getStarmapGraph).toHaveBeenCalledTimes(1)
    expect(listed()).toEqual([WORKED_OUT.id, ASKED.id])
  })

  it('reads in Chinese: no English and no engine words in what it says', async () => {
    await renderSection()
    fireEvent.click(within(rowOf(ASKED.id)).getByRole('button', { name: COPY.remove }))
    // Landing check: the confirm is part of what is read.
    expect((await screen.findByRole('dialog')).textContent).toContain(COPY.confirmBody)

    const text = readableText(window.document.body)

    expect(englishWords(text)).toEqual([])
    expect(text).not.toMatch(/Hermes|skill|技能|\/learn/i)
  })
})

describe.each([
  ['developer mode', () => setToolViewMode('technical')],
  ['the switch off', () => setSingleThreadFlagForTest(false)]
])('%s: no 学会的做法 section', (_case, arrange) => {
  it('renders nothing and reads nothing', async () => {
    arrange()
    const view = await renderSection()

    expect(view.container.innerHTML).toBe('')
    expect(hermes.getStarmapGraph).not.toHaveBeenCalled()
  })
})
