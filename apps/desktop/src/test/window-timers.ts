// Setup file for the `ui` project, listed before vitest.setup.ts in
// vitest.config.ts so the wrapped timers are in place before Testing Library,
// React and their schedulers load and keep references to them.
//
// Vitest's jsdom environment leaves Node's own setTimeout, setInterval and
// setImmediate on the global object, and in that environment the global object
// IS `window`. A `window.setTimeout(...)` in product code therefore arms a Node
// timer. The environment teardown stops jsdom's own timers (`window.close()`)
// and deletes `window`, `document` and the other DOM globals, but it does not
// know about Node's timers. One that comes due after the teardown runs against
// a global with no `window`, and the run fails on "window is not defined" or
// "document is not defined" although every test passed. Whether that error
// reaches the report depends on the worker process still being connected when
// the timer fires, so it shows up now and then on a loaded CI runner and almost
// never in a local run.
//
// In a browser, a window's timers end with the window. This file does the same
// for each test file: a callback scheduled through these globals belongs to the
// test file that scheduled it, and once that file is over and the teardown has
// removed `window`, a callback that comes due is dropped instead of run. While
// `window` is there, every callback runs as it did before, after the file's
// last hook too, and an error it throws is reported as before.

import { afterAll } from 'vitest'

type Schedule = (handler: unknown, ...rest: unknown[]) => unknown

interface TestFile {
  /** The file's last hook has run; the teardown comes next. */
  ended: boolean
}

interface WindowTimers {
  current: TestFile
}

const WINDOW_TIMERS = Symbol.for('hermes.desktop.windowTimers')

function owned(native: Schedule, timers: WindowTimers): Schedule {
  const schedule: Schedule = (handler, ...rest) => {
    if (typeof handler !== 'function') {
      // Node rejects a non-function handler; let it throw its own error.
      return native(handler, ...rest)
    }

    const file = timers.current

    return native(function (this: unknown, ...args: unknown[]) {
      // The file that scheduled it is over, and its window is gone.
      if (file.ended && typeof window === 'undefined') {
        return
      }

      return handler.apply(this, args)
    }, ...rest)
  }

  // Keep `name`, `length` and Node's `util.promisify` hook.
  Object.defineProperties(schedule, Object.getOwnPropertyDescriptors(native))

  return schedule
}

function installWindowTimers(): WindowTimers {
  const holder = globalThis as typeof globalThis & { [WINDOW_TIMERS]?: WindowTimers }
  const installed = holder[WINDOW_TIMERS]

  if (installed) {
    return installed
  }

  const timers: WindowTimers = { current: { ended: false } }
  const scheduling = globalThis as unknown as Record<'setImmediate' | 'setInterval' | 'setTimeout', Schedule>

  scheduling.setTimeout = owned(scheduling.setTimeout, timers)
  scheduling.setInterval = owned(scheduling.setInterval, timers)
  scheduling.setImmediate = owned(scheduling.setImmediate, timers)
  Object.defineProperty(holder, WINDOW_TIMERS, { value: timers })

  return timers
}

// Setup files run again for every test file, so each file owns its callbacks.
const testFile: TestFile = { ended: false }

installWindowTimers().current = testFile

// A file in the node environment (`// @vitest-environment node`, such as
// src/hover-variant.test.ts) has no window to lose, and its timers keep running
// after it.
if (typeof window !== 'undefined') {
  // Registered by the first setup file, so it runs after the file's other hooks:
  // vitest runs `afterAll` hooks in reverse order of registration, and every
  // `afterEach` (Testing Library's cleanup included) before them.
  afterAll(() => {
    testFile.ended = true
  })
}
