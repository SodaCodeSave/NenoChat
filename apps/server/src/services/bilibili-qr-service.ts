import type {
  BilibiliQrGenerateResult,
  BilibiliQrPollResult,
  BilibiliQrStatus,
  Connector,
} from '@nenochat/shared'
import type { DB } from '../db'
import { ConnectorRequestError, createConnector, updateConnector } from './connector-service'
import * as repo from '../db/repo/connectors'
import { err } from '../util/errors'

const GENERATE_URL = 'https://passport.bilibili.com/x/passport-login/web/qrcode/generate'
const POLL_URL = 'https://passport.bilibili.com/x/passport-login/web/qrcode/poll'
const QR_TTL = 180_000
/** 只保留抓字幕需要的登录态 Cookie，丢掉追踪项 */
const LOGIN_COOKIES = ['SESSDATA', 'bili_jct', 'DedeUserID', 'DedeUserID__ckMd5', 'sid'] as const

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36'

interface QrSession {
  ownerId: string
  expiresAt: number
}

interface GeneratePayload {
  code?: number
  message?: string
  data?: { url?: string; qrcode_key?: string }
}

interface PollPayload {
  code?: number
  message?: string
  data?: { code?: number; message?: string }
}

/** 扫码会话只在内存里保留：桌面端是单进程，重启后让用户重新扫码即可 */
const qrSessions = new Map<string, QrSession>()

function pruneSessions(): void {
  const now = Date.now()
  for (const [key, session] of qrSessions) {
    if (session.expiresAt <= now) qrSessions.delete(key)
  }
}

/** 从 Set-Cookie 头里挑出登录态，拼成可直接当 Cookie 请求头用的字符串 */
export function extractLoginCookie(setCookies: string[]): string {
  const found = new Map<string, string>()
  for (const header of setCookies) {
    const pair = header.split(';', 1)[0]?.trim() ?? ''
    const eq = pair.indexOf('=')
    if (eq <= 0) continue
    const name = pair.slice(0, eq)
    if (!(LOGIN_COOKIES as readonly string[]).includes(name)) continue
    const value = pair.slice(eq + 1).trim()
    if (value) found.set(name, value)
  }
  return [...found].map(([name, value]) => `${name}=${value}`).join('; ')
}

/** B 站扫码状态码转成本应用的状态枚举 */
export function mapQrStatus(code: number | undefined): BilibiliQrStatus {
  if (code === 0) return 'success'
  if (code === 86038) return 'expired'
  if (code === 86090) return 'scanned'
  if (code === 86101) return 'wait'
  throw new ConnectorRequestError('扫码状态无法识别，请重新获取二维码')
}

function setCookiesOf(headers: Headers): string[] {
  const withGetSetCookie = headers as Headers & { getSetCookie?: () => string[] }
  if (typeof withGetSetCookie.getSetCookie === 'function') return withGetSetCookie.getSetCookie()
  const raw = headers.get('set-cookie')
  return raw ? [raw] : []
}

/** 带超时的原始请求，需要读 Set-Cookie，不能直接用 fetchConnectorJson */
async function fetchRaw(url: string): Promise<{ json: unknown; setCookies: string[] }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 12_000)
  try {
    const response = await fetch(url, {
      headers: { 'user-agent': UA, referer: 'https://www.bilibili.com/' },
      signal: controller.signal,
    })
    const text = await response.text()
    let json: unknown = null
    try {
      json = text ? JSON.parse(text) : null
    } catch {
      json = null
    }
    if (!response.ok) throw new ConnectorRequestError(`B 站接口返回 ${response.status}`)
    if (!json || typeof json !== 'object') throw new ConnectorRequestError('B 站接口返回了无法解析的内容')
    return { json, setCookies: setCookiesOf(response.headers) }
  } catch (e) {
    if (e instanceof ConnectorRequestError) throw e
    if (e instanceof Error && e.name === 'AbortError') {
      throw new ConnectorRequestError('连接 B 站超时，请稍后重试')
    }
    throw new ConnectorRequestError('无法连接到 B 站，请检查网络')
  } finally {
    clearTimeout(timer)
  }
}

/** 向 B 站申请登录二维码，url 交给客户端本地渲染，key 绑定当前用户 */
export async function generateBilibiliQrcode(ownerId: string): Promise<BilibiliQrGenerateResult> {
  const { json } = await fetchRaw(GENERATE_URL)
  const payload = json as GeneratePayload
  if (payload.code !== 0 || !payload.data?.url || !payload.data?.qrcode_key) {
    throw new ConnectorRequestError(payload.message || '获取登录二维码失败，请稍后重试')
  }
  pruneSessions()
  const expiresAt = Date.now() + QR_TTL
  qrSessions.set(payload.data.qrcode_key, { ownerId, expiresAt })
  return { url: payload.data.url, qrcodeKey: payload.data.qrcode_key, expiresAt }
}

/** 把登录 Cookie 写进当前用户的 B 站连接器，不存在就新建一个并启用 */
async function saveLoginCookie(db: DB, ownerId: string, cookie: string): Promise<Connector> {
  const rows = await repo.listConnectors(db, ownerId)
  const existing = rows.find((row) => row.type === 'bilibili')
  if (existing) {
    return updateConnector(db, ownerId, existing.id, { secret: { cookie }, enabled: true })
  }
  return createConnector(db, ownerId, {
    type: 'bilibili',
    name: '哔哩哔哩',
    enabled: true,
    secret: { cookie },
  })
}

/** 轮询扫码结果；登录成功后自动写入 Cookie 并返回更新后的连接器 */
export async function pollBilibiliQrcode(
  db: DB,
  ownerId: string,
  qrcodeKey: string,
): Promise<BilibiliQrPollResult> {
  pruneSessions()
  const session = qrSessions.get(qrcodeKey)
  if (!session || session.ownerId !== ownerId) {
    throw err.validation('二维码已失效，请重新获取')
  }
  if (session.expiresAt <= Date.now()) {
    qrSessions.delete(qrcodeKey)
    return { status: 'expired', message: '二维码已过期，请重新获取', connector: null }
  }

  const { json, setCookies } = await fetchRaw(
    `${POLL_URL}?qrcode_key=${encodeURIComponent(qrcodeKey)}`,
  )
  const payload = json as PollPayload
  if (payload.code !== 0) {
    throw new ConnectorRequestError(payload.message || '查询扫码状态失败')
  }

  const status = mapQrStatus(payload.data?.code)
  const message = payload.data?.message || '等待扫码'
  if (status !== 'success') {
    if (status === 'expired') qrSessions.delete(qrcodeKey)
    return { status, message, connector: null }
  }

  const cookie = extractLoginCookie(setCookies)
  if (!cookie) {
    throw new ConnectorRequestError('登录成功但没拿到 Cookie，请重新扫码')
  }
  const connector = await saveLoginCookie(db, ownerId, cookie)
  qrSessions.delete(qrcodeKey)
  return { status: 'success', message: '登录成功', connector }
}

/** 清理扫码会话 */
export function clearQrSessions(): void {
  qrSessions.clear()
}
