/**
 * hc-1322 「把这套做法学下来」 on the real chat composer: in single-thread product
 * mode the "+" menu has the row; picking it sends `/learn` (learn from this
 * conversation) through this composer's own submit; it is off, with the reason
 * on hover, while a turn runs and before there is a finished reply to learn
 * from. Developer mode and the switch off keep the menu they had.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { ChatBar } from '@/app/chat/composer'
import { onComposerSubmitRequest } from '@/app/chat/composer/focus'
import { ComposerSurfaceProvider } from '@/app/chat/composer/scope'
import type { ChatBarState } from '@/app/chat/composer/types'
import { stubThreadEnvironment, ThreadRuntime } from '@/components/assistant-ui/test-utils'
import { I18nProvider, setRuntimeI18nLocale } from '@/i18n'
import { LEARNED_METHODS_COPY } from '@/i18n/learned-methods'
import type { ChatMessage } from '@/lib/chat-messages'
import { $authState } from '@/store/auth'
import { clearSessionDraft, mainComposerScope } from '@/store/composer'
import { $activeSessionId, $busy, $messages, $selectedStoredSessionId } from '@/store/session'
import { setSingleThreadFlagForTest } from '@/store/single-thread'
import { setToolViewMode } from '@/store/tool-view'
import { openAddMenu, stubMenuPointerApis } from '@/test/composer-add-menu'
import { englishWords, readableText } from '@/test/zh-copy'

vi.mock('@/hermes', async importActual => ({
  ...(await importActual<Record<string, unknown>>()),
  getMoaModels: vi.fn(async () => null),
  getSkills: vi.fn(async () => [])
}))

const COPY = LEARNED_METHODS_COPY.zh.entry
const ADD_MENU = '添加图片、文件和更多'
const SURFACE = 'surface-learn'

const STATE: ChatBarState = {
  model: { canSwitch: true, model: 'apex-flash', provider: 'custom' },
  tools: { enabled: true, label: 'Add context' },
  voice: { active: false, enabled: true }
}

const asked: ChatMessage = { id: 'u-1', parts: [{ text: '把这三条剪成一条', type: 'text' }], role: 'user' }
const answered: ChatMessage = { id: 'a-1', parts: [{ text: '剪好了。', type: 'text' }], role: 'assistant' }

// What the row asks the composer to send, seen as it is asked (synchronously, on the click).
let requested: string[] = []

let stopListening = () => {}

async function renderComposer({ busy = false } = {}) {
  const onSubmit = vi.fn(async (_value: string) => true)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <I18nProvider configClient={null} initialLocale="zh">
          <ThreadRuntime messages={[]}>
            {/* What ChatView gives the main composer: its surface id, in context and on the DOM. */}
            <ComposerSurfaceProvider value={SURFACE}>
              <div data-composer-surface-id={SURFACE} data-composer-target="main">
                <ChatBar
                  busy={busy}
                  disabled={false}
                  onCancel={() => {}}
                  onPickFiles={() => {}}
                  onPickFolders={() => {}}
                  onPickImages={() => {}}
                  onSubmit={onSubmit}
                  state={STATE}
                />
              </div>
            </ComposerSurfaceProvider>
          </ThreadRuntime>
        </I18nProvider>
      </MemoryRouter>
    </QueryClientProvider>
  )

  await screen.findByRole('button', { name: ADD_MENU })
  openAddMenu(window.document.body, ADD_MENU)
  await waitFor(() => expect(screen.queryAllByRole('menuitem').length).toBeGreaterThan(0))

  return onSubmit
}

const learnRow = () => screen.queryByRole('menuitem', { name: new RegExp(`^${COPY.label}`) })

async function hoverReason(): Promise<string> {
  const off = window.document.querySelector('[data-learn-entry-off]') as HTMLElement

  fireEvent.pointerMove(off, { pointerType: 'mouse' })

  return (await screen.findByRole('tooltip')).textContent ?? ''
}

beforeAll(() => {
  stubMenuPointerApis()
})

beforeEach(() => {
  stubThreadEnvironment()
  setRuntimeI18nLocale('zh')
  setSingleThreadFlagForTest(true)
  setToolViewMode('product')
  $authState.set({ ...$authState.get(), enabled: true, gateReason: null, status: 'signed-in' })
  // A new chat's composer: no session slice, so the view reads the draft atoms.
  $activeSessionId.set(null)
  $selectedStoredSessionId.set(null)
  $busy.set(false)
  $messages.set([asked, answered])
  requested = []
  stopListening = onComposerSubmitRequest(({ text }) => requested.push(text))
})

afterEach(() => {
  stopListening()
  cleanup()
  mainComposerScope.clear()
  clearSessionDraft(null)
  $busy.set(false)
  $messages.set([])
  setSingleThreadFlagForTest(false)
  setToolViewMode('product')
  setRuntimeI18nLocale('en')
  vi.unstubAllGlobals()
})

describe('「把这套做法学下来」 in the "+" menu, single-thread product mode', () => {
  it('after a finished reply, picking it sends /learn for this conversation through this composer', async () => {
    const onSubmit = await renderComposer()
    const row = learnRow()!

    expect(row.getAttribute('data-disabled')).toBeNull()
    expect(row.textContent).toContain(COPY.hint)

    fireEvent.click(row)

    expect(requested).toEqual(['/learn'])
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    expect(onSubmit.mock.calls[0]?.[0]).toBe('/learn')
  })

  it('is off while a turn runs, and says why on hover', async () => {
    $busy.set(true)
    const onSubmit = await renderComposer({ busy: true })
    const row = learnRow()!

    expect(row.getAttribute('data-disabled')).toBe('')
    expect(await hoverReason()).toBe(COPY.busy)

    fireEvent.click(row)
    expect(requested).toEqual([])
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it.each<[string, ChatMessage[]]>([
    ['a new conversation', []],
    ['only your message so far', [asked]],
    ['a reply still being written', [asked, { ...answered, pending: true }]],
    ['a reply that failed', [asked, { ...answered, error: '没连上' }]]
  ])('is off with %s, and says why on hover', async (_case, messages) => {
    $messages.set(messages)
    const onSubmit = await renderComposer()
    const row = learnRow()!

    expect(row.getAttribute('data-disabled')).toBe('')
    expect(await hoverReason()).toBe(COPY.nothingYet)

    fireEvent.click(row)
    expect(requested).toEqual([])
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('reads in Chinese: no English, no command, no engine words', async () => {
    $messages.set([])
    await renderComposer()
    const row = learnRow()!
    const reason = await hoverReason()

    expect(englishWords(`${readableText(row)}\n${reason}`)).toEqual([])
    expect(`${row.textContent}${reason}`).not.toMatch(/\/learn|Hermes/i)
  })
})

describe('outside single-thread product mode the "+" menu has no such row', () => {
  it.each([
    ['developer mode', () => setToolViewMode('technical')],
    ['the switch off', () => setSingleThreadFlagForTest(false)]
  ])('%s', async (_case, arrange) => {
    arrange()
    await renderComposer()

    // Landing check: the menu did open.
    expect(screen.queryAllByRole('menuitem').length).toBeGreaterThan(0)
    expect(learnRow()).toBeNull()
    expect(window.document.querySelector('[data-learn-entry]')).toBeNull()
  })
})
