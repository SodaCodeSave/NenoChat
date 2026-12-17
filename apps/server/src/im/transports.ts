import { randomUUID } from 'node:crypto'
import WebSocket from 'ws'
import type { DB } from '../db'
import { run } from '../db'
import { env } from '../env'
import { decryptSecret } from '../util/crypto'
import { napcatEndpoint, numericId, object, oneBotMessage, oneBotMessageId, openId, parseOneBot } from './protocol'
import { connection, enqueue, type Connection, type ImEvent } from './store'

export type Delivery = { status: 'sent'; id: string }
  | { status: 'failed' | 'unknown' | 'expired' | 'retry'; reason: string }

interface SocketState {
  socket: WebSocket
  secret: string
  endpoint: string
  verified: boolean
  alive: boolean
  nextPing: number
  pending: Map<string, (frame: Record<string, unknown> | null) => void>
}

export class NapCatTransport {
  private readonly sockets = new Map<string, SocketState>()
  private readonly retryAt = new Map<string, number>()

  constructor(private readonly db: DB) {}

  private status(row: Connection, status: string) {
    return run(this.db, 'UPDATE im_connections SET status = ? WHERE id = ? AND enabled AND secret_enc = ? AND endpoint = ?',
      [status, row.id, row.secret_enc, row.endpoint]).catch(() => undefined)
  }

  refresh(rows: Connection[], gateRevision: number) {
    for (const [id, state] of this.sockets) {
      const row = rows.find((item) => item.id === id)
      if (!row || state.secret !== row.secret_enc || state.endpoint !== row.endpoint) {
        this.sockets.delete(id)
        state.socket.terminate()
      } else if (state.verified && Date.now() >= state.nextPing) {
        if (!state.alive) {
          state.socket.terminate()
        } else {
          state.alive = false
          state.nextPing = Date.now() + 15_000
          state.socket.ping()
        }
      }
    }
    for (const row of rows) {
      if (this.sockets.has(row.id) || Date.now() < (this.retryAt.get(row.id) ?? 0)) continue
      this.retryAt.set(row.id, Date.now() + 2000)
      this.connect(row, gateRevision)
    }
  }

  close() {
    for (const state of this.sockets.values()) state.socket.terminate()
    this.sockets.clear()
    this.retryAt.clear()
  }

  private connect(row: Connection, gateRevision: number) {
    const url = napcatEndpoint(row.endpoint ?? '', env.IM_NAPCAT_ENDPOINTS)
    if (!url) {
      void this.status(row, 'endpoint_blocked')
      return
    }
    let token: string
    try {
      token = decryptSecret(row.secret_enc)
    } catch {
      void this.status(row, 'credential_error')
      return
    }
    const socket = new WebSocket(url, {
      headers: { Authorization: 'Bearer ' + token },
      followRedirects: false,
      handshakeTimeout: 5000,
      maxPayload: 128 * 1024,
      perMessageDeflate: false,
    })
    const state: SocketState = { socket, secret: row.secret_enc, endpoint: url, verified: false, alive: true,
      nextPing: Date.now() + 15_000, pending: new Map() }
    this.sockets.set(row.id, state)
    let lastStatus = 'disconnected'
    let intake = Promise.resolve()
    let queuedFrames = 0
    socket.on('error', () => { /* close sets a status without logging upstream data */ })
    socket.on('pong', () => { state.alive = true })
    socket.on('unexpected-response', (_request, response) => {
      lastStatus = response.statusCode === 401 || response.statusCode === 403 ? 'credential_error' : 'disconnected'
      response.destroy()
      socket.terminate()
    })
    socket.on('close', () => {
      for (const complete of state.pending.values()) complete(null)
      if (this.sockets.get(row.id) === state) {
        this.sockets.delete(row.id)
        void this.status(row, lastStatus)
      }
    })
    socket.on('message', (raw, binary) => {
      if (binary) return
      let frame: Record<string, unknown>
      try {
        frame = parseOneBot(raw.toString())
      } catch {
        return
      }
      if (typeof frame.echo === 'string') {
        state.pending.get(frame.echo)?.(frame)
        return
      }
      const event = oneBotMessage(frame, row.bot_id)
      if (!event || !state.verified || queuedFrames >= 100) return
      queuedFrames++
      intake = intake.then(async () => {
        if (this.sockets.get(row.id) !== state) return
        const current = await connection(this.db, row.id)
        if (current?.enabled && current.secret_enc === row.secret_enc && current.endpoint === url) {
          await enqueue(this.db, current, event, gateRevision)
        }
      }).catch(() => this.status(row, 'ingress_error')).then(() => { queuedFrames-- })
    })
    socket.once('open', () => {
      void this.request(state, 'get_login_info', '{}', 5000).then((response) => {
        if (response?.status === 'ok' && object(response.data).user_id === row.bot_id) {
          state.verified = true
          void this.status(row, 'connected')
        } else {
          lastStatus = 'identity_error'
          socket.terminate()
        }
      })
    })
  }

  private request(state: SocketState, action: string, params: string, timeout: number) {
    const echo = randomUUID()
    return new Promise<Record<string, unknown> | null>((resolve) => {
      const finish = (frame: Record<string, unknown> | null) => {
        clearTimeout(timer)
        state.pending.delete(echo)
        resolve(frame)
      }
      const timer = setTimeout(() => finish(null), timeout)
      state.pending.set(echo, finish)
      try {
        state.socket.send(`{"action":"${action}","params":${params},"echo":"${echo}"}`,
          (error) => { if (error) finish(null) })
      } catch {
        finish(null)
      }
    })
  }

  async send(row: Connection, event: ImEvent): Promise<Delivery> {
    const state = this.sockets.get(row.id)
    if (!state?.verified || state.secret !== row.secret_enc || state.endpoint !== row.endpoint || state.socket.readyState !== WebSocket.OPEN) {
      return { status: 'retry', reason: 'napcat_disconnected' }
    }
    if (!numericId(event.target_id)) return { status: 'failed', reason: 'invalid_target' }
    if (Date.now() >= event.expires_at) return { status: 'expired', reason: 'reply_window_expired' }
    const group = event.kind === 'group'
    const segments = JSON.stringify([{ type: 'text', data: { text: event.reply } }])
    // The ID lexeme is validated digits. OneBot receives a JSON integer with every digit intact.
    const response = await this.request(state, group ? 'send_group_msg' : 'send_private_msg',
      `{"${group ? 'group_id' : 'user_id'}":${event.target_id},"message":${segments}}`, 7500)
    if (!response) return { status: 'unknown', reason: 'napcat_result_unknown' }
    const id = object(response.data).message_id
    if (response.status === 'ok' && oneBotMessageId(id)) return { status: 'sent', id }
    if (response.status === 'failed') return { status: 'failed', reason: 'napcat_rejected' }
    return { status: 'unknown', reason: 'napcat_result_unknown' }
  }
}

interface QqToken { encryptedSecret: string; token: string; expiresAt: number }

export class QqTransport {
  private readonly tokens = new Map<string, QqToken>()
  private readonly rateUntil = new Map<string, number>()
  constructor(private readonly fetchHttp: typeof fetch) {}

  forgetToken(id: string) {
    this.tokens.delete(id)
  }

  async discoverGateway(row: Connection, signal: AbortSignal) {
    const token = await this.token(row, signal)
    if (!token) return { status: Date.now() < (this.rateUntil.get(row.id) ?? 0) ? 'rate_limited' : 'credential_error' } as const
    const response = await this.fetchHttp('https://api.bot.qq.com/gateway', {
      redirect: 'error', headers: { authorization: 'QQBot ' + token },
      signal: AbortSignal.any([signal, AbortSignal.timeout(7500)]),
    })
    if (response.status === 401 || response.status === 403) {
      this.forgetToken(row.id)
      return { status: 'credential_error' } as const
    }
    if (response.status === 429) return { status: 'rate_limited' } as const
    if (!response.ok) return { status: 'disconnected' } as const
    return { status: 'ok', token, url: object(await response.json()).url } as const
  }

  private async token(row: Connection, signal: AbortSignal): Promise<string | null> {
    const cached = this.tokens.get(row.id)
    if (cached?.encryptedSecret === row.secret_enc && cached.expiresAt > Date.now() + 60_000) return cached.token
    const res = await this.fetchHttp('https://api.bot.qq.com/app/getAppAccessToken', {
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ appId: row.bot_id, clientSecret: decryptSecret(row.secret_enc) }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(7500)]),
    })
    if (res.status === 429) {
      this.backoff(row.id, res)
      return null
    }
    if (!res.ok) return null
    const data = object(await res.json())
    const token = data.access_token
    const seconds = Number(data.expires_in)
    if (typeof token !== 'string' || !/^[!-~]{1,4096}$/.test(token) || !Number.isFinite(seconds) || seconds <= 0) return null
    this.tokens.set(row.id, { encryptedSecret: row.secret_enc, token, expiresAt: Date.now() + seconds * 1000 })
    return token
  }

  private backoff(id: string, response: Response) {
    const raw = response.headers.get('retry-after')
    const delay = raw && /^\d+$/.test(raw) ? Number(raw) * 1000 : raw ? Date.parse(raw) - Date.now() : NaN
    this.rateUntil.set(id, Date.now() + (Number.isFinite(delay) ? Math.max(1000, delay) : 60_000))
  }

  async send(row: Connection, event: ImEvent, authorize: () => Promise<boolean>, signal: AbortSignal): Promise<Delivery> {
    if (Date.now() < (this.rateUntil.get(row.id) ?? 0)) return { status: 'retry', reason: 'qq_rate_limited' }
    if (!openId(event.target_id)) return { status: 'failed', reason: 'invalid_target' }
    let token: string | null
    try {
      token = await this.token(row, signal)
    } catch {
      return { status: 'failed', reason: signal.aborted ? 'settings_changed' : 'qq_token_unavailable' }
    }
    if (!token) return { status: 'failed', reason: Date.now() < (this.rateUntil.get(row.id) ?? 0) ? 'qq_rate_limited' : 'qq_token_unavailable' }
    if (!(await authorize()) || signal.aborted) return { status: 'failed', reason: 'settings_changed' }
    if (Date.now() >= event.expires_at) return { status: 'expired', reason: 'reply_window_expired' }
    const base = 'https://api.bot.qq.com'
    const path = event.kind === 'group' ? 'groups' : 'users'
    this.rateUntil.set(row.id, Date.now() + 500)
    try {
      const response = await this.fetchHttp(`${base}/v2/${path}/${event.target_id}/messages`, {
        method: 'POST',
        redirect: 'error',
        headers: { authorization: 'QQBot ' + token, 'content-type': 'application/json' },
        body: JSON.stringify({ msg_type: 0, content: event.reply, msg_id: event.external_id, msg_seq: 1 }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      })
      if (response.status >= 500) return { status: 'unknown', reason: 'qq_result_unknown' }
      if (response.status === 401) this.tokens.delete(row.id)
      if (response.status === 429) {
        this.backoff(row.id, response)
        return { status: 'failed', reason: 'qq_rate_limited' }
      }
      const data = object(await response.json().catch(() => null))
      if (Number(data.code) === 22009) {
        this.backoff(row.id, response)
        return { status: 'failed', reason: 'qq_rate_limited' }
      }
      if (!response.ok) return { status: 'failed', reason: 'qq_rejected' }
      if (typeof data.id === 'string' && data.id.length > 0 && data.id.length <= 256 && !/\p{Cc}/u.test(data.id)) {
        return { status: 'sent', id: data.id }
      }
      return { status: 'unknown', reason: 'qq_result_unknown' }
    } catch {
      return { status: 'unknown', reason: 'qq_result_unknown' }
    }
  }
}
