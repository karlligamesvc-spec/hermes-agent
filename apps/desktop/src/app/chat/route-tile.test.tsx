import { act } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { registry } from '@/contrib/registry'
import { $routeTiles, type RouteTile } from '@/store/route-tiles'
import { setSingleThreadFlagForTest } from '@/store/single-thread'
import { setToolViewMode } from '@/store/tool-view'

import { watchRouteTiles } from './route-tile'

/**
 * hc-1324: a page docked beside the conversation in developer mode (能力 or
 * 消息平台, opened from the developer sidebar) stays out of single-thread product
 * mode, which has no such pages. 产物 and plugin pages stay: product mode has
 * 产物, and the user installed the plugins. The saved tiles are left as they
 * are, so developer mode gets them back.
 */

type Mode = 'developer' | 'product' | 'switch-off'

function setMode(mode: Mode): void {
  // Tool view first: switch-on-then-developer would pass through product mode on the way.
  act(() => {
    setToolViewMode(mode === 'developer' ? 'technical' : 'product')
    setSingleThreadFlagForTest(mode !== 'switch-off')
  })
}

const SAVED: RouteTile[] = [
  { dir: 'right', path: '/skills' },
  { dir: 'right', path: '/messaging' },
  { dir: 'right', path: '/artifacts' },
  { dir: 'right', path: '/my-atlas' }
]

const ALL = ['route-tile:/artifacts', 'route-tile:/messaging', 'route-tile:/my-atlas', 'route-tile:/skills']
const KEPT = ['route-tile:/artifacts', 'route-tile:/my-atlas']

function tilesOnScreen(): string[] {
  return registry
    .getArea('panes')
    .map(contribution => contribution.id)
    .filter(id => id.startsWith('route-tile:'))
    .sort()
}

// Once per app, like controller.tsx.
watchRouteTiles()

afterEach(() => {
  setMode('switch-off')
  act(() => $routeTiles.set([]))
})

describe('route tiles in single-thread product mode', () => {
  it.each(['developer', 'switch-off'] as const)('%s: every saved tile is on screen', mode => {
    setMode(mode)
    act(() => $routeTiles.set(SAVED))

    expect(tilesOnScreen()).toEqual(ALL)
  })

  it('product mode: the 能力 and 消息平台 tiles leave; what is saved stays as it was', () => {
    setMode('product')
    act(() => $routeTiles.set(SAVED))

    expect(tilesOnScreen()).toEqual(KEPT)
    expect($routeTiles.get()).toEqual(SAVED)
  })

  it('switching modes takes them out and brings them back', () => {
    setMode('developer')
    act(() => $routeTiles.set(SAVED))
    expect(tilesOnScreen()).toEqual(ALL)

    setMode('product')
    expect(tilesOnScreen()).toEqual(KEPT)

    setMode('developer')
    expect(tilesOnScreen()).toEqual(ALL)
    expect($routeTiles.get()).toEqual(SAVED)
  })
})
