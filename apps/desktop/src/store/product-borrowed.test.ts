import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  $productBorrowed,
  loadProductBorrowed,
  PRODUCT_BORROWED_HINT_KEY,
  productBorrowedSwitchFrom,
  setProductBorrowedForTest
} from './product-borrowed'

/**
 * hc-1349: hard rule 11 — what the product-mode table borrows from upstream v1
 * is wired but off until Kael has tried it. Off unless the platform says a
 * literal `true` or this install says so; the install's word wins either way.
 */

const originalBridge = window.hermesDesktop

function withClientConfig(get: () => Promise<unknown>) {
  Object.defineProperty(window, 'hermesDesktop', { configurable: true, value: { clientConfig: { get } } })
}

afterEach(() => {
  Object.defineProperty(window, 'hermesDesktop', { configurable: true, value: originalBridge })
  setProductBorrowedForTest(false)
  window.localStorage.removeItem(PRODUCT_BORROWED_HINT_KEY)
})

describe('hc-1349 desktop_features.product_policy_borrowed', () => {
  it.each([
    [{ payload: { desktop_features: { product_policy_borrowed: true } } }, true],
    [{ payload: { desktop_features: { product_policy_borrowed: 'true' } } }, false],
    [{ payload: { desktop_features: { single_thread: true } } }, false],
    [{ payload: null }, false],
    [{ installSwitches: { product_policy_borrowed: true }, payload: null }, true],
    [
      {
        installSwitches: { product_policy_borrowed: false },
        payload: { desktop_features: { product_policy_borrowed: true } }
      },
      false
    ],
    [
      { installSwitches: { single_thread: true }, payload: { desktop_features: { product_policy_borrowed: true } } },
      true
    ],
    [null, false]
  ])('%j reads as %j', (state, expected) => {
    expect(productBorrowedSwitchFrom(state as Parameters<typeof productBorrowedSwitchFrom>[0])).toBe(expected)
  })

  it('starts off on a brand-new install, before any config read lands', async () => {
    vi.resetModules()
    window.localStorage.removeItem(PRODUCT_BORROWED_HINT_KEY)
    Object.defineProperty(window, 'hermesDesktop', { configurable: true, value: {} })

    const fresh = await import('./product-borrowed')

    expect(fresh.$productBorrowed.get()).toBe(false)
  })

  it('reads the cached client config once per window and remembers the answer for the next launch', async () => {
    const get = vi.fn(async () => ({
      appliedVersion: 1,
      installSwitches: { product_policy_borrowed: true },
      payload: null,
      version: 1
    }))

    setProductBorrowedForTest(false)
    withClientConfig(get)

    await expect(Promise.all([loadProductBorrowed(), loadProductBorrowed()])).resolves.toEqual([true, true])
    expect(get).toHaveBeenCalledTimes(1)
    expect($productBorrowed.get()).toBe(true)
    expect(window.localStorage.getItem(PRODUCT_BORROWED_HINT_KEY)).toBe('true')
  })

  it('keeps the last known value when the bridge fails', async () => {
    setProductBorrowedForTest(true)
    withClientConfig(async () => {
      throw new Error('ipc down')
    })

    await expect(loadProductBorrowed()).resolves.toBe(true)
  })
})
