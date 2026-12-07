import type { TestProjectConfiguration, TestProjectInlineConfiguration } from 'vitest/config'
import { defineConfig } from 'vitest/config'

const reactUi: TestProjectInlineConfiguration = {
  extends: './vite.config.ts',
  test: {
    name: 'ui',
    environment: 'jsdom',
    // window-timers.ts comes first: it wraps the window timer functions before
    // vitest.setup.ts loads Testing Library and React, which keep references
    // to them. It drops a timer callback that comes due after its test file
    // has ended and jsdom's teardown has removed `window`; that teardown
    // cannot stop Node's timers.
    setupFiles: ['./src/test/window-timers.ts', './vitest.setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    globals: true,
    // The first test in each file pays jsdom env init + full module transform,
    // which can exceed vitest's 5000ms default under CI/load. 15s gives the
    // cold start headroom without masking genuinely hung tests.
    testTimeout: 15_000
  }
}

// The ui setup, run on probe files that leave timers armed when they end, in
// jsdom (or node) plus a moment before and a wait after the real teardown. It
// reports which of those timers ran, with or without `window`.
// src/test/window-timers.test.ts runs this project in a separate vitest
// process and checks that report.
const windowTimersProbe: TestProjectInlineConfiguration = {
  extends: './vite.config.ts',
  test: {
    ...reactUi.test,
    name: 'ui-window-timers',
    environment: './src/test/window-timers-probe/environment.ts',
    include: ['src/test/window-timers-probe/*.probe.{ts,tsx}']
  }
}

const electronNative: TestProjectConfiguration = {
  test: {
    name: 'electron',
    environment: 'node',
    // `e2e/**/*.unit.test.ts` is the e2e HELPERS, not the specs: plain node
    // modules that should be provable without booting Electron. Playwright
    // ignores the same pattern so they run in exactly one runner.
    include: ['electron/**/*.test.ts', 'scripts/**.test.{ts,mjs}', 'e2e/**/*.unit.test.ts'],
    // These use node:test and have dedicated npm scripts, not Vitest suites.
    exclude: ['scripts/run-short-session-hang-repro.test.mjs', 'scripts/tasks-scroll.test.mjs']
  }
}

export default defineConfig({
  test: {
    projects: [reactUi, windowTimersProbe, electronNative]
  }
})
