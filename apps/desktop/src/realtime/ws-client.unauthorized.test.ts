import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WsAuthOutcome } from '@/realtime/ws-client'

/** 最小 WebSocket 替身：只实现 WsClient 用到的成员，手动驱动 open/close */
class FakeSocket {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSING = 2
  static readonly CLOSED = 3
  static instances: FakeSocket[] = []

  readonly sent: string[] = []
  readyState = FakeSocket.CONNECTING
  onopen: (() => void) | null = null
  onmessage: ((raw: { data: string }) => void) | null = null
  onclose: ((event: { code: number }) => void) | null = null
  onerror: (() => void) | null = null

  constructor(readonly url: string) {
    FakeSocket.instances.push(this)
  }

  send(data: string): void {
    this.sent.push(data)
  }

  close(): void {
    this.readyState = FakeSocket.CLOSED
  }

  open(): void {
    this.readyState = FakeSocket.OPEN
    this.onopen?.()
  }

  receive(payload: unknown): void {
    this.onmessage?.({ data: JSON.stringify(payload) })
  }

  drop(code = 1006): void {
    this.readyState = FakeSocket.CLOSED
    this.onclose?.({ code })
  }
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

const { wsClient } = await import('@/realtime/ws-client')

interface Harness {
  fatal: string[]
  statuses: string[]
  tokens: string[]
  tokenCalls: () => number
}

/** 每次握手取下一个 token，模拟「第一次用旧 token、刷新后用新 token」 */
function configure(verdict: WsAuthOutcome, tokens: string[] = ['access-1', 'access-2']): Harness {
  const harness: Harness = { fatal: [], statuses: [], tokens, tokenCalls: () => tokenIndex }
  let tokenIndex = 0
  wsClient.configure({
    url: 'ws://test/ws',
    deviceId: 'dev-1',
    getToken: async () => tokens[Math.min(tokenIndex++, tokens.length - 1)] ?? null,
    getCursor: async () => 0,
    onStatus: (status) => harness.statuses.push(status),
    onUnauthorized: async () => verdict,
    onFatal: (reason) => harness.fatal.push(reason),
  })
  return harness
}

beforeEach(() => {
  FakeSocket.instances = []
  vi.stubGlobal('WebSocket', FakeSocket)
})

afterEach(() => {
  // 关掉心跳与退避定时器，避免用例之间互相污染
  wsClient.close()
  vi.unstubAllGlobals()
})

/**
 * 回归：退到后台超过 access token 寿命后重连，服务端以 4401 拒绝握手。
 * 旧实现直接清会话把人踢去登录页，现在必须先刷新再重连。
 */
describe('WS 凭证被拒后的恢复', () => {
  it('4401 时刷新凭证并立即用新 token 重连，不判登录失效', async () => {
    const harness = configure('ok')
    await wsClient.connect()

    const first = FakeSocket.instances[0]!
    first.open()
    expect(JSON.parse(first.sent[0]!)).toMatchObject({
      e: 'auth',
      d: { token: 'access-1' },
    })

    first.drop(4401)
    await flush()
    await flush()

    expect(harness.fatal).toHaveLength(0)
    expect(FakeSocket.instances).toHaveLength(2)

    const second = FakeSocket.instances[1]!
    second.open()
    expect(JSON.parse(second.sent[0]!)).toMatchObject({
      e: 'auth',
      d: { token: 'access-2' },
    })
  })

  it('auth.err 事件同样先刷新再重连', async () => {
    const harness = configure('ok')
    await wsClient.connect()

    const first = FakeSocket.instances[0]!
    first.open()
    first.receive({ t: 'evt', e: 'auth.err', d: 'unauthorized' })
    await flush()
    await flush()

    expect(harness.fatal).toHaveLength(0)
    expect(FakeSocket.instances).toHaveLength(2)
  })

  it('网络故障时保持离线态按退避重连，不清会话', async () => {
    const harness = configure('retry')
    await wsClient.connect()

    const first = FakeSocket.instances[0]!
    first.open()
    first.drop(4401)
    await flush()
    await flush()

    expect(harness.fatal).toHaveLength(0)
    expect(wsClient.getStatus()).toBe('offline')
    // 只有第一条连接，重连要等退避定时器
    expect(FakeSocket.instances).toHaveLength(1)
  })

  it('拿不到 token 且网络不通时不再直接判定登录失效', async () => {
    const harness = configure('retry', [])
    await wsClient.connect()
    await flush()

    expect(harness.fatal).toHaveLength(0)
    expect(FakeSocket.instances).toHaveLength(0)
    expect(wsClient.getStatus()).toBe('offline')
  })

  it('凭证确实失效才交给上层回登录页', async () => {
    const harness = configure('auth')
    await wsClient.connect()

    const first = FakeSocket.instances[0]!
    first.open()
    first.drop(4401)
    await flush()
    await flush()

    expect(harness.fatal).toEqual(['登录状态已失效'])
    expect(FakeSocket.instances).toHaveLength(1)
  })
})
