// Run by the `ui-window-timers` project with the `ui` project's setup files, in
// ./environment.ts on node (WINDOW_TIMERS_PROBE_BASE=node): a file without a
// window, like src/hover-variant.test.ts in the `ui` project. It has no window
// to lose, so the setup files must leave its timers running after it.

import { expect, it } from 'vitest'

import { recordTimerRun, windowTimersProbe } from './record'

const probe = windowTimersProbe()

it('runs on the environment the probe asked for', () => {
  expect(typeof window).toBe(process.env.WINDOW_TIMERS_PROBE_BASE === 'node' ? 'undefined' : 'object')
})

// Armed as the environment starts its teardown, so it comes due after the file.
probe.atTeardown.push(() => {
  setTimeout(() => recordTimerRun('node file late timeout'), 1)
  probe.armed.push('node file late timeout')
})
