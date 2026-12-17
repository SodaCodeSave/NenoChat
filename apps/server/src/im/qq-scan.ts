import { randomBytes } from 'node:crypto'
import { startQrConnect, type QrConnectCredentials } from '@tencent-connect/qqbot-connector'
import QRCode from 'qrcode'
import { all, one, run, type DB } from '../db'
import { withTx } from '../db/tx'
import { err } from '../util/errors'
import { imGate } from './gate'
import { numericId } from './protocol'
import { createConnection, IM_CONNECTION_LIMIT } from './store'

const LIFETIME = 3 * 60_000
const ACTIVE = "status IN ('starting', 'waiting')"

interface Scan {
  id: string
  owner_id: string
  gate_revision: number
  status: 'starting' | 'waiting' | 'authorized' | 'expired' | 'cancelled' | 'failed'
  expires_at: number
  url: string | null
  qr_png: string | null
  connection_id: string | null
}

export function qqAuthorizationUrl(value: string): string | null {
  try {
    const url = new URL(value)
    const tasks = url.searchParams.getAll('task_id')
    if (url.origin === 'https://q.qq.com' && !url.username && !url.password && !url.hash
      && url.pathname === '/qqbot/openclaw/connect.html' && tasks.length === 1
      && /^[A-Za-z0-9_+=/-]{1,256}$/.test(tasks[0]!)
      && [...url.searchParams.keys()].every((key) => ['task_id', 'source', '_wv'].includes(key))
      && url.searchParams.getAll('source').every((source) => source === '') && url.href.length <= 1024) return url.href
  } catch {
    // Only display the SDK's documented Tencent authorization page.
  }
  return null
}

function wire(scan: Scan) {
  return {
    id: scan.id, status: scan.status, expiresAt: scan.expires_at,
    authorizeUrl: scan.url, qrPng: scan.qr_png, connectionId: scan.connection_id,
  }
}

export class QqScanService {
  private readonly active = new Map<string, AbortController>()
  private readonly callbacks = new Set<Promise<void>>()
  private timer: ReturnType<typeof setInterval> | undefined
  private sweeping = false
  private closed = false

  constructor(private readonly db: DB, private readonly connect = startQrConnect, private readonly now = Date.now) {}

  async start(ownerId: string) {
    if (this.closed) throw err.conflict('扫码服务正在停止')
    const now = this.now()
    const { scan, created } = await withTx(this.db, async (tx) => {
      const gate = await imGate(tx, 'share')
      if (!gate.enabled) throw err.conflict('服务器管理员尚未开启外部 IM')
      await run(tx, 'SELECT pg_advisory_xact_lock(?)', [183238468])
      await run(tx, 'DELETE FROM im_qq_scans WHERE expires_at < ?', [now - 10 * 60_000])
      const active = await one<Scan>(tx, `SELECT * FROM im_qq_scans
        WHERE owner_id = ? AND ${ACTIVE} AND expires_at > ? AND gate_revision = ?`, [ownerId, now, gate.revision])
      if (active) return { scan: active, created: false }
      const previous = await one<{ count: number }>(tx,
        'SELECT COUNT(*) AS count FROM im_qq_scans WHERE owner_id = ? AND created_at > ?', [ownerId, now - 60_000])
      if ((previous?.count ?? 0) >= 3) throw err.rateLimited('扫码次数过多，请稍后再试')
      const total = await one<{ count: number }>(tx, `SELECT COUNT(*) AS count FROM im_qq_scans
        WHERE ${ACTIVE} AND expires_at > ? AND gate_revision = ?`, [now, gate.revision])
      if ((total?.count ?? 0) >= 32) throw err.rateLimited('扫码服务繁忙，请稍后再试')
      const bots = await one<{ count: number }>(tx, 'SELECT COUNT(*) AS count FROM im_connections WHERE owner_id = ?', [ownerId])
      if ((bots?.count ?? 0) >= IM_CONNECTION_LIMIT) throw err.conflict('已达到账号机器人上限')
      const scan = (await one<Scan>(tx, `
        INSERT INTO im_qq_scans (id, owner_id, gate_revision, status, created_at, expires_at)
        VALUES (?, ?, ?, 'starting', ?, ?) RETURNING *`,
      [randomBytes(24).toString('hex'), ownerId, gate.revision, now, now + LIFETIME]))!
      return { scan, created: true }
    })
    if (!created) return wire(scan)

    if (this.closed) {
      await this.end(scan.id, 'cancelled')
      throw err.conflict('扫码服务正在停止')
    }
    const controller = new AbortController()
    this.active.set(scan.id, controller)
    this.startSweep()
    const dispatch = (work: () => Promise<void>) => {
      if (controller.signal.aborted || this.closed) return
      const pending = Promise.resolve().then(work)
        .catch(() => this.end(scan.id, 'failed').catch(() => undefined))
        .finally(() => this.callbacks.delete(pending))
      this.callbacks.add(pending)
    }
    try {
      // The documented default identifies this as a third-party integration.
      this.connect({
        onQrDisplayed: (url) => dispatch(() => this.show(scan, url)),
        onQrExpired: () => {
          dispatch(() => this.end(scan.id, 'expired'))
          this.stop(scan.id)
        },
        onSuccess: (credentials) => dispatch(() => this.complete(scan, credentials)),
        onFailure: () => dispatch(() => this.end(scan.id, 'failed')),
      }, { displayQrCodeToConsole: false, signal: controller.signal })
    } catch {
      await this.end(scan.id, 'failed')
    }
    return wire(scan)
  }

  async get(ownerId: string, id: string) {
    const scan = await one<Scan>(this.db, 'SELECT * FROM im_qq_scans WHERE id = ? AND owner_id = ?', [id, ownerId])
    if (!scan) throw err.notFound('扫码任务不存在')
    if (scan.status === 'starting' || scan.status === 'waiting') {
      const gate = await imGate(this.db)
      if (scan.expires_at <= this.now() || !gate.enabled || scan.gate_revision !== gate.revision) {
        const status = scan.expires_at <= this.now() ? 'expired' : 'cancelled'
        await this.end(id, status)
        // A concurrent successful completion may have committed before expiry.
        const latest = await one<Scan>(this.db, 'SELECT * FROM im_qq_scans WHERE id = ? AND owner_id = ?', [id, ownerId])
        if (!latest) throw err.notFound('扫码任务不存在')
        return wire(latest)
      }
    }
    return wire(scan)
  }

  async cancel(ownerId: string, id: string) {
    const scan = await one<Scan>(this.db, 'SELECT * FROM im_qq_scans WHERE id = ? AND owner_id = ?', [id, ownerId])
    if (!scan) throw err.notFound('扫码任务不存在')
    await this.end(id, 'cancelled')
    return this.get(ownerId, id)
  }

  private async show(scan: Scan, value: string) {
    const url = qqAuthorizationUrl(value)
    if (!url) return this.end(scan.id, 'failed')
    const image = await QRCode.toDataURL(url, { width: 256, margin: 4, errorCorrectionLevel: 'M' })
    await run(this.db, `UPDATE im_qq_scans SET status = 'waiting', url = ?, qr_png = ?
      WHERE id = ? AND status = 'starting' AND expires_at > ?`, [url, image, scan.id, this.now()])
  }

  private async complete(scan: Scan, credentials: QrConnectCredentials[]) {
    const bot = credentials.length === 1 ? credentials[0] : undefined
    if (!bot || !numericId(bot.appId) || !/^[!-~]{8,256}$/.test(bot.appSecret)) return this.end(scan.id, 'failed')
    await withTx(this.db, async (tx) => {
      const gate = await imGate(tx, 'share')
      if (!gate.enabled || gate.revision !== scan.gate_revision) return
      const current = await one<Scan>(tx, 'SELECT * FROM im_qq_scans WHERE id = ? AND owner_id = ? FOR UPDATE', [scan.id, scan.owner_id])
      if (current?.status !== 'waiting' || current.expires_at <= this.now() || this.closed) return
      const connection = await createConnection(tx, scan.owner_id, {
        label: 'QQ 机器人 ' + bot.appId, adapter: 'qq', qqMode: 'websocket', botId: bot.appId, secret: bot.appSecret, sandbox: false,
      })
      await run(tx, `UPDATE im_qq_scans SET status = 'authorized', url = NULL, qr_png = NULL, connection_id = ?
        WHERE id = ?`, [connection.id, scan.id])
    })
    await this.end(scan.id, scan.expires_at <= this.now() ? 'expired' : 'cancelled')
  }

  private async end(id: string, state: 'expired' | 'cancelled' | 'failed') {
    try {
      await run(this.db, `UPDATE im_qq_scans SET status = ?, url = NULL, qr_png = NULL
        WHERE id = ? AND ${ACTIVE}`, [state, id])
    } finally {
      this.stop(id)
    }
  }

  private stop(id: string) {
    this.active.get(id)?.abort()
    this.active.delete(id)
    if (!this.active.size) {
      clearInterval(this.timer)
      this.timer = undefined
    }
  }

  private startSweep() {
    if (this.timer) return
    this.timer = setInterval(() => {
      if (this.sweeping) return
      this.sweeping = true
      void this.sweep().catch(() => {
        for (const id of this.active.keys()) this.stop(id)
      }).finally(() => { this.sweeping = false })
    }, 500)
    this.timer.unref()
  }

  private async sweep() {
    const ids = [...this.active.keys()]
    if (!ids.length) return
    const gate = await imGate(this.db)
    const rows = await all<Scan>(this.db, `SELECT * FROM im_qq_scans WHERE id = ANY(?) AND ${ACTIVE}`, [ids])
    const byId = new Map(rows.map((row) => [row.id, row]))
    await Promise.all(ids.map(async (id) => {
      const row = byId.get(id)
      if (!row) return this.stop(id)
      if (row.expires_at <= this.now()) return this.end(id, 'expired')
      if (!gate.enabled || gate.revision !== row.gate_revision) return this.end(id, 'cancelled')
    }))
  }

  async close() {
    this.closed = true
    await Promise.allSettled([...this.active.keys()].map((id) => this.end(id, 'cancelled')))
    await Promise.allSettled(this.callbacks)
  }
}
