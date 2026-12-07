// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, useLocation, useNavigate } from 'react-router'
import { afterEach, describe, expect, it } from 'vitest'

import { PROFILE_STATS_ROUTE, SETTINGS_ROUTE } from '@/app/routes'
import { setSingleThreadFlagForTest } from '@/store/single-thread'
import { setToolViewMode } from '@/store/tool-view'

import { useOverlayRouting } from './use-overlay-routing'

function RoutingHarness() {
  const location = useLocation()
  const navigate = useNavigate()
  const overlay = useOverlayRouting()

  return (
    <>
      <output aria-label="route">{`${location.pathname}${location.search}${location.hash}`}</output>
      <button onClick={() => navigate(PROFILE_STATS_ROUTE)} type="button">
        Profile
      </button>
      <button onClick={() => navigate(SETTINGS_ROUTE)} type="button">
        Settings
      </button>
      <button onClick={overlay.closeOverlayToPreviousRoute} type="button">
        Close overlay
      </button>
    </>
  )
}

afterEach(cleanup)

describe('useOverlayRouting account handoff', () => {
  it('keeps the exact underlying route through Profile → Settings', () => {
    render(
      <MemoryRouter initialEntries={['/projects?cursor=next#project-row']}>
        <RoutingHarness />
      </MemoryRouter>
    )

    fireEvent.click(screen.getByRole('button', { name: 'Profile' }))
    expect(screen.getByRole('status', { name: 'route' }).textContent).toBe('/profile')

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    expect(screen.getByRole('status', { name: 'route' }).textContent).toBe('/settings')

    fireEvent.click(screen.getByRole('button', { name: 'Close overlay' }))
    expect(screen.getByRole('status', { name: 'route' }).textContent).toBe('/projects?cursor=next#project-row')
  })
})

type Mode = 'developer' | 'product' | 'switch-off'

function setMode(mode: Mode): void {
  // Tool view first: switch-on-then-developer would pass through product mode on the way.
  setToolViewMode(mode === 'developer' ? 'technical' : 'product')
  setSingleThreadFlagForTest(mode !== 'switch-off')
}

// The overlays wiring.tsx draws for each route, by the flag it reads.
const DEVELOPER_OVERLAYS = {
  '/agents': 'agentsOpen',
  '/profiles': 'profilesOpen',
  '/session-import': 'sessionImportOpen',
  '/starmap': 'starmapOpen',
  '/webhooks': 'webhooksOpen'
} as const

let flags: Record<string, unknown> = {}

function FlagProbe() {
  flags = { ...useOverlayRouting() }

  return null
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <FlagProbe />
    </MemoryRouter>
  )
}

describe('hc-1324: the developer overlays in single-thread product mode', () => {
  afterEach(() => setMode('switch-off'))

  it.each(Object.entries(DEVELOPER_OVERLAYS))(
    'product mode: %s never opens (not even for the frame before its route turns back)',
    (path, flag) => {
      setMode('product')
      renderAt(path)

      expect(flags[flag]).toBe(false)
    }
  )

  it.each(['developer', 'switch-off'] as const)('%s: each opens on its route, as ever', mode => {
    setMode(mode)

    for (const [path, flag] of Object.entries(DEVELOPER_OVERLAYS)) {
      renderAt(path)
      expect(flags[flag], path).toBe(true)
      cleanup()
    }
  })

  it('switching to developer mode opens the one on screen; switching back closes it', () => {
    setMode('product')
    renderAt('/starmap')
    expect(flags.starmapOpen).toBe(false)

    act(() => setMode('developer'))
    expect(flags.starmapOpen).toBe(true)

    act(() => setToolViewMode('product'))
    expect(flags.starmapOpen).toBe(false)
  })

  it.each(['/settings', '/profile', '/command-center'])('product mode keeps %s, which it has', path => {
    setMode('product')
    renderAt(path)

    expect(flags.settingsOpen || flags.profileStatsOpen || flags.commandCenterOpen).toBe(true)
  })
})
