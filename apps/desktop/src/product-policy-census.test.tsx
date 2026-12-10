import type { ReadableAtom } from 'nanostores'
import { afterAll, describe, expect, it, vi } from 'vitest'

import { type CensusInputs, productModeCensus, setCensusMode } from '@/__identity__/product-policy/census'
import * as paneTree from '@/components/pane-shell/tree/store'
import * as layout from '@/store/layout'
import * as modelChoice from '@/store/model-choice'

/**
 * hc-1349: what single-thread product mode shows was decided by four modules,
 * each with its own lists. census.json records their every decision on fork
 * main before the policy table took them over; the table must reproduce it
 * with nothing revealed and its borrowed defaults off.
 */

// The fold's layout inputs as plain atoms, so every combination is reachable.
vi.mock('@/components/pane-shell/tree/store', async importActual => {
  const actual = await importActual<{ $paneVisible: (id: string) => ReadableAtom<boolean> }>()
  const { atom } = await import('nanostores')
  const shown: Record<string, ReadableAtom<boolean>> = { logs: atom(false), terminal: atom(false) }

  return { ...actual, $paneVisible: (id: string) => shown[id] ?? actual.$paneVisible(id), censusPaneShown: shown }
})

vi.mock('@/store/layout', async importActual => {
  const { atom } = await import('nanostores')

  return {
    ...(await importActual<Record<string, unknown>>()),
    $fileBrowserOpen: atom(false),
    $panesFlipped: atom(false)
  }
})

vi.mock('@/store/model-choice', async importActual => {
  const { atom } = await import('nanostores')

  return { ...(await importActual<Record<string, unknown>>()), $modelChoiceHidden: atom(true) }
})

type Writable = CensusInputs['logsShown']

const shown = (paneTree as unknown as { censusPaneShown: Record<'logs' | 'terminal', Writable> }).censusPaneShown

const inputs: CensusInputs = {
  fileBrowserOpen: layout.$fileBrowserOpen as unknown as Writable,
  logsShown: shown.logs,
  modelChoiceHidden: modelChoice.$modelChoiceHidden as unknown as Writable,
  panesFlipped: layout.$panesFlipped as unknown as Writable,
  terminalShown: shown.terminal
}

afterAll(() => setCensusMode('switch-off'))

describe('hc-1349 product-mode census', () => {
  it('decides what fork main decided, in every mode and for every input', async () => {
    await expect(`${JSON.stringify(productModeCensus(inputs), null, 2)}\n`).toMatchFileSnapshot(
      './__identity__/product-policy/census.json'
    )
  })
})
