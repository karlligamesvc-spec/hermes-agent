// The real core contributions and bundled plugins the palette lists.
import '@/app/contrib/controller'

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { CommandPalette } from '@/app/command-palette'
import { $pluginRecords } from '@/contrib/plugins-store'
import { I18nProvider, setRuntimeI18nLocale } from '@/i18n'
import { queryClient } from '@/lib/query-client'
import { $authState } from '@/store/auth'
import { $commandPaletteSeed, closeCommandPalette, openCommandPalette } from '@/store/command-palette'
import { openFolderAsProject } from '@/store/projects'
import { setSingleThreadFlagForTest } from '@/store/single-thread'
import { setToolViewMode } from '@/store/tool-view'

/**
 * hc-1324: every way product mode could still reach a developer page —
 * 能力 (skills, toolsets, MCP, plugins), 消息平台, 记忆图谱, 配置档案, 代理,
 * 导入会话, Webhooks — or open a folder as a project.
 *
 * hc-1085 folded their ⌘K nav rows and shortcuts; this file selects every row
 * ⌘K lists for the searches that reach them, and keeps a census of every place
 * the renderer writes one of their routes. The routes themselves are closed in
 * product mode on the real surface (surfaces.test.tsx), the overlays never open
 * (use-overlay-routing.test.tsx), and `/journey` answers with a hint
 * (desktop-slash-commands.test.ts).
 */

vi.mock('@/hermes', async importActual => ({
  ...(await importActual<Record<string, unknown>>()),
  getEnvVars: vi.fn(async () => ({})),
  // One MCP server, so ⌘K has a server row to list.
  getHermesConfigRecord: vi.fn(async () => ({
    mcp_servers: { 'demo-server': { command: 'demo-mcp' } },
    memory: { memory_enabled: true }
  })),
  getHermesConfigSchema: vi.fn(async () => ({ fields: {} })),
  getMoaModels: vi.fn(async () => null),
  getSkills: vi.fn(async () => []),
  listAllProfileSessions: vi.fn(async () => ({ sessions: [] }))
}))

// A typed folder path opens it as a project, which asks main for nothing here.
vi.mock('@/store/projects', async importActual => ({
  ...(await importActual<Record<string, unknown>>()),
  openFolderAsProject: vi.fn(async () => undefined)
}))

// Bot Mode's clocks, sockets and sweeps (the controller loads the bundled plugins).
vi.mock('@/plugins/hermes-bots/avatar', async importActual => ({
  ...(await importActual<Record<string, unknown>>()),
  startFaceClock: vi.fn(),
  stopFaceClock: vi.fn()
}))
vi.mock('@/plugins/hermes-bots/relay', async importActual => ({
  ...(await importActual<Record<string, unknown>>()),
  startBotRelay: vi.fn(),
  stopBotRelay: vi.fn()
}))
vi.mock('@/plugins/hermes-bots/session-sweep', async importActual => ({
  ...(await importActual<Record<string, unknown>>()),
  startHideSweepScheduler: vi.fn()
}))
vi.mock('@/plugins/hermes-bots/group-chat', async importActual => ({
  ...(await importActual<Record<string, unknown>>()),
  pullGroupChatServerState: vi.fn(async () => false),
  scheduleGroupChatServerSync: vi.fn(),
  stopGroupChatServerSync: vi.fn()
}))

class TestResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeAll(() => {
  vi.stubGlobal('ResizeObserver', TestResizeObserver)
  Element.prototype.scrollIntoView ??= () => undefined
})

afterAll(() => {
  vi.unstubAllGlobals()
})

type Mode = 'developer' | 'product' | 'switch-off'

const signedOut = $authState.get()
const pluginRecords = $pluginRecords.get()

function setMode(mode: Mode): void {
  // Tool view first: switch-on-then-developer would pass through product mode on the way.
  setToolViewMode(mode === 'developer' ? 'technical' : 'product')
  setSingleThreadFlagForTest(mode !== 'switch-off')
}

function seedAccount(): void {
  $authState.set({
    ...signedOut,
    account: { email: 'creator@example.com', name: '' } as never,
    accountId: 'acct-1',
    enabled: true,
    modelTiers: true,
    status: 'signed-in'
  })
  // One installed plugin, so ⌘K has a plugin row to list.
  $pluginRecords.set({
    ...pluginRecords,
    'demo-plugin': { id: 'demo-plugin', kind: 'disk', name: 'Demo plugin', status: 'loaded' }
  })
}

afterEach(() => {
  cleanup()
  act(() => closeCommandPalette())
  setMode('switch-off')
  $authState.set(signedOut)
  $pluginRecords.set(pluginRecords)
  setRuntimeI18nLocale('en')
  vi.mocked(openFolderAsProject).mockClear()
})

let location = ''

function LocationProbe() {
  const current = useLocation()
  location = `${current.pathname}${current.search}`

  return null
}

// Written out here rather than read from routes.ts: the check must not reuse what it checks.
const DEVELOPER_PAGES = ['/skills', '/messaging', '/starmap', '/profiles', '/agents', '/session-import', '/webhooks']

/** The developer page a location opens, `null` for any other. */
function developerPageOf(path: string): null | string {
  const pathname = new URL(path, 'https://apex.invalid').pathname.toLowerCase()

  return DEVELOPER_PAGES.find(page => pathname === page || pathname.startsWith(`${page}/`)) ?? null
}

const FOLDER = '/Users/creator/Movies/vlog'
const SEEDS = ['', 'skills', 'tools', 'mcp', 'demo-server', 'plugin', 'Demo plugin', 'memory', '记忆', 'import', FOLDER]

async function openPalette(seed: string): Promise<HTMLElement[]> {
  const { baseElement } = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/chat-a']}>
        <I18nProvider configClient={null} initialLocale="zh">
          <CommandPalette />
          <LocationProbe />
        </I18nProvider>
      </MemoryRouter>
    </QueryClientProvider>
  )

  act(() => {
    $commandPaletteSeed.set(seed || null)
    openCommandPalette()
  })
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 120))
  })

  return [...baseElement.querySelectorAll<HTMLElement>('[cmdk-item]')]
}

/** Select every row ⌘K lists for each seed, one per fresh palette, and say where each one went. */
async function everyRowsLanding(): Promise<{ label: string; to: string }[]> {
  const landings: { label: string; to: string }[] = []

  for (const seed of SEEDS) {
    const count = (await openPalette(seed)).length
    act(() => closeCommandPalette())
    cleanup()

    for (let index = 0; index < count; index++) {
      const row = (await openPalette(seed))[index]
      location = '/chat-a'
      act(() => fireEvent.click(row))
      landings.push({ label: (row.textContent ?? '').trim(), to: location })
      act(() => closeCommandPalette())
      cleanup()
    }
  }

  return landings
}

describe('⌘K: every row the product palette lists', () => {
  it('opens no developer page and no folder as a project', async () => {
    seedAccount()
    setMode('product')

    const landings = await everyRowsLanding()

    // The check can see a landing at all: 设置 and 记忆's rows are there.
    expect(landings.filter(landing => landing.to.startsWith('/settings')).length).toBeGreaterThanOrEqual(2)

    expect(
      landings.filter(landing => developerPageOf(landing.to)).map(landing => `${landing.label} → ${landing.to}`)
    ).toEqual([])
    expect(openFolderAsProject).not.toHaveBeenCalled()
  }, 180_000)

  it.each(['developer', 'switch-off'] as const)(
    '%s: the same searches reach every developer page (so the check above can see them)',
    async mode => {
      seedAccount()
      setMode(mode)

      const reached = new Set((await everyRowsLanding()).map(landing => landing.to))

      for (const to of [
        '/skills',
        '/skills?tab=skills',
        '/skills?tab=toolsets',
        '/skills?tab=mcp',
        '/skills?tab=plugins',
        '/skills?tab=mcp&server=demo-server',
        '/skills?tab=plugins&plugin=demo-plugin',
        '/messaging',
        '/starmap',
        '/profiles',
        '/agents',
        '/session-import'
      ]) {
        expect(reached, to).toContain(to)
      }

      expect(openFolderAsProject).toHaveBeenCalledWith(FOLDER)
    },
    180_000
  )
})

/**
 * Census (hard rule 12): every place the renderer writes a developer page's
 * route, and what product mode does with it. A new one fails here until it is
 * placed. Whatever the list says, the routes themselves are closed in product
 * mode (surfaces.tsx), so a missed door lands on the conversation, never on
 * the page. routes.ts, which defines them, is left out.
 */
const EXITS: Record<string, string> = {
  'app/chat/composer/status-stack/index.tsx → AGENTS_ROUTE':
    'the subagent group’s 「Agents」 button: drawn only for a stack with no session, which has no subagents',
  'app/chat/route-tile.tsx → MESSAGING_ROUTE':
    'a page tile opened from the developer sidebar: product mode leaves it out (hc-1324)',
  'app/chat/route-tile.tsx → SKILLS_ROUTE':
    'a page tile opened from the developer sidebar: product mode leaves it out (hc-1324)',
  'app/chat/sidebar/profile-switcher.tsx → PROFILES_ROUTE':
    'the session sidebar’s profile menu; product mode shows the single-thread sidebar',
  'app/command-palette/index.tsx → AGENTS_ROUTE': '⌘K nav-agents: folded (hc-1085)',
  'app/command-palette/index.tsx → MESSAGING_ROUTE': '⌘K nav-messaging: folded (hc-1085)',
  'app/command-palette/index.tsx → PROFILES_ROUTE': '⌘K nav-profiles: folded (hc-1085)',
  'app/command-palette/index.tsx → SESSION_IMPORT_ROUTE': '⌘K session-import: folded (hc-1085)',
  'app/command-palette/index.tsx → SKILLS_ROUTE':
    '⌘K nav-skills (hc-1085); the tab rows cap-*, the MCP server rows and the installed-plugin rows (hc-1324): folded',
  'app/command-palette/index.tsx → STARMAP_ROUTE': '⌘K nav-starmap: folded (hc-1085)',
  'app/contrib/mcp-install-deeplink-dialog.tsx → /skills':
    'where an MCP install from a hermes:// link lands: closed in product mode, so it stays on the conversation',
  'app/hooks/use-keybinds.ts → AGENTS_ROUTE': 'the nav.agents shortcut: inert in product mode',
  'app/hooks/use-keybinds.ts → MESSAGING_ROUTE': 'the nav.messaging shortcut: inert in product mode',
  'app/hooks/use-keybinds.ts → PROFILES_ROUTE': 'the nav.profiles shortcut: inert in product mode',
  'app/hooks/use-keybinds.ts → SKILLS_ROUTE': 'the nav.skills shortcut: inert in product mode',
  'app/session/hooks/use-route-resume.ts → /messaging':
    'not a way in: keeps a reload on the page from resuming a session',
  'app/session/hooks/use-route-resume.ts → /skills': 'not a way in: keeps a reload on the page from resuming a session',
  'app/settings/moved-tabs.ts → SKILLS_ROUTE':
    'old Settings › MCP / 插件 links: product mode keeps them on 个性化 (hc-1324)',
  'app/settings/plugin-install-modal.tsx → /skills':
    'where a plugin install lands: closed in product mode, so it stays on the conversation',
  'app/shell/hooks/use-overlay-routing.ts → AGENTS_ROUTE':
    'openAgents (the status bar, which product mode drops): the overlay never opens in product mode (hc-1324)',
  'app/shell/hooks/use-overlay-routing.ts → STARMAP_ROUTE':
    'openStarmap, /journey’s action: the command answers with a hint, and the overlay never opens (hc-1324)',
  'app/shell/hooks/use-statusbar-items.tsx → WEBHOOKS_ROUTE':
    'the status bar’s webhooks item; product mode’s bar drops it',
  'lib/desktop-slash-commands.ts → /skills': 'the /skills slash command, not the page: it answers with a note',
  'plugins/kanban/api.ts → /profiles': 'the Kanban plugin’s API path, not a route',
  'store/business-workspace.ts → SKILLS_ROUTE':
    'the legacy sidebar’s contract (a rollback flag); product mode shows the single-thread sidebar'
}

const SRC = join(__dirname)

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name)

    if (statSync(path).isDirectory()) {
      return name === '__identity__' || name === 'node_modules' ? [] : sourceFiles(path)
    }

    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : []
  })
}

function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')
}

describe('census: every route into a developer page', () => {
  it('is placed', () => {
    const found = new Set<string>()

    for (const file of sourceFiles(SRC)) {
      const name = relative(SRC, file)

      if (name === join('app', 'routes.ts')) {
        continue
      }

      const source = withoutComments(readFileSync(file, 'utf8'))

      for (const match of source.matchAll(
        /\b(SKILLS|MESSAGING|STARMAP|PROFILES|AGENTS|SESSION_IMPORT|WEBHOOKS)_ROUTE\b/g
      )) {
        found.add(`${name} → ${match[0]}`)
      }

      for (const match of source.matchAll(
        /['"`](\/(?:skills|messaging|starmap|profiles|agents|session-import|webhooks))\b/g
      )) {
        found.add(`${name} → ${match[1]}`)
      }
    }

    expect([...found].sort()).toEqual(Object.keys(EXITS).sort())
  })
})
