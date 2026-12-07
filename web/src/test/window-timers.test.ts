// ApexNodes hc-1336: guards src/test/window-timers.ts, the setup file that drops
// a timer callback once its test file has ended and the jsdom teardown has
// removed `window`.
//
// The failure it prevents needs the jsdom teardown, which runs after a file's
// tests and hooks, so no test inside a file can see it. A teardown error is not
// reported either once the run has ended, which is when vitest stops the last
// workers. So this test runs vitest.window-timers.config.ts in a separate vitest
// process: a probe file with this package's setup files, in vitest's environment
// plus a moment before and a wait after the real teardown
// (window-timers-probe/environment.ts). The environment writes down which probe
// callbacks ran, with or without `window`, and this test reads that report after
// the process has exited.

import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { beforeAll, describe, expect, it } from 'vitest'

import type { TimerRun } from './window-timers-probe/record'

const WEB_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const VITEST_CLI = join(dirname(createRequire(import.meta.url).resolve('vitest/package.json')), 'vitest.mjs')

/** Everything leaves-timers-armed.probe.tsx arms, in the order it arms them. */
const ARMED = [
  'unmount zero-delay',
  'unmount 80ms state update',
  'poll loop',
  'interval',
  'animation frame',
  'file afterAll zero-delay',
  'after the file, before the teardown',
  'late timeout',
  'late immediate'
]

type Base = 'jsdom' | 'node'

interface ProbeReport {
  armed: string[]
  runs: TimerRun[]
}

interface ProbeRun {
  code: null | number
  output: string
  report: ProbeReport
}

function runProbe(base: Base, file: string, reportPath: string): Promise<{ code: null | number; output: string }> {
  // The outer run's worker variables must not leak into the nested run.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('VITEST')))

  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [VITEST_CLI, 'run', '--config', 'vitest.window-timers.config.ts', file], {
      cwd: WEB_ROOT,
      env: { ...env, WINDOW_TIMERS_PROBE_BASE: base, WINDOW_TIMERS_PROBE_REPORT: reportPath },
      stdio: ['ignore', 'pipe', 'pipe']
    })

    let output = ''

    child.stdout.on('data', chunk => (output += chunk))
    child.stderr.on('data', chunk => (output += chunk))
    child.on('error', reject)
    child.on('close', code => resolve({ code, output }))
  })
}

async function probeRun(base: Base, file: string): Promise<ProbeRun> {
  const dir = mkdtempSync(join(tmpdir(), 'web-window-timers-probe-'))
  const reportPath = join(dir, 'report.json')

  try {
    const { code, output } = await runProbe(base, file, reportPath)

    // No report when the probe run failed before its teardown; the exit code
    // and output say why.
    const report = existsSync(reportPath)
      ? (JSON.parse(readFileSync(reportPath, 'utf8')) as ProbeReport)
      : { armed: [], runs: [] }

    return { code, output, report }
  } finally {
    rmSync(dir, { force: true, recursive: true })
  }
}

function names(runs: TimerRun[]): string[] {
  return [...new Set(runs.map(run => run.name))].sort()
}

describe('window timers after the jsdom teardown', () => {
  let probe: ProbeRun

  beforeAll(async () => {
    probe = await probeRun('jsdom', 'leaves-timers-armed')
  }, 120_000)

  it('arms every probe timer through window', () => {
    expect(probe.code, probe.output).toBe(0)
    expect(probe.report.armed).toEqual(ARMED)
  })

  it('runs none of them after the teardown has removed window', () => {
    expect(names(probe.report.runs.filter(run => !run.windowPresent))).toEqual([])
  })

  it('still runs those that come due while window is there, after the file too', () => {
    expect(names(probe.report.runs.filter(run => run.windowPresent))).toEqual(
      expect.arrayContaining(['after the file, before the teardown', 'file afterAll zero-delay', 'unmount zero-delay'])
    )
  })
})

describe('timers of a file in the node environment', () => {
  let probe: ProbeRun

  beforeAll(async () => {
    probe = await probeRun('node', 'no-window')
  }, 120_000)

  it('keeps running them after the file, which has no window to lose', () => {
    expect(probe.code, probe.output).toBe(0)
    expect(probe.report.armed).toEqual(['node file late timeout'])
    expect(names(probe.report.runs)).toEqual(['node file late timeout'])
  })
})
