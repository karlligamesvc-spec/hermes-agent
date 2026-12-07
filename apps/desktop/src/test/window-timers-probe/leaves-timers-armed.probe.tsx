// Run by the `ui-window-timers` project (vitest.config.ts) with the `ui`
// project's setup files, in ./environment.ts on jsdom. It leaves timers armed
// through `window` when the file ends, the way the CI failures did. The
// environment records which of them ran, with or without `window`, and
// src/test/window-timers.test.ts checks that record.

import { render } from '@testing-library/react'
import { useEffect, useState } from 'react'
import { afterAll, expect, it, vi } from 'vitest'

import { recordTimerRun, windowTimersProbe } from './record'

const probe = windowTimersProbe()

/** The unmount timers behind the CI failures: OverlayView's and the composer
 *  bus's zero-delay `window.setTimeout`, and the composer's
 *  `window.setTimeout(closeTrigger, 80)`, which sets state. */
function UnmountTimers() {
  const [, setClosed] = useState(false)

  useEffect(
    () => () => {
      window.setTimeout(() => {
        recordTimerRun('unmount zero-delay')
        document.querySelector('[data-overlay-surface]')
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

it('leaves timers armed through window when the file ends', async () => {
  // Testing Library's cleanup unmounts it after this test.
  render(<UnmountTimers />)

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
    document.querySelector('[data-overlay-surface]')
  }, 1)
  probe.armed.push('after the file, before the teardown')
})

// Armed as the environment starts its teardown: a late timer, as from a promise
// that settles after the file's hooks. These come due after the teardown.
probe.atTeardown.push(() => {
  window.setTimeout(() => {
    recordTimerRun('late timeout')
    document.querySelector('[data-overlay-surface]')
  }, 1)
  setImmediate(() => {
    recordTimerRun('late immediate')
    window.dispatchEvent(new Event('late'))
  })
  probe.armed.push('late timeout', 'late immediate')
})
