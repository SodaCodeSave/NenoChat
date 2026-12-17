import { randomBytes } from 'node:crypto'
import { one, run, type DB } from '../db'
import { decryptSecret } from '../util/crypto'
import { object, parseWeixinJson, weixinBaseInfo, weixinBaseUrl, weixinContextToken, weixinHeaders, weixinMessage,
  weixinToken, weixinUserId, WEIXIN_DEFAULT_BASE_URL } from './protocol'
import { enqueue, type Connection, type ImEvent } from './store'
import type { Delivery } from './transports'

const DEFAULT_LONG_POLL_MS = 35_000
const MAX_CONSECUTIVE_FAILURES = 3
const BACKOFF_DELAY_MS = 30_000
const RETRY_DELAY_MS = 2_000

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve()
    const onAbort = () => {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    timer.unref?.()
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

interface WeixinSessionHandle {
  revision: number
  stop(): void
}

export class WeixinTransport {
  private readonly sessions = new Map<string, WeixinSessionHandle>()
  private readonly rateUntil = new Map<string, number>()

  constructor(
    private readonly db: DB,
    private readonly fetchHttp: typeof fetch = fetch,
    private readonly longPollMs = DEFAULT_LONG_POLL_MS,
  ) {}

  refresh(rows: Connection[], gateRevision: number) {
    const byId = new Map(rows.map((row) => [row.id, row]))
    for (const [id, session] of this.sessions) {
      if (session.revision !== byId.get(id)?.revision) {
        session.stop()
        this.sessions.delete(id)
      }
    }
    for (const row of rows) {
      if (this.sessions.has(row.id)) continue
      const session = new WeixinSession(this.db, this.fetchHttp, row, gateRevision, this.longPollMs)
      this.sessions.set(row.id, session)
      session.start()
    }
  }

  close() {
    for (const session of this.sessions.values()) session.stop()
    this.sessions.clear()
  }

  async send(row: Connection, event: ImEvent, authorize: () => Promise<boolean>, signal: AbortSignal): Promise<Delivery> {
    if (!weixinUserId(event.target_id)) return { status: 'failed', reason: 'invalid_target' }
    if (Date.now() < (this.rateUntil.get(row.id) ?? 0)) return { status: 'retry', reason: 'weixin_rate_limited' }
    let token: string
    try {
      token = decryptSecret(row.secret_enc)
    } catch {
      return { status: 'failed', reason: 'weixin_token_unavailable' }
    }
    if (!weixinToken(token)) return { status: 'failed', reason: 'weixin_token_unavailable' }
    const context = await one<{ context_token: string }>(this.db,
      'SELECT context_token FROM im_weixin_contexts WHERE connection_id = ? AND user_id = ?', [row.id, event.target_id])
    if (!context?.context_token) return { status: 'failed', reason: 'weixin_context_missing' }
    const base = row.endpoint ? weixinBaseUrl(row.endpoint) : WEIXIN_DEFAULT_BASE_URL
    if (!base) return { status: 'failed', reason: 'invalid_endpoint' }
    if (!(await authorize()) || signal.aborted) return { status: 'failed', reason: 'settings_changed' }
    if (Date.now() >= event.expires_at) return { status: 'expired', reason: 'reply_window_expired' }
    const clientId = 'nenochat-' + randomBytes(16).toString('hex')
    this.rateUntil.set(row.id, Date.now() + 350)
    try {
      const response = await this.fetchHttp(`${base}/ilink/bot/sendmessage`, {
        method: 'POST',
        redirect: 'error',
        headers: weixinHeaders(token),
        body: JSON.stringify({
          msg: {
            from_user_id: '',
            to_user_id: event.target_id,
            client_id: clientId,
            message_type: 2,
            message_state: 2,
            context_token: context.context_token,
            item_list: [{ type: 1, text_item: { text: event.reply } }],
          },
          base_info: weixinBaseInfo(),
        }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
      })
      if (response.status === 401 || response.status === 403) return { status: 'failed', reason: 'weixin_token_unavailable' }
      if (response.status === 429) {
        this.rateUntil.set(row.id, Date.now() + 5000)
        return { status: 'retry', reason: 'weixin_rate_limited' }
      }
      if (response.status >= 500) return { status: 'unknown', reason: 'weixin_result_unknown' }
      if (!response.ok) return { status: 'failed', reason: 'weixin_rejected' }
      const data = parseWeixinJson(await response.text())
      const ret = Number(data.ret ?? 0)
      if (ret === -14) return { status: 'failed', reason: 'weixin_token_expired' }
      if (ret !== 0) return { status: 'failed', reason: 'weixin_rejected' }
      const id = data.message_id
      if (typeof id === 'string' && id.length > 0 && id.length <= 256 && !/\p{Cc}/u.test(id)) {
        return { status: 'sent', id }
      }
      return { status: 'unknown', reason: 'weixin_result_unknown' }
    } catch {
      return { status: 'unknown', reason: 'weixin_result_unknown' }
    }
  }
}

class WeixinSession implements WeixinSessionHandle {
  private readonly lifetime = new AbortController()
  private buf = ''
  private failures = 0
  private nextTimeout: number

  constructor(
    private readonly db: DB,
    private readonly fetchHttp: typeof fetch,
    private readonly row: Connection,
    private readonly gateRevision: number,
    longPollMs: number,
  ) {
    this.nextTimeout = longPollMs
  }

  get revision() { return this.row.revision }

  start() {
    void this.run().catch(() => undefined)
  }

  stop() {
    this.lifetime.abort()
  }

  private async status(status: string) {
    await run(this.db, `UPDATE im_connections SET status = ? WHERE id = ? AND revision = ? AND enabled
      AND adapter = 'weixin'`, [status, this.row.id, this.revision]).catch(() => undefined)
  }

  private async loadBuf(): Promise<string> {
    const saved = await one<{ sync_buf: string }>(this.db, `SELECT sync_buf FROM im_weixin_sessions
      WHERE connection_id = ? AND gate_revision = ? AND connection_revision = ?`,
    [this.row.id, this.gateRevision, this.revision])
    return saved?.sync_buf ?? ''
  }

  private async saveBuf(buf: string) {
    const result = await run(this.db, `INSERT INTO im_weixin_sessions
      (connection_id, gate_revision, connection_revision, sync_buf)
      SELECT id, ?, revision, ? FROM im_connections WHERE id = ? AND revision = ? AND enabled AND adapter = 'weixin'
      ON CONFLICT (connection_id) DO UPDATE SET gate_revision = EXCLUDED.gate_revision,
        connection_revision = EXCLUDED.connection_revision, sync_buf = EXCLUDED.sync_buf
      WHERE im_weixin_sessions.connection_revision <= EXCLUDED.connection_revision`,
    [this.gateRevision, buf, this.row.id, this.revision])
    if (!result.changes) this.stop()
  }

  private async fail(status: string) {
    this.failures++
    await this.status(status)
    if (this.failures >= MAX_CONSECUTIVE_FAILURES) {
      this.failures = 0
      await sleep(BACKOFF_DELAY_MS, this.lifetime.signal)
    } else {
      await sleep(RETRY_DELAY_MS, this.lifetime.signal)
    }
  }

  private async run() {
    const token = (() => {
      try {
        return decryptSecret(this.row.secret_enc)
      } catch {
        return ''
      }
    })()
    if (!weixinToken(token)) {
      await this.status('credential_error')
      return
    }
    const base = this.row.endpoint ? weixinBaseUrl(this.row.endpoint) : WEIXIN_DEFAULT_BASE_URL
    if (!base) {
      await this.status('endpoint_blocked')
      return
    }
    this.buf = await this.loadBuf()
    await this.status('waiting')

    while (!this.lifetime.signal.aborted) {
      let response: Response
      try {
        response = await this.fetchHttp(`${base}/ilink/bot/getupdates`, {
          method: 'POST',
          redirect: 'error',
          headers: weixinHeaders(token),
          body: JSON.stringify({ get_updates_buf: this.buf, base_info: weixinBaseInfo() }),
          signal: AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(this.nextTimeout)]),
        })
      } catch (error) {
        if (this.lifetime.signal.aborted) return
        if (error instanceof Error && error.name === 'TimeoutError') continue
        await this.fail('disconnected')
        continue
      }
      if (this.lifetime.signal.aborted) return
      if (response.status === 401 || response.status === 403) {
        await this.status('credential_error')
        await sleep(60_000, this.lifetime.signal)
        continue
      }
      if (!response.ok) {
        await this.fail('disconnected')
        continue
      }
      let data: Record<string, unknown>
      try {
        data = parseWeixinJson(await response.text())
      } catch {
        await this.fail('disconnected')
        continue
      }
      const code = Number(data.ret ?? 0) || Number(data.errcode ?? 0)
      if (code !== 0) {
        if (code === -14) {
          await this.status('weixin_session_expired')
          await sleep(60_000, this.lifetime.signal)
          continue
        }
        await this.fail('disconnected')
        continue
      }
      this.failures = 0
      await this.status('connected')
      const suggested = Number(data.longpolling_timeout_ms)
      if (Number.isFinite(suggested) && suggested >= 1000 && suggested <= 120_000) this.nextTimeout = suggested
      const frames = Array.isArray(data.msgs) ? data.msgs : []
      for (const raw of frames) {
        const frame = object(raw)
        const incoming = weixinMessage(frame, this.row.bot_id, Date.now())
        if (!incoming) continue
        const contextToken = weixinContextToken(frame)
        if (contextToken) {
          await run(this.db, `INSERT INTO im_weixin_contexts (connection_id, user_id, context_token, updated_at)
            VALUES (?, ?, ?, ?) ON CONFLICT (connection_id, user_id) DO UPDATE SET
            context_token = EXCLUDED.context_token, updated_at = EXCLUDED.updated_at`,
          [this.row.id, incoming.senderId, contextToken, Date.now()])
        }
        if (await enqueue(this.db, this.row, incoming, this.gateRevision) === 'closed') {
          this.stop()
          return
        }
      }
      const nextBuf = data.get_updates_buf
      if (typeof nextBuf === 'string' && nextBuf.length > 0 && nextBuf.length <= 1_000_000 && nextBuf !== this.buf) {
        await this.saveBuf(nextBuf)
        if (this.lifetime.signal.aborted) return
        this.buf = nextBuf
      }
    }
  }
}
