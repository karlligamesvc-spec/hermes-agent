// The environment of the probe run (vitest.window-timers.config.ts): vitest's
// own jsdom environment (node when WINDOW_TIMERS_PROBE_BASE=node), plus a moment
// before its teardown and a wait after it.
//
// Before the teardown, the file is over but its window is still there, as it
// is while vitest finishes a file. A timer that comes due after the jsdom
// teardown breaks a run only when the worker process is still connected at that
// moment: now and then on a loaded CI runner, almost never in a local run. Here
// the worker always stays a while after the real teardown, so such a timer runs
// every time. Then the probe's record goes to the file named by
// WINDOW_TIMERS_PROBE_REPORT, which src/test/window-timers.test.ts reads once
// this vitest process has exited.

import { writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'

import type { Environment } from 'vitest/runtime'
import { builtinEnvironments } from 'vitest/runtime'

import { existingWindowTimersProbe } from './record'

const base = process.env.WINDOW_TIMERS_PROBE_BASE === 'node' ? builtinEnvironments.node : builtinEnvironments.jsdom

/** The file is over, and its window is still there. */
const BEFORE_TEARDOWN_MS = 20

/** Longer than the probe's 80 ms timer, so it comes due inside the wait. */
const AFTER_TEARDOWN_MS = 200

export default {
  name: `${base.name}-window-timers-probe`,
  async setup(global, options) {
    const environment = await base.setup(global, options)

    return {
      async teardown(global) {
        const probe = existingWindowTimersProbe()

        if (probe) {
          for (const arm of probe.afterFile) {
            arm()
          }

          await sleep(BEFORE_TEARDOWN_MS)

          for (const arm of probe.atTeardown) {
            arm()
          }
        }

        await environment.teardown(global)

        const reportPath = process.env.WINDOW_TIMERS_PROBE_REPORT

        if (!probe || !reportPath) {
          return
        }

        await sleep(AFTER_TEARDOWN_MS)
        writeFileSync(reportPath, JSON.stringify({ armed: probe.armed, runs: probe.runs }))
      }
    }
  },
  viteEnvironment: base.viteEnvironment
} satisfies Environment
