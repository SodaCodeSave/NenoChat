import { randomBytes } from 'node:crypto'
import QRCode from 'qrcode'
import { all, one, run, type DB } from '../db'
import { withTx } from '../db/tx'
import { err } from '../util/errors'
import { imGate } from './gate'
import { parseWeixinJson, weixinBaseUrl, weixinBotId, weixinHeaders, weixinToken, WEIXIN_DEFAULT_BASE_URL } from './protocol'
import { createConnection, IM_CONNECTION_LIMIT } from './store'

const LIFETIME = 5 * 60_000
const ACTIVE = "status IN ('starting', 'waiting', 'scaned', 'need_verifycode')"

interface Scan {
  id: string
  owner_id: string
  gate_revision: number
  status: 'starting' | 'waiting' | 'scaned' | 'need_verifycode' | 'authorized' | 'expired' | 'cancelled' | 'failed'
  expires_at: number
  url: string | null
  qr_png: string | null
  connection_id: string | null
}

function wire(scan: Scan) {
  return {
    id: scan.id, status: scan.status, expiresAt: scan.expires_at,
    authorizeUrl: scan.url, qrPng: scan.qr_png, connectionId: scan.connection_id,
  }
}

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

export class WeixinScanService {
  private readonly active = new Map<string, AbortController>()
  private readonly callbacks = new Set<Promise<void>>()
  private readonly verifyWaiters = new Map<string, (code: string | null) => void>()
  private timer: ReturnType<typeof setInterval> | undefined
  private sweeping = false
  private closed = false

  constructor(
    private readonly db: DB,
    private readonly fetchHttp: typeof fetch = fetch,
    private readonly now = Date.now,
  ) {}

  async start(ownerId: string) {
    if (this.closed) throw err.conflict('扫码服务正在停止')
    const now = this.now()
    const { scan, created } = await withTx(this.db, async (tx) => {
      const gate = await imGate(tx, 'share')
      if (!gate.enabled) throw err.conflict('服务器管理员尚未开启外部 IM')
      await run(tx, 'SELECT pg_advisory_xact_lock(?)', [183238469])
      await run(tx, 'DELETE FROM im_weixin_scans WHERE expires_at < ?', [now - 10 * 60_000])
      const active = await one<Scan>(tx, `SELECT * FROM im_weixin_scans
        WHERE owner_id = ? AND ${ACTIVE} AND expires_at > ? AND gate_revision = ?`, [ownerId, now, gate.revision])
      if (active) return { scan: active, created: false }
      const previous = await one<{ count: number }>(tx,
        'SELECT COUNT(*) AS count FROM im_weixin_scans WHERE owner_id = ? AND created_at > ?', [ownerId, now - 60_000])
      if ((previous?.count ?? 0) >= 3) throw err.rateLimited('扫码次数过多，请稍后再试')
      const total = await one<{ count: number }>(tx, `SELECT COUNT(*) AS count FROM im_weixin_scans
        WHERE ${ACTIVE} AND expires_at > ? AND gate_revision = ?`, [now, gate.revision])
      if ((total?.count ?? 0) >= 32) throw err.rateLimited('扫码服务繁忙，请稍后再试')
      const bots = await one<{ count: number }>(tx, 'SELECT COUNT(*) AS count FROM im_connections WHERE owner_id = ?', [ownerId])
      if ((bots?.count ?? 0) >= IM_CONNECTION_LIMIT) throw err.conflict('已达到账号机器人上限')
      const scan = (await one<Scan>(tx, `
        INSERT INTO im_weixin_scans (id, owner_id, gate_revision, status, created_at, expires_at)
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
    dispatch(async () => {
      const qr = await this.fetchQr(controller.signal)
      if (controller.signal.aborted || this.closed) return
      const updated = await run(this.db, `UPDATE im_weixin_scans SET status = 'waiting', qrcode = ?, url = ?, qr_png = ?
        WHERE id = ? AND status = 'starting' AND expires_at > ?`, [qr.qrcode, qr.url, qr.qrPng, scan.id, this.now()])
      if (!updated.changes) return
      await this.poll(scan, qr.qrcode, controller.signal)
    })
    return wire(scan)
  }

  async get(ownerId: string, id: string) {
    const scan = await one<Scan>(this.db, 'SELECT * FROM im_weixin_scans WHERE id = ? AND owner_id = ?', [id, ownerId])
    if (!scan) throw err.notFound('扫码任务不存在')
    if (scan.status === 'starting' || scan.status === 'waiting' || scan.status === 'scaned' || scan.status === 'need_verifycode') {
      const gate = await imGate(this.db)
      if (scan.expires_at <= this.now() || !gate.enabled || scan.gate_revision !== gate.revision) {
        const status = scan.expires_at <= this.now() ? 'expired' : 'cancelled'
        await this.end(id, status)
        const latest = await one<Scan>(this.db, 'SELECT * FROM im_weixin_scans WHERE id = ? AND owner_id = ?', [id, ownerId])
        if (!latest) throw err.notFound('扫码任务不存在')
        return wire(latest)
      }
    }
    return wire(scan)
  }

  async cancel(ownerId: string, id: string) {
    const scan = await one<Scan>(this.db, 'SELECT * FROM im_weixin_scans WHERE id = ? AND owner_id = ?', [id, ownerId])
    if (!scan) throw err.notFound('扫码任务不存在')
    await this.end(id, 'cancelled')
    return this.get(ownerId, id)
  }

  async submitVerifyCode(ownerId: string, id: string, code: string) {
    const scan = await one<Scan>(this.db, 'SELECT * FROM im_weixin_scans WHERE id = ? AND owner_id = ?', [id, ownerId])
    if (!scan) throw err.notFound('扫码任务不存在')
    if (scan.status !== 'need_verifycode') throw err.conflict('当前扫码无需输入验证码')
    const gate = await imGate(this.db)
    if (!gate.enabled || gate.revision !== scan.gate_revision || scan.expires_at <= this.now()) {
      await this.end(id, scan.expires_at <= this.now() ? 'expired' : 'cancelled')
      throw err.conflict('扫码已失效，请重新扫码')
    }
    const waiter = this.verifyWaiters.get(id)
    if (!waiter) throw err.conflict('扫码任务已失效，请重新扫码')
    await run(this.db, "UPDATE im_weixin_scans SET status = 'scaned' WHERE id = ? AND status = 'need_verifycode'", [id])
    waiter(code)
    return wire({ ...scan, status: 'scaned' })
  }

  private async fetchQr(signal: AbortSignal) {
    const response = await this.fetchHttp(WEIXIN_DEFAULT_BASE_URL + '/ilink/bot/get_bot_qrcode?bot_type=3', {
      method: 'POST',
      redirect: 'error',
      headers: weixinHeaders(),
      body: JSON.stringify({ local_token_list: [] }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    })
    if (!response.ok) throw new Error('weixin_qr_unavailable')
    const data = parseWeixinJson(await response.text())
    const qrcode = data.qrcode
    const url = data.qrcode_img_content
    if (typeof qrcode !== 'string' || !/^[!-~]{1,512}$/.test(qrcode)) throw new Error('weixin_qr_invalid')
    if (typeof url !== 'string' || !url || url.length > 2048 || /[\p{Cc}]/u.test(url)) throw new Error('weixin_qr_invalid')
    const qrPng = await QRCode.toDataURL(url, { width: 256, margin: 4, errorCorrectionLevel: 'M' })
    return { qrcode, url, qrPng }
  }

  private async poll(scan: Scan, qrcode: string, signal: AbortSignal) {
    let pollBase = WEIXIN_DEFAULT_BASE_URL
    let verifyCode: string | undefined
    let scanned = false
    while (!signal.aborted && !this.closed) {
      if (this.now() >= scan.expires_at) return this.end(scan.id, 'expired')
      let response: Response
      try {
        const query = `qrcode=${encodeURIComponent(qrcode)}${verifyCode ? `&verify_code=${encodeURIComponent(verifyCode)}` : ''}`
        response = await this.fetchHttp(`${pollBase}/ilink/bot/get_qrcode_status?${query}`, {
          method: 'GET',
          redirect: 'error',
          headers: weixinHeaders(),
          signal: AbortSignal.any([signal, AbortSignal.timeout(35_000)]),
        })
      } catch {
        if (signal.aborted) return
        await sleep(1000, signal)
        continue
      }
      if (signal.aborted) return
      if (!response.ok) {
        await sleep(1000, signal)
        continue
      }
      let data: Record<string, unknown>
      try {
        data = parseWeixinJson(await response.text())
      } catch {
        await sleep(1000, signal)
        continue
      }
      const status = data.status
      if (status === 'wait') {
        await sleep(600, signal)
      } else if (status === 'scaned') {
        if (!scanned) {
          scanned = true
          await run(this.db, `UPDATE im_weixin_scans SET status = 'scaned'
            WHERE id = ? AND status IN ('waiting', 'scaned', 'need_verifycode')`, [scan.id])
        }
        verifyCode = undefined
        await sleep(600, signal)
      } else if (status === 'scaned_but_redirect') {
        const host = data.redirect_host
        const next = typeof host === 'string' && !host.includes('/') && !host.includes(':')
          ? weixinBaseUrl('https://' + host) : null
        if (next) pollBase = next
        await sleep(600, signal)
      } else if (status === 'need_verifycode') {
        await run(this.db, `UPDATE im_weixin_scans SET status = 'need_verifycode'
          WHERE id = ? AND status IN ('waiting', 'scaned', 'need_verifycode')`, [scan.id])
        const code = await this.waitForVerifyCode(scan.id, signal)
        if (!code) return
        verifyCode = code
      } else if (status === 'verify_code_blocked') {
        return this.end(scan.id, 'failed')
      } else if (status === 'expired') {
        return this.end(scan.id, 'expired')
      } else if (status === 'binded_redirect') {
        return this.end(scan.id, 'failed')
      } else if (status === 'confirmed') {
        const token = data.bot_token
        const botId = data.ilink_bot_id
        if (typeof token !== 'string' || !weixinToken(token) || typeof botId !== 'string' || !weixinBotId(botId)) {
          return this.end(scan.id, 'failed')
        }
        const rawBase = data.baseurl
        const baseUrl = rawBase === undefined || rawBase === ''
          ? WEIXIN_DEFAULT_BASE_URL : typeof rawBase === 'string' ? weixinBaseUrl(rawBase) : null
        if (!baseUrl) return this.end(scan.id, 'failed')
        const outcome = await this.complete(scan, { token, botId, baseUrl })
        if (outcome === 'authorized') return this.stop(scan.id)
        return this.end(scan.id, outcome === 'cancelled' ? 'cancelled' : 'failed')
      } else {
        await sleep(600, signal)
      }
    }
  }

  private waitForVerifyCode(scanId: string, signal: AbortSignal): Promise<string | null> {
    return new Promise((resolve) => {
      if (signal.aborted) return resolve(null)
      const finish = (code: string | null) => {
        this.verifyWaiters.delete(scanId)
        signal.removeEventListener('abort', onAbort)
        resolve(code)
      }
      const onAbort = () => finish(null)
      signal.addEventListener('abort', onAbort, { once: true })
      this.verifyWaiters.set(scanId, finish)
    })
  }

  private async complete(scan: Scan, creds: { token: string; botId: string; baseUrl: string }): Promise<'authorized' | 'cancelled' | 'failed'> {
    if (this.closed) return 'cancelled'
    return withTx(this.db, async (tx) => {
      const gate = await imGate(tx, 'share')
      if (!gate.enabled || gate.revision !== scan.gate_revision) return 'cancelled' as const
      const current = await one<Scan>(tx, 'SELECT * FROM im_weixin_scans WHERE id = ? AND owner_id = ? FOR UPDATE',
        [scan.id, scan.owner_id])
      if (!current || !['waiting', 'scaned', 'need_verifycode'].includes(current.status)
          || current.expires_at <= this.now()) return 'cancelled' as const
      try {
        const connection = await createConnection(tx, scan.owner_id, {
          label: '微信 ClawBot ' + creds.botId, adapter: 'weixin', botId: creds.botId,
          secret: creds.token, endpoint: creds.baseUrl, sandbox: false,
        })
        await run(tx, `UPDATE im_weixin_scans SET status = 'authorized', qrcode = NULL, url = NULL, qr_png = NULL,
          connection_id = ? WHERE id = ?`, [connection.id, scan.id])
        return 'authorized' as const
      } catch {
        return 'failed' as const
      }
    })
  }

  private async end(id: string, state: 'expired' | 'cancelled' | 'failed') {
    try {
      await run(this.db, `UPDATE im_weixin_scans SET status = ?, qrcode = NULL, url = NULL, qr_png = NULL
        WHERE id = ? AND ${ACTIVE}`, [state, id])
    } finally {
      this.stop(id)
    }
  }

  private stop(id: string) {
    this.verifyWaiters.get(id)?.(null)
    this.verifyWaiters.delete(id)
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
    const rows = await all<Scan>(this.db, `SELECT * FROM im_weixin_scans WHERE id = ANY(?) AND ${ACTIVE}`, [ids])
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
