import WebSocket from 'ws'
import { one, run, type DB } from '../db'
import { object, qqMessage } from './protocol'
import { enqueue, type Connection } from './store'
import type { QqTransport } from './transports'

// Tencent QQ Bot Node SDK defines GROUP_AND_C2C as bit 25.
const GROUP_AND_C2C = 1 << 25
const BACKOFF = [1000, 2000, 5000, 10_000, 30_000, 60_000] as const
const GATEWAY_HOSTS = new Set(['api.sgroup.qq.com', 'sandbox.api.sgroup.qq.com', 'api.bot.qq.com'])
const MAX_PENDING = 64

export type QqSocketFactory = (url: string) => WebSocket

export function qqGatewayUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 1024) return null
  try {
    const url = new URL(value)
    if (url.protocol === 'wss:' && GATEWAY_HOSTS.has(url.hostname) && !url.port && !url.username && !url.password
        && !url.hash && /^\/websocket\/?$/.test(url.pathname)) return url.href
  } catch {
    // Discovery data is untrusted even when received from Tencent.
  }
  return null
}

const openSocket: QqSocketFactory = (url) => new WebSocket(url, {
  followRedirects: false, handshakeTimeout: 10_000, maxPayload: 128 * 1024, perMessageDeflate: false,
})

interface Checkpoint {
  session_id: string
  last_seq: number
}

export class QqGatewayTransport {
  private readonly connections = new Map<string, GatewaySession>()

  constructor(private readonly db: DB, private readonly transport: QqTransport, private readonly connect = openSocket) {}

  refresh(rows: Connection[], gateRevision: number) {
    const byId = new Map(rows.map((row) => [row.id, row]))
    for (const [id, session] of this.connections) {
      if (session.revision !== byId.get(id)?.revision) {
        session.stop()
        this.connections.delete(id)
      }
    }
    for (const row of rows) {
      if (this.connections.has(row.id)) continue
      const session = new GatewaySession(this.db, this.transport, this.connect, row, gateRevision)
      this.connections.set(row.id, session)
      session.start()
    }
  }

  close() {
    for (const session of this.connections.values()) session.stop()
    this.connections.clear()
  }
}

class GatewaySession {
  private readonly lifetime = new AbortController()
  private socket: WebSocket | undefined
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  private retryCount = 0
  private checkpoint: Checkpoint | undefined

  constructor(
    private readonly db: DB, private readonly transport: QqTransport, private readonly connect: QqSocketFactory,
    private readonly row: Connection, private readonly gateRevision: number,
  ) {}

  get revision() { return this.row.revision }

  start() {
    void this.initialize().catch(() => this.reconnect('disconnected'))
  }

  stop() {
    this.lifetime.abort()
    clearTimeout(this.retryTimer)
    this.socket?.terminate()
  }

  private async initialize() {
    this.checkpoint = await one<Checkpoint>(this.db, `SELECT session_id, last_seq FROM im_qq_gateway_sessions
      WHERE connection_id = ? AND gate_revision = ? AND connection_revision = ?`, [this.row.id, this.gateRevision, this.revision])
    await this.status('waiting')
    await this.dial()
  }

  private async status(status: string) {
    await run(this.db, `UPDATE im_connections SET status = ? WHERE id = ? AND revision = ? AND enabled
      AND qq_mode = 'websocket'`, [status, this.row.id, this.revision]).catch(() => undefined)
  }

  private reconnect(status: string, minimumDelay = 0) {
    if (this.lifetime.signal.aborted) return
    void this.status(status)
    const base = BACKOFF[Math.min(this.retryCount++, BACKOFF.length - 1)]!
    this.retryTimer = setTimeout(() => {
      void this.dial().catch(() => this.reconnect('disconnected'))
    }, Math.max(minimumDelay, Math.round(base * (1 + Math.random() * 0.25))))
    this.retryTimer.unref()
  }

  private async dial() {
    if (this.lifetime.signal.aborted) return
    const discovery = await this.transport.discoverGateway(this.row, this.lifetime.signal)
    if (this.lifetime.signal.aborted) return
    if (discovery.status !== 'ok') {
      return this.reconnect(discovery.status === 'rate_limited' ? 'qq_gateway_rate_limited' : discovery.status,
        discovery.status === 'rate_limited' ? 60_000 : 0)
    }
    const url = qqGatewayUrl(discovery.url)
    if (!url) return this.reconnect('qq_gateway_blocked', 60_000)
    this.listen(this.connect(url), discovery.token)
  }

  private listen(socket: WebSocket, token: string) {
    this.socket = socket
    const live = () => this.socket === socket && !this.lifetime.signal.aborted
    let hello = false
    let accepting = false
    let awaitingAck = false
    let resetSession = false
    let heartbeat: ReturnType<typeof setInterval> | undefined
    let pending = 0
    let intake = Promise.resolve()
    const readyTimeout = setTimeout(() => socket.terminate(), 25_000)
    readyTimeout.unref()

    const send = (op: number, d: unknown) => {
      if (!live() || socket.readyState !== WebSocket.OPEN) return
      try {
        socket.send(JSON.stringify({ op, d }), (error) => { if (error) socket.terminate() })
      } catch {
        socket.terminate()
      }
    }

    socket.on('error', () => socket.terminate())
    socket.on('message', (raw, binary) => {
      if (!live() || binary) return
      let frame: Record<string, unknown>
      try {
        frame = object(JSON.parse(raw.toString()))
      } catch {
        socket.terminate()
        return
      }
      if (frame.op === 10 && !hello) {
        hello = true
        const interval = object(frame.d).heartbeat_interval
        if (typeof interval !== 'number' || !Number.isFinite(interval) || interval < 50 || interval > 300_000) {
          socket.terminate()
          return
        }
        const previous = this.checkpoint
        // Tencent replays missed dispatches before RESUMED.
        accepting = Boolean(previous)
        if (previous) {
          send(6, { token: 'QQBot ' + token, session_id: previous.session_id, seq: previous.last_seq })
        } else {
          send(2, { token: 'QQBot ' + token, intents: GROUP_AND_C2C, shard: [0, 1] })
        }
        heartbeat = setInterval(() => {
          if (awaitingAck) return socket.terminate()
          awaitingAck = true
          send(1, this.checkpoint?.last_seq ?? null)
        }, interval)
        heartbeat.unref()
      } else if (frame.op === 1 && hello) {
        send(1, this.checkpoint?.last_seq ?? null)
      } else if (frame.op === 11) {
        awaitingAck = false
      } else if (frame.op === 7 || frame.op === 9) {
        resetSession = frame.op === 9 && frame.d !== true
        socket.terminate()
      } else if (frame.op === 0 && hello) {
        if (pending >= MAX_PENDING) {
          socket.terminate()
          return
        }
        pending++
        intake = intake.then(async () => {
          if (!live()) return
          const seq = frame.s
          if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0) {
            socket.terminate()
            return
          }
          if (frame.t === 'READY') {
            const sessionId = object(frame.d).session_id
            if (typeof sessionId !== 'string' || !/^[!-~]{1,256}$/.test(sessionId)) {
              socket.terminate()
              return
            }
            await this.save({ session_id: sessionId, last_seq: seq })
            accepting = true
          } else if (accepting && this.checkpoint && seq > this.checkpoint.last_seq) {
            const incoming = qqMessage(frame)
            if (incoming && await enqueue(this.db, this.row, incoming, this.gateRevision) === 'closed') {
              socket.terminate()
              return
            }
            if (live()) await this.save({ ...this.checkpoint, last_seq: seq })
          }
          if (live() && (frame.t === 'READY' || (frame.t === 'RESUMED' && accepting))) {
            clearTimeout(readyTimeout)
            this.retryCount = 0
            await this.status('connected')
          }
        }).catch(() => socket.terminate()).finally(() => { pending-- })
      }
    })

    socket.once('close', (code) => {
      clearInterval(heartbeat)
      clearTimeout(readyTimeout)
      this.socket = undefined
      if (this.lifetime.signal.aborted) return
      if (code === 4914 || code === 4915) {
        void this.status('qq_gateway_intents_denied')
        return
      }
      if (code === 4004 || resetSession) this.transport.forgetToken(this.row.id)
      const reset = resetSession || code === 4004 || code === 4006 || code === 4007
      // Finish the previous serial intake before deciding the next RESUME cursor.
      void intake.then(async () => {
        if (reset && !this.lifetime.signal.aborted) await this.clearCheckpoint()
      }).catch(() => undefined).finally(() => {
        this.reconnect(code === 4004 ? 'credential_error' : code === 4008 ? 'qq_gateway_rate_limited' : 'disconnected',
          code === 4008 ? 60_000 : resetSession ? 3000 : 0)
      })
    })
  }

  private async save(value: Checkpoint) {
    await run(this.db, `INSERT INTO im_qq_gateway_sessions
      (connection_id, gate_revision, connection_revision, session_id, last_seq)
      SELECT id, ?, revision, ?, ? FROM im_connections WHERE id = ? AND revision = ? AND enabled AND qq_mode = 'websocket'
      ON CONFLICT (connection_id) DO UPDATE SET gate_revision = EXCLUDED.gate_revision,
        connection_revision = EXCLUDED.connection_revision, session_id = EXCLUDED.session_id, last_seq = EXCLUDED.last_seq
      WHERE im_qq_gateway_sessions.connection_revision <= EXCLUDED.connection_revision`,
    [this.gateRevision, value.session_id, value.last_seq, this.row.id, this.revision])
    this.checkpoint = value
  }

  private async clearCheckpoint() {
    this.checkpoint = undefined
    await run(this.db, `DELETE FROM im_qq_gateway_sessions
      WHERE connection_id = ? AND gate_revision = ? AND connection_revision = ?`, [this.row.id, this.gateRevision, this.revision])
  }
}
