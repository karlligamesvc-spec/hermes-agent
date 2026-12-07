import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { requestComposerSubmit } from '@/app/chat/composer/focus'
import { processKind, type TurnPart } from '@/components/assistant-ui/process/turn-process'
import { I18nProvider } from '@/i18n'
import { type DouyinCard, douyinCardFromResult, douyinToolOf, readDouyinStatus } from '@/lib/douyin'
import { $connection, $gatewayState } from '@/store/session'

import { DouyinResultCard } from './douyin-cards'

// hc-1329: the cards for what the engine's three 抖音 tools read (apex_overlay/douyin_read.py's results).
// Every title, id and name here is made up.

vi.mock('@/app/chat/composer/focus', () => ({ requestComposerSubmit: vi.fn(() => true) }))

const page = (index: number) => `https://www.douyin.com/video/730000000000000000${index}`

function video(index: number, overrides: Record<string, unknown> = {}) {
  return {
    id: `730000000000000000${index}`,
    published: `2026-11-${String(10 + index).padStart(2, '0')} 20:15`,
    title: `第 ${index} 条 vlog`,
    caption: `第 ${index} 条的简介`,
    likes: index * 1_000,
    comments: index,
    shares: 0,
    collects: index * 10,
    link: page(index),
    ...overrides
  }
}

const WORKS = {
  status: 'ok',
  kind: 'works',
  read_on: '2026-12-07',
  videos: [video(1), video(2, { likes: 23_456 }), video(3)],
  has_more: true,
  cursor: 1_700_000_000_000,
  note: '…'
}

describe('reading the tool part', () => {
  it.each([
    ['works, live', 'douyin_my_works', {}, 'douyin_my_works'],
    ['favorites, reloaded through the bridge', 'tool_call', { name: 'douyin_my_favorites', arguments: {} }, 'douyin_my_favorites'],
    ['text, in a one-item batch', 'tool_call', { calls: [{ name: 'douyin_my_video_text' }] }, 'douyin_my_video_text'],
    ['a bridge given as JSON text', 'tool_call', '{"name":"douyin_my_works"}', 'douyin_my_works'],
    ['a batch of two', 'tool_call', { calls: [{ name: 'douyin_my_works' }, { name: 'douyin_my_works' }] }, null],
    ['another tool', 'social_posts', {}, null],
    ['a name that only looks like one', 'douyin_my_works_v2', {}, null]
  ])('%s', (_label, toolName, args, expected) => {
    expect(douyinToolOf(toolName, args)).toBe(expected)
  })

  it('a page keeps what the card draws, from a JSON string or an object', () => {
    const card = douyinCardFromResult(JSON.stringify(WORKS))

    expect(card).toEqual(douyinCardFromResult(WORKS))
    expect(card).toMatchObject({ kind: 'works', readOn: '2026-12-07', hasMore: true })
    expect(card?.kind === 'works' && card.videos.map(row => row.link)).toEqual([page(1), page(2), page(3)])
  })

  it('a row keeps only Douyin’s own page for its video, and never a share link', () => {
    const card = douyinCardFromResult({
      ...WORKS,
      videos: [
        video(1, { link: 'https://v.douyin.com/abc/?did=1234&iid=5678' }),
        video(2, { link: page(3) }),
        video(3, { link: 'javascript:alert(1)' }),
        video(4)
      ]
    })

    expect(card?.kind === 'works' && card.videos.map(row => row.link)).toEqual(['', '', '', page(4)])
  })

  it('a row with an id that is not Douyin’s drops out, and odd numbers read as zero', () => {
    const card = douyinCardFromResult({
      ...WORKS,
      videos: [video(1, { id: '../1' }), video(2, { id: 7 }), video(3, { likes: -5, comments: 1.5, shares: '9' })]
    })

    expect(card?.kind === 'works' && card.videos).toEqual([
      expect.objectContaining({ id: '7300000000000000003', likes: 0, comments: 0, shares: 0 })
    ])
  })

  it('a page keeps 30 rows at most', () => {
    const card = douyinCardFromResult({ ...WORKS, videos: Array.from({ length: 40 }, (_, i) => video(i % 10)) })

    expect(card?.kind === 'works' && card.videos.length).toBe(30)
  })

  it('a video’s text, the way to connect, and nothing for a refusal, an error or a pending call', () => {
    expect(douyinCardFromResult({ status: 'ok', video_id: '7300000000000000001', text: '第一句\n第二句', chars: 7 })).toEqual({
      kind: 'text',
      readOn: '',
      videoId: '7300000000000000001',
      text: '第一句\n第二句',
      chars: 7
    })
    expect(douyinCardFromResult({ status: 'ok', video_id: 'x1', text: 'a' })).toBeNull()
    expect(douyinCardFromResult({ status: 'not_connected', note: '…' })).toEqual({ kind: 'not_connected' })
    expect(douyinCardFromResult({ status: 'refused', reason: 'own_only', code: 28001007 })).toBeNull()
    expect(douyinCardFromResult({ status: 'error', code: 'BUSY' })).toBeNull()
    expect(douyinCardFromResult({ status: 'ok', kind: 'something', videos: [] })).toBeNull()
    expect(douyinCardFromResult(undefined)).toBeNull()
    expect(douyinCardFromResult('not json')).toBeNull()
  })

  it('renders as a card and counts as a step, live and reloaded', () => {
    const live = { toolName: 'douyin_my_works', type: 'tool-call', args: {} } as TurnPart
    const reloaded = { toolName: 'tool_call', type: 'tool-call', args: { name: 'douyin_my_video_text' } } as TurnPart
    const other = { toolName: 'tool_call', type: 'tool-call', args: { name: 'web_search' } } as TurnPart

    expect([processKind(live), processKind(reloaded), processKind(other)]).toEqual(['card', 'card', 'activity'])
  })
})

function renderCard(card: DouyinCard, locale = 'zh') {
  return render(
    <I18nProvider initialLocale={locale}>
      <MemoryRouter initialEntries={['/chat']}>
        <Routes>
          <Route element={<DouyinResultCard card={card} />} path="/chat" />
          <Route element={<p>the IM entry page</p>} path="/im-entry" />
        </Routes>
      </MemoryRouter>
    </I18nProvider>
  )
}

const card = (result: unknown) => douyinCardFromResult(result) as DouyinCard
const submitted = () => vi.mocked(requestComposerSubmit).mock.calls.map(([text]) => text)

describe('the cards', () => {
  let openExternal: ReturnType<typeof vi.fn>

  beforeEach(() => {
    openExternal = vi.fn()
    Object.assign(window, { hermesDesktop: { openExternal } })
    $gatewayState.set('open')
    vi.mocked(requestComposerSubmit).mockClear()
  })

  afterEach(() => {
    cleanup()
    Reflect.deleteProperty(window, 'hermesDesktop')
    $gatewayState.set('idle')
    $connection.set(null)
  })

  it('works: a table of their own videos with the numbers, in 万 past ten thousand', () => {
    const { container } = renderCard(card(WORKS))

    expect(screen.getByText('你的抖音作品 · 3 条')).toBeTruthy()
    expect(screen.getByText('读于 2026-12-07')).toBeTruthy()
    expect(screen.getByText('2.3万')).toBeTruthy()
    expect(container.querySelectorAll('[data-slot="aui_douyin-row"]')).toHaveLength(3)
    expect(container.textContent).not.toContain('7300000000000000001')
  })

  it('a title opens the video on Douyin’s own site', () => {
    renderCard(card(WORKS))
    fireEvent.click(screen.getByTitle('在抖音打开: 第 2 条 vlog'))

    expect(openExternal).toHaveBeenCalledWith(page(2))
  })

  it('sorts by a number, most first, and the other way on a second click', () => {
    const { container } = renderCard(card(WORKS))
    const titles = () => [...container.querySelectorAll('[data-slot="aui_douyin-row"]')].map(row => row.children[1].textContent)

    fireEvent.click(screen.getByRole('button', { name: '按点赞排序' }))
    expect(titles()).toEqual(['第 2 条 vlog', '第 3 条 vlog', '第 1 条 vlog'])

    fireEvent.click(screen.getByRole('button', { name: '按点赞排序' }))
    expect(titles()).toEqual(['第 1 条 vlog', '第 3 条 vlog', '第 2 条 vlog'])
  })

  it('shows 8 rows until opened', () => {
    const { container } = renderCard(card({ ...WORKS, videos: Array.from({ length: 10 }, (_, i) => video(i)) }))

    expect(container.querySelectorAll('[data-slot="aui_douyin-row"]')).toHaveLength(8)
    fireEvent.click(screen.getByRole('button', { name: '展开全部 10 条' }))
    expect(container.querySelectorAll('[data-slot="aui_douyin-row"]')).toHaveLength(10)
  })

  it('「看文案」 and 「读更早的」 ask in the person’s words, and wait while the assistant cannot take it', () => {
    renderCard(card(WORKS))
    const [first] = screen.getAllByRole('button', { name: '看文案' })

    fireEvent.click(first)
    fireEvent.click(screen.getByRole('button', { name: '读更早的' }))
    expect(submitted()).toEqual([
      '读一下我这条抖音作品的文案：「第 1 条 vlog」（作品 ID 7300000000000000001）。',
      '继续读我更早的抖音作品。'
    ])

    act(() => $gatewayState.set('idle'))
    expect((screen.getByRole('button', { name: '读更早的' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('favorites: whose each one is, no 「看文案」 (Douyin reads text of one’s own videos only), and a title placeholder', () => {
    const { container } = renderCard(
      card({
        ...WORKS,
        kind: 'favorites',
        has_more: false,
        videos: [video(1, { author: '小A', title: '', caption: '' }), video(2, { author: '小B' })]
      })
    )

    expect(screen.getByText('你的抖音收藏 · 2 条')).toBeTruthy()
    expect(screen.getByText('作者')).toBeTruthy()
    expect(within(container).getByText('小A')).toBeTruthy()
    expect(screen.getByText('（没有标题）')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '看文案' })).toBeNull()
    expect(screen.queryByRole('button', { name: '读更早的' })).toBeNull()
  })

  it('an empty page says so', () => {
    renderCard(card({ ...WORKS, videos: [], has_more: false }))

    expect(screen.getByText('这个账号还没有作品。')).toBeTruthy()
  })

  it('a video’s text is folded when long, opens, and copies', async () => {
    const writeText = vi.fn(async () => undefined)
    Object.assign(navigator, { clipboard: { writeText } })
    const text = '这是一句很长的文案。'.repeat(40)
    const { container } = renderCard(card({ status: 'ok', video_id: '7300000000000000001', text, chars: text.length }))
    const body = container.querySelector('[data-slot="aui_douyin-text-body"]') as HTMLElement

    expect(screen.getByText(`· ${text.length} 字`)).toBeTruthy()
    expect(body.className).toContain('line-clamp-6')
    fireEvent.click(screen.getByRole('button', { name: '展开' }))
    expect(body.className).not.toContain('line-clamp-6')

    await act(async () => fireEvent.click(screen.getByRole('button', { name: '复制' })))
    expect(writeText).toHaveBeenCalledWith(text)
    expect(screen.getByRole('button', { name: '已复制' })).toBeTruthy()
  })

  it('a video without text says so, with nothing to copy', () => {
    renderCard(card({ status: 'ok', video_id: '7300000000000000001', text: '' }))

    expect(screen.getByText('这条视频没有读到文案。')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '复制' })).toBeNull()
  })

  it('not connected: 「去连接」 opens 连接微信和飞书, where the Douyin section is', () => {
    Object.assign(window, { hermesDesktop: { openExternal, douyin: { status: vi.fn() } } })
    renderCard({ kind: 'not_connected' })

    expect(screen.getByText('还没有连接抖音')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '去连接' }))
    expect(screen.getByText('the IM entry page')).toBeTruthy()
  })

  it.each([
    ['a shell without the Douyin bridge', () => Object.assign(window, { hermesDesktop: { openExternal } })],
    [
      'a remote engine',
      () => {
        Object.assign(window, { hermesDesktop: { openExternal, douyin: { status: vi.fn() } } })
        $connection.set({ mode: 'remote' } as never)
      }
    ]
  ])('not connected, on %s: no button to a connection this computer does not hold', (_label, arrange) => {
    arrange()
    renderCard({ kind: 'not_connected' })

    expect(screen.getByText('还没有连接抖音')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '去连接' })).toBeNull()
  })

  it('English reads English', () => {
    renderCard(card(WORKS), 'en')

    expect(screen.getByText('Your Douyin videos · 3')).toBeTruthy()
    expect(screen.getByText('23,456')).toBeTruthy()
  })
})

describe('the status Settings reads', () => {
  afterEach(() => Reflect.deleteProperty(window, 'hermesDesktop'))

  it.each([
    ['no bridge', undefined],
    ['a bridge that throws', { status: vi.fn(async () => Promise.reject(new Error('gone'))) }],
    ['Douyin not open here', { status: vi.fn(async () => ({ available: false, connected: true, expired: false })) }]
  ])('%s reads as hidden', async (_label, douyin) => {
    Object.assign(window, { hermesDesktop: douyin ? { douyin } : {} })

    expect(await readDouyinStatus()).toEqual({ available: false, connected: false, expired: false })
  })
})
