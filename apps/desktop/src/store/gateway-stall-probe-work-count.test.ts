import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// hc-1344: Hermes v1.0.0's shared JSON-RPC channel runs a stall probe on every
// gateway client and drops the socket on the first failed probe unless the
// client reports a running turn. A background-profile (pool) socket reports
// its own leased requests plus a running turn from the registry's liveScopes
// hook; without it, a slow tool call on that profile cost the socket.

const constructed: Array<{ workingSessionCount?: () => number }> = []

vi.mock('@/hermes', () => ({
  setApiRequestConnection: vi.fn(),
  HermesGateway: class {
    connectionState = 'closed'
    constructor(options: { workingSessionCount?: () => number } = {}) {
      constructed.push(options)
    }
    connect = async (): Promise<void> => {
      this.connectionState = 'open'
    }
    close = (): void => {
      this.connectionState = 'closed'
    }
    onEvent = vi.fn(() => () => {})
    onState = vi.fn(() => () => {})
    request = vi.fn(async () => {
      const options = constructed.at(-1)

      return options?.workingSessionCount?.()
    })
  }
}))
vi.mock('@/store/session', () => ({ setConnection: vi.fn(), setGatewayState: vi.fn() }))
vi.mock('@/store/notify-baseline', () => ({ markNativeNotifyBaseline: vi.fn() }))

const { closeSecondaryGateways, configureGatewayRegistry, openGatewayForProfile, requestGatewayForProfile, setPrimaryGateway } =
  await import('./gateway')

const localConnection = (profile: string) => ({
  authMode: 'token',
  baseUrl: 'http://127.0.0.1:9',
  mode: 'local',
  profile,
  token: 'fake-test-token',
  wsUrl: `ws://127.0.0.1:9/api/ws?token=fake-test-token&profile=${profile}`
})

let live = new Set<string>()

beforeEach(() => {
  constructed.length = 0
  live = new Set()
  configureGatewayRegistry({ onEvent: vi.fn(), liveScopes: () => live })
  setPrimaryGateway({ connectionState: 'open' } as never, 'default')
  ;(window as unknown as { hermesDesktop: unknown }).hermesDesktop = {
    getConnection: vi.fn(async (profile: string) => localConnection(profile))
  }
})

afterEach(() => {
  closeSecondaryGateways()
  vi.clearAllMocks()
  delete (window as unknown as { hermesDesktop?: unknown }).hermesDesktop
})

describe('a background-profile gateway reports its in-flight work to the stall probe', () => {
  it('counts a running turn on its profile, and nothing for another profile', async () => {
    await openGatewayForProfile('writer')
    const count = constructed.at(-1)?.workingSessionCount

    expect(count).toBeTypeOf('function')
    expect(count!()).toBe(0)

    live = new Set(['editor'])
    expect(count!()).toBe(0)

    live = new Set(['writer'])
    expect(count!()).toBe(1)
  })

  it('counts a request in flight on the socket', async () => {
    // The mocked request answers with the count read while it is in flight.
    await expect(requestGatewayForProfile('writer', 'session.list')).resolves.toBe(1)

    live = new Set(['writer'])
    await expect(requestGatewayForProfile('writer', 'session.list')).resolves.toBe(2)
  })
})
