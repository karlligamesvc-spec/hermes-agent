// Run by vitest.window-timers.config.ts with this package's setup files, in
// ./environment.ts on jsdom. It leaves timers armed through `window` when the
// file ends, the way a page that a test unmounts last, or a late callback, would.
// The environment records which of them ran, with or without `window`, and
// src/test/window-timers.test.ts checks that record.

import { act, useEffect, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, expect, it, vi } from 'vitest'

import { recordTimerRun, windowTimersProbe } from './record'

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const probe = windowTimersProbe()

/** Timers a component arms as it unmounts: a zero-delay DOM read, and an 80 ms
 *  state update like the one behind Desktop's CI failure (hc-1330). */
// eslint-disable-next-line react-refresh/only-export-components -- a probe file that vitest runs, never hot-reloaded
function UnmountTimers() {
  const [, setClosed] = useState(false)

  useEffect(
    () => () => {
      window.setTimeout(() => {
        recordTimerRun('unmount zero-delay')
        document.querySelector('[data-probe]')
      }, 0)
      window.setTimeout(() => {
        recordTimerRun('unmount 80ms state update')
        setClosed(true)
      }, 80)
    },
    []
  )

  return null
}

let root: null | Root = null

// Web test files unmount their page in `afterEach`; this one arms the unmount
// timers there.
afterEach(() => {
  act(() => root?.unmount())
  root = null
})

it('leaves timers armed through window when the file ends', async () => {
  const container = document.createElement('div')

  document.body.append(container)
  root = createRoot(container)
  act(() => root?.render(<UnmountTimers />))

  const poll = () => {
    recordTimerRun('poll loop')
    setTimeout(poll, 5)
  }

  setTimeout(poll, 5)
  window.setInterval(() => recordTimerRun('interval'), 5)
  requestAnimationFrame(() => recordTimerRun('animation frame'))
  probe.armed.push('unmount zero-delay', 'unmount 80ms state update', 'poll loop', 'interval', 'animation frame')

  // The armed timers are live ones: they run while the file is open.
  await vi.waitFor(() =>
    expect(probe.runs.map(run => run.name)).toEqual(expect.arrayContaining(['poll loop', 'interval']))
  )
})

afterAll(() => {
  // The file's own last hook; the setup file's `afterAll` runs after it.
  window.setTimeout(() => recordTimerRun('file afterAll zero-delay'), 0)
  probe.armed.push('file afterAll zero-delay')
})

// Armed once the file is over, with its window still there: it comes due
// before the teardown, and must run.
probe.afterFile.push(() => {
  window.setTimeout(() => {
    recordTimerRun('after the file, before the teardown')
    document.querySelector('[data-probe]')
  }, 1)
  probe.armed.push('after the file, before the teardown')
})

// Armed as the environment starts its teardown: a late timer, as from a promise
// that settles after the file's hooks. These come due after the teardown.
probe.atTeardown.push(() => {
  window.setTimeout(() => {
    recordTimerRun('late timeout')
    document.querySelector('[data-probe]')
  }, 1)
  setImmediate(() => {
    recordTimerRun('late immediate')
    window.dispatchEvent(new Event('late'))
  })
  probe.armed.push('late timeout', 'late immediate')
})
