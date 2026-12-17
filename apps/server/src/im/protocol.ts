import { createPrivateKey, createPublicKey, randomBytes, sign, verify } from 'node:crypto'
import { isIPv4 } from 'node:net'
import { APP_VERSION } from '../version'

export type ImAdapter = 'onebot11' | 'qq' | 'weixin'
export type ImKind = 'private' | 'group'

export const WEIXIN_DEFAULT_BASE_URL = 'https://ilinkai.weixin.qq.com'
export const WEIXIN_CLIENT_VERSION = '2.4.10'
export const WEIXIN_APP_CLIENT_VERSION = String((2 << 16) | (4 << 8) | 10)

export interface Incoming {
  kind: ImKind
  targetId: string
  senderId: string
  senderName: string | null
  externalId: string
  content: string
  occurredAt: number
}

export const numericId = (value: unknown): value is string =>
  typeof value === 'string' && /^[1-9][0-9]{0,19}$/.test(value)
export const oneBotMessageId = (value: unknown): value is string =>
  typeof value === 'string' && /^(?:0|-?[1-9][0-9]{0,19})$/.test(value)

export const openId = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value)

export const weixinIdentity = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_.@-]{1,128}$/.test(value)
export const weixinBotId = weixinIdentity
export const weixinUserId = weixinIdentity
export const weixinToken = (value: unknown): value is string =>
  typeof value === 'string' && /^[!-~]{8,1024}$/.test(value)

export function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

/** Node 22+ exposes the original primitive lexeme before a large integer is rounded. */
export function parseOneBot(raw: string): Record<string, unknown> {
  return object(JSON.parse(raw, (
    key: string,
    value: unknown,
    context?: { source?: string },
  ) => {
    if (typeof value !== 'number' || !['user_id', 'self_id', 'group_id', 'message_id', 'qq'].includes(key)) return value
    const validId = key === 'message_id' ? oneBotMessageId : numericId
    if (context?.source && validId(context.source)) return context.source
    return Number.isSafeInteger(value) && !context?.source ? String(value) : undefined
  }))
}

function senderName(value: unknown): string | null {
  if (typeof value !== 'string') return null
  return value.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 80) || null
}

function cleanText(text: string): string {
  return text.replace(/\u0000/g, '').trim().slice(0, 4000)
}

export function oneBotMessage(frame: Record<string, unknown>, botId: string): Incoming | null {
  if (frame.self_id !== botId || frame.post_type !== 'message' || frame.user_id === botId) return null
  if (frame.message_type !== 'private' && frame.message_type !== 'group') return null
  const kind = frame.message_type
  if (kind === 'private' && frame.sub_type === 'group') return null
  const senderId = frame.user_id
  const externalId = frame.message_id
  const targetId = kind === 'group' ? frame.group_id : senderId
  if (!numericId(senderId) || !oneBotMessageId(externalId) || !numericId(targetId) || !Array.isArray(frame.message)) return null
  const segments = frame.message.map(object)
  if (kind === 'group' && !segments.some((segment) => segment.type === 'at' && object(segment.data).qq === botId)) return null
  const content = cleanText(segments.map((segment) => {
    const text = object(segment.data).text
    return segment.type === 'text' && typeof text === 'string' ? text : ''
  }).join(''))
  if (!content || typeof frame.time !== 'number' || !Number.isSafeInteger(frame.time)) return null
  const sender = object(frame.sender)
  return { kind, senderId, targetId, externalId, senderName: senderName(sender.card) ?? senderName(sender.nickname), content, occurredAt: frame.time * 1000 }
}

export function qqMessage(frame: Record<string, unknown>): Incoming | null {
  if (frame.op !== 0 || (frame.t !== 'C2C_MESSAGE_CREATE' && frame.t !== 'GROUP_AT_MESSAGE_CREATE')) return null
  const kind = frame.t === 'C2C_MESSAGE_CREATE' ? 'private' : 'group'
  const data = object(frame.d)
  const author = object(data.author)
  const senderId = kind === 'group' ? author.member_openid : author.user_openid
  const targetId = kind === 'group' ? data.group_openid : senderId
  const externalId = data.id
  if (author.bot === true || !openId(senderId) || !openId(targetId)) return null
  if (typeof externalId !== 'string' || !externalId || externalId.length > 256 || /\p{Cc}/u.test(externalId)) return null
  if (typeof data.content !== 'string' || typeof data.timestamp !== 'string') return null
  const content = cleanText(data.content)
  const occurredAt = Date.parse(data.timestamp)
  return content && Number.isFinite(occurredAt)
    ? { kind, senderId, targetId, externalId, senderName: senderName(author.username), content, occurredAt }
    : null
}

const ed25519Pkcs8 = Buffer.from('302e020100300506032b657004220420', 'hex')

export function qqSigningKey(secret: string) {
  const bytes = Buffer.from(secret)
  if (!bytes.length) throw new Error('missing QQ secret')
  const seed = Buffer.alloc(32)
  for (let i = 0; i < seed.length; i++) seed[i] = bytes[i % bytes.length]!
  return createPrivateKey({ key: Buffer.concat([ed25519Pkcs8, seed]), format: 'der', type: 'pkcs8' })
}

export function qqHandshake(secret: string, data: unknown) {
  const { plain_token, event_ts } = object(data)
  if (typeof plain_token !== 'string' || !/^[A-Za-z0-9_-]{1,256}$/.test(plain_token)) return null
  if (typeof event_ts !== 'string' || !/^[0-9]{10}$/.test(event_ts)) return null
  return { plain_token, signature: sign(null, Buffer.from(event_ts + plain_token), qqSigningKey(secret)).toString('hex') }
}

export function verifyQq(secret: string, raw: Buffer, timestamp: unknown, signature: unknown, now: number): boolean {
  if (typeof timestamp !== 'string' || !/^[0-9]{10}$/.test(timestamp)) return false
  if (typeof signature !== 'string' || !/^[a-f0-9]{128}$/i.test(signature)) return false
  if (Math.abs(now - Number(timestamp) * 1000) > 5 * 60_000) return false
  return verify(null, Buffer.concat([Buffer.from(timestamp), raw]), createPublicKey(qqSigningKey(secret)), Buffer.from(signature, 'hex'))
}

export function napcatEndpoint(raw: string, allowed: string): string | null {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (!['ws:', 'wss:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null
  if (!isIPv4(url.hostname)) return null
  const [first, second] = url.hostname.split('.').map(Number)
  const privateIp = first === 127 || first === 10 || (first === 192 && second === 168)
    || (first === 172 && second! >= 16 && second! <= 31)
  if (!privateIp || !allowed.split(',').map((item) => item.trim()).includes(url.href)) return null
  return url.href
}

export function weixinBaseUrl(raw: string): string | null {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash) return null
  if (!/(^|\.)weixin\.qq\.com$/.test(url.hostname.toLowerCase())) return null
  const base = url.origin + (url.pathname === '/' ? '' : url.pathname.replace(/\/+$/, ''))
  return base.length <= 300 ? base : null
}

export function parseWeixinJson(raw: string): Record<string, unknown> {
  return object(JSON.parse(raw, (
    key: string,
    value: unknown,
    context?: { source?: string },
  ) => {
    if (typeof value !== 'number' || !['message_id', 'msg_id', 'svr_id'].includes(key)) return value
    if (context?.source && /^-?\d+$/.test(context.source)) return context.source
    return Number.isSafeInteger(value) && !context?.source ? String(value) : undefined
  }))
}

export function weixinHeaders(token?: string): Record<string, string> {
  const uin = randomBytes(4).readUInt32BE(0)
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    AuthorizationType: 'ilink_bot_token',
    'X-WECHAT-UIN': Buffer.from(String(uin), 'utf8').toString('base64'),
    'iLink-App-Id': 'bot',
    'iLink-App-ClientVersion': WEIXIN_APP_CLIENT_VERSION,
  }
  if (token) headers.Authorization = `Bearer ${token}`
  return headers
}

export function weixinBaseInfo() {
  const version = String(APP_VERSION).replace(/[^A-Za-z0-9_.+-]/g, '-').slice(0, 32) || '0.0.0'
  return { channel_version: WEIXIN_CLIENT_VERSION, bot_agent: `NenoChat/${version}` }
}

export function weixinContextToken(frame: Record<string, unknown>): string | null {
  const token = frame.context_token
  return typeof token === 'string' && /^[!-~]{1,4096}$/.test(token) ? token : null
}

export function weixinMessage(frame: Record<string, unknown>, botId: string, receivedAt: number): Incoming | null {
  if (frame.message_type !== 1 || frame.delete_time_ms) return null
  const senderId = frame.from_user_id
  if (!weixinIdentity(senderId) || senderId === botId) return null
  const items = Array.isArray(frame.item_list) ? frame.item_list.map(object) : []
  const textItem = items.find((item) => item.type === 1 && typeof object(item.text_item).text === 'string')
  const content = cleanText(typeof object(textItem?.text_item).text === 'string' ? String(object(textItem?.text_item).text) : '')
  if (!content) return null
  const itemId = items.map((item) => item.msg_id).find((value) => typeof value === 'string' && value.length > 0)
  const externalId = [frame.message_id, itemId, frame.client_id].find((value): value is string =>
    typeof value === 'string' && value.length > 0 && value.length <= 256 && !/\p{Cc}/u.test(value))
  if (!externalId) return null
  const time = frame.create_time_ms
  const occurredAt = typeof time === 'number' && Number.isFinite(time) && time > 0 ? time : receivedAt
  return { kind: 'private', senderId, targetId: senderId, externalId, senderName: null, content, occurredAt }
}

export function passiveDeadline(adapter: ImAdapter, event: Incoming, receivedAt: number): number {
  const window = adapter === 'onebot11' ? 120_000 : event.kind === 'private' ? 60 * 60_000 : 5 * 60_000
  // A future-dated provider clock must not extend the passive reply window.
  return Math.min(event.occurredAt, receivedAt) + window
}
