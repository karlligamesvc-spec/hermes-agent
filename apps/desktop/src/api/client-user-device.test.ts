// ApexNodes hc-1344: APEX Desktop declares no device of the user's.
//
// Hermes v1.0.0 (#165743) lets an agent on a backend on another machine run tools on the user's own
// computer (`device="user"`) once the Desktop declares that computer in `client.capabilities
// {device}`. Upstream's Desktop offers one from its own `HermesGateway.userDevice()`. Ours does not:
// the engine then gives no tool a `device` parameter and adds no "User's computer" prompt block, so
// the feature is off. These tests pin that on the gateway class the renderer uses, against a backend
// that would take a declaration (`device_bridge: true`), so a merge that brings upstream's override
// along turns them red.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { HermesGateway } from './client'

class FakeWebSocket extends EventTarget {
  static OPEN = 1
  static instances: FakeWebSocket[] = []

  readyState = 0
  sent: string[] = []

  constructor(readonly url: string) {
    super()
    FakeWebSocket.instances.push(this)
  }

  send(data: string): void {
    this.sent.push(data)
  }

  close(): void {
    this.readyState = 3
    this.dispatchEvent(new CloseEvent('close'))
  }

  open(): void {
    this.readyState = 1
    this.dispatchEvent(new Event('open'))
  }

  serverFrame(obj: unknown): void {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(obj) }))
  }

  requests(): Array<{ id: string; method: string; params: Record<string, unknown> }> {
    return this.sent.map(line => JSON.parse(line))
  }
}

const ready = { jsonrpc: '2.0', method: 'event', params: { payload: { heartbeat: false }, type: 'gateway.ready' } }

const DEVICE = {
  arch: 'arm64',
  cwd: '/Users/me',
  device_id: 'dev-1',
  home: '/Users/me',
  hostname: 'mac',
  mode: 'ask',
  os: 'darwin',
  os_version: '27.0',
  shell: '/bin/zsh',
  shell_available: true,
  temp_dir: '/tmp',
  username: 'me'
}

/** Landing check: the same class with upstream's kind of override does declare through this harness. */
class DeclaringGateway extends HermesGateway {
  protected override userDevice() {
    return DEVICE as never
  }
}

const settle = async () => {
  for (let i = 0; i < 5; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0))
  }
}

async function connectToADeviceBridge(gateway: HermesGateway) {
  const dial = gateway.connect('ws://127.0.0.1:1/api/ws')
  const socket = FakeWebSocket.instances.at(-1)!

  socket.open()
  await dial
  socket.serverFrame(ready)

  const probe = socket.requests().find(r => r.method === 'client.capabilities' && r.params.server_requests)!

  socket.serverFrame({ id: probe.id, jsonrpc: '2.0', result: { device_bridge: true, server_requests: [] } })
  await gateway.waitForCapabilities()
  gateway.redeclareDevice()
  await settle()

  return socket
}

const declarations = (socket: FakeWebSocket) =>
  socket.requests().filter(r => r.method === 'client.capabilities' && 'device' in r.params)

describe("APEX Desktop declares no device of the user's (hc-1344)", () => {
  beforeEach(() => {
    FakeWebSocket.instances = []
    vi.stubGlobal('WebSocket', FakeWebSocket)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('sends no client.capabilities {device} even to a backend that would take one', async () => {
    const gateway = new HermesGateway()
    const socket = await connectToADeviceBridge(gateway)

    expect(socket.requests().some(r => r.method === 'client.capabilities')).toBe(true)
    expect(declarations(socket)).toEqual([])
    gateway.close()
  })

  it('this harness sees a declaration when the gateway offers one', async () => {
    const gateway = new DeclaringGateway()
    const socket = await connectToADeviceBridge(gateway)

    expect(declarations(socket).map(r => r.params.device)).toEqual([DEVICE])
    gateway.close()
  })
})
