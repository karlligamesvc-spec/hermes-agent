// What a probe file armed, and every time one of those callbacks ran. It lives
// on a global symbol because the probe file and its environment are loaded by
// different module runners and do not share module instances.

export interface TimerRun {
  name: string
  /** False once the jsdom teardown has deleted `window` from the global. */
  windowPresent: boolean
}

export interface WindowTimersProbe {
  /** Run by the environment once the file is over, while its window is still there. */
  afterFile: (() => void)[]
  armed: string[]
  /** Run by the environment just before the real teardown. */
  atTeardown: (() => void)[]
  runs: TimerRun[]
}

const PROBE = Symbol.for('hermes.desktop.windowTimersProbe')

type ProbeHolder = typeof globalThis & { [PROBE]?: WindowTimersProbe }

export function windowTimersProbe(): WindowTimersProbe {
  const holder = globalThis as ProbeHolder

  return (holder[PROBE] ??= { afterFile: [], armed: [], atTeardown: [], runs: [] })
}

export function existingWindowTimersProbe(): undefined | WindowTimersProbe {
  return (globalThis as ProbeHolder)[PROBE]
}

export function recordTimerRun(name: string) {
  windowTimersProbe().runs.push({ name, windowPresent: typeof window !== 'undefined' })
}
