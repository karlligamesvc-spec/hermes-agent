import { AssistantRuntimeProvider, type ThreadMessage, useExternalStoreRuntime } from '@assistant-ui/react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { onComposerSubmitRequest } from '@/app/chat/composer/focus'
import { $gatewayState } from '@/store/session'

import { Thread } from '.'

// hc-575's generation-ladder cards are a platform feature with no upstream
// counterpart: `gen_ladder` tool results carry a `gen-ladder/1` card that the
// desktop draws inline, and every control tap goes back to the agent as a fresh
// user turn. Upstream's ChainToolFallback has no such branch, so a `gen_ladder`
// part would fall through to the generic tool row — a JSON blob where a card
// with priced buttons belongs. hc-590 retired the monolith that owned this
// branch; these pin it in the tree that replaced it.

const createdAt = new Date('2026-07-27T00:00:00.000Z')

class TestResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

vi.stubGlobal('ResizeObserver', TestResizeObserver)
vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
  window.setTimeout(() => callback(performance.now()), 0)
)
vi.stubGlobal('cancelAnimationFrame', (id: number) => window.clearTimeout(id))
vi.stubGlobal('CSS', { escape: (str: string) => str })

Element.prototype.scrollTo = function scrollTo() {}

function stubOffsetDimension(
  prop: 'offsetHeight' | 'offsetWidth',
  clientProp: 'clientHeight' | 'clientWidth',
  fallback: number
) {
  const previous = Object.getOwnPropertyDescriptor(HTMLElement.prototype, prop)

  Object.defineProperty(HTMLElement.prototype, prop, {
    configurable: true,
    get() {
      return previous?.get?.call(this) || (this as HTMLElement)[clientProp] || fallback
    }
  })
}

stubOffsetDimension('offsetWidth', 'clientWidth', 800)
stubOffsetDimension('offsetHeight', 'clientHeight', 600)

// A `gen-ladder/1` envelope exactly as the platform tool returns it: the card
// under `card`, plus the agent-private fields the render layer must ignore.
function genLadderResult() {
  return {
    directive: 'wait for the user to confirm before spending',
    internal: { ledger_ref: 'must-not-render' },
    card: {
      protocol_version: 'gen-ladder/1',
      type: 'draft_gate',
      stage: 'prompt',
      modality: 'image',
      language: 'en',
      title: 'Ready to draft',
      ladder: [
        { key: 'prompt', label: 'Prompt', status: 'done' },
        { key: 'draft', label: 'Drafts', status: 'current' }
      ],
      actions: [
        {
          id: 'draft_go',
          label: 'Draft it',
          kind: 'spend',
          target_stage: 'draft',
          price: { display: '¥1.20', amount_cents: 120, currency: 'CNY' }
        }
      ]
    }
  }
}

function toolMessage(toolName: string, result: unknown): ThreadMessage {
  return {
    id: 'assistant-1',
    role: 'assistant',
    content: [
      {
        type: 'tool-call',
        toolCallId: 'call-1',
        toolName,
        args: {},
        argsText: '{}',
        result
      }
    ],
    status: { type: 'complete', reason: 'stop' },
    createdAt,
    metadata: {
      unstable_state: null,
      unstable_annotations: [],
      unstable_data: [],
      steps: [],
      custom: {}
    }
  } as ThreadMessage
}

function Harness({ result, toolName = 'gen_ladder' }: { result: unknown; toolName?: string }) {
  const runtime = useExternalStoreRuntime<ThreadMessage>({
    messages: [toolMessage(toolName, result)],
    isRunning: false,
    onNew: async () => {}
  })

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <div data-composer-surface-id="main-test-surface" data-composer-target="main">
        <Thread />
      </div>
    </AssistantRuntimeProvider>
  )
}

beforeEach(() => {
  $gatewayState.set('open')
})

afterEach(() => {
  cleanup()
  $gatewayState.set('idle')
})

describe('gen_ladder tool part', () => {
  it('draws the card instead of the generic tool row', async () => {
    const { container } = render(<Harness result={genLadderResult()} />)

    expect(await screen.findByText('Ready to draft')).toBeTruthy()
    expect(container.querySelector('[data-slot="gen-ladder-card"]')).not.toBeNull()
    expect(
      container.querySelector('[data-tool-row]'),
      'gen_ladder fell through to the generic tool fallback — the card branch is gone'
    ).toBeNull()
  })

  it('never surfaces the agent-private envelope fields', async () => {
    const { container } = render(<Harness result={genLadderResult()} />)

    await screen.findByText('Ready to draft')

    expect(container.textContent).not.toContain('must-not-render')
    expect(container.textContent).not.toContain('wait for the user to confirm')
  })

  it('forwards a priced tap to the composer as a user turn', async () => {
    const submitted: string[] = []
    const unsubscribe = onComposerSubmitRequest(detail => submitted.push(detail.text))

    render(<Harness result={genLadderResult()} />)

    fireEvent.click(await screen.findByRole('button', { name: /Draft it/ }))

    // The bus defers to a macrotask so the click handler finishes first.
    await waitFor(() => expect(submitted).toEqual(['Confirm: Draft it']))

    unsubscribe()
  })

  it('locks the card while the gateway is down, so a priced button cannot fire', async () => {
    $gatewayState.set('connecting')

    const submitted: string[] = []
    const unsubscribe = onComposerSubmitRequest(detail => submitted.push(detail.text))

    render(<Harness result={genLadderResult()} />)

    fireEvent.click(await screen.findByRole('button', { name: /Draft it/ }))
    await new Promise(resolve => window.setTimeout(resolve, 0))

    expect(submitted).toEqual([])

    unsubscribe()
  })

  it('renders nothing when the result carries no card', async () => {
    const { container } = render(<Harness result={{ ok: true }} />)

    await waitFor(() => expect(container.querySelector('[data-slot="aui_thread-viewport"]')).not.toBeNull())

    expect(container.querySelector('[data-slot="gen-ladder-card"]')).toBeNull()
    expect(container.querySelector('[data-tool-row]')).toBeNull()
  })
})

// hc-1219: a 剪映 draft the engine wrote is a card with 「在剪映中打开」, both
// live (the part names jianying_draft) and reloaded (the `tool_call` bridge the
// model called). An error keeps the generic row, which says what went wrong.
function jianyingMessage(toolName: string, args: Record<string, unknown>, result: unknown): ThreadMessage {
  const message = toolMessage(toolName, result)
  const [part] = message.content as unknown as [Record<string, unknown>]

  Object.assign(part, { args, argsText: JSON.stringify(args) })

  return message
}

function JianyingHarness({ message }: { message: ThreadMessage }) {
  const runtime = useExternalStoreRuntime<ThreadMessage>({ messages: [message], isRunning: false, onNew: async () => {} })

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <Thread />
    </AssistantRuntimeProvider>
  )
}

const JIANYING_RESULT = JSON.stringify({
  status: 'written',
  draft: { name: '夏日 vlog', folder: '/Users/u/drafts/夏日 vlog', seconds: 14, shots: 4, subtitles: 4 },
  jianying: { version: '11.7.0', platform: 'darwin', registered: true },
  problem: null
})

describe('jianying_draft tool part', () => {
  it.each([
    ['live', 'jianying_draft', { timeline: '/t.json' }],
    ['reloaded through the bridge', 'tool_call', { name: 'jianying_draft', arguments: { timeline: '/t.json' } }]
  ])('draws the draft card, %s', async (_label, toolName, args) => {
    const { container } = render(<JianyingHarness message={jianyingMessage(toolName, args, JIANYING_RESULT)} />)

    await waitFor(() => expect(container.querySelector('[data-slot="aui_jianying-draft"]')).not.toBeNull())
    expect(container.querySelector('[data-slot="aui_jianying-draft-title"]')?.textContent).toContain('夏日 vlog')
    expect(container.textContent).not.toContain('/Users/u/drafts')
  })

  it('an error is the generic row, not a card', async () => {
    const error = JSON.stringify({ error: '找不到第 2 个镜头的素材：b.mp4' })
    const { container } = render(<JianyingHarness message={jianyingMessage('jianying_draft', {}, error)} />)

    await waitFor(() => expect(container.querySelector('[data-slot="aui_thread-viewport"]')).not.toBeNull())
    expect(container.querySelector('[data-slot="aui_jianying-draft"]')).toBeNull()
  })
})

// hc-1329: what the engine read from the person's own 抖音 account is a card, live
// and reloaded through the bridge; a refusal keeps the generic row and the
// assistant's words. Every title and id is made up.
const DOUYIN_WORKS = JSON.stringify({
  status: 'ok',
  kind: 'works',
  read_on: '2026-12-07',
  videos: [
    {
      id: '7300000000000000001',
      published: '2026-11-11 20:15',
      title: '第一条 vlog',
      caption: '',
      likes: 1200,
      comments: 3,
      shares: 1,
      collects: 40,
      link: 'https://www.douyin.com/video/7300000000000000001'
    }
  ],
  has_more: false,
  cursor: null,
  note: '数据是从用户连接的抖音账号读到的'
})

describe('douyin tool parts', () => {
  it.each([
    ['live', 'douyin_my_works', { count: 20 }],
    ['reloaded through the bridge', 'tool_call', { name: 'douyin_my_works', arguments: { count: 20 } }]
  ])('draws the works table, %s, without the note to the model', async (_label, toolName, args) => {
    const { container } = render(<JianyingHarness message={jianyingMessage(toolName, args, DOUYIN_WORKS)} />)

    await waitFor(() => expect(container.querySelector('[data-slot="aui_douyin-videos"]')).not.toBeNull())
    expect(container.querySelector('[data-slot="aui_douyin-row"]')?.textContent).toContain('第一条 vlog')
    expect(container.textContent).not.toContain('数据是从用户连接的抖音账号读到的')
  })

  it('a refusal is the generic row, not a card', async () => {
    const refusal = JSON.stringify({ status: 'refused', reason: 'own_only', code: 28001007, note: '…' })
    const { container } = render(<JianyingHarness message={jianyingMessage('douyin_my_video_text', {}, refusal)} />)

    await waitFor(() => expect(container.querySelector('[data-slot="aui_thread-viewport"]')).not.toBeNull())
    expect(container.querySelector('[data-slot^="aui_douyin"]')).toBeNull()
  })
})
