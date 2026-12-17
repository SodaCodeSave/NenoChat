import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { ChatMode, ulid } from '@nenochat/shared'
import { all, one, run, type DB } from '../db'
import { withTx } from '../db/tx'
import { findPersona, toChatMode } from '../db/repo/ai'
import { isRoleplayEnabled } from '../db/repo/settings'
import { env } from '../env'
import { encryptSecret } from '../util/crypto'
import { err } from '../util/errors'
import { handleCommand, isOwnerOnly, parseCommand } from './commands'
import { imGate } from './gate'
import { emitMirror, mirrorInbound } from './mirror'
import { forgetPrivateFacts, rememberPrivateFact } from './private-facts'
import { type Incoming, type ImAdapter, type ImKind, napcatEndpoint, numericId, openId, passiveDeadline, weixinBaseUrl,
  weixinBotId, weixinToken, weixinUserId, WEIXIN_DEFAULT_BASE_URL } from './protocol'

export type QqMode = 'websocket' | 'webhook'
export type GroupMode = 'whitelist' | 'blacklist'

export interface Connection {
  id: string
  owner_id: string
  adapter: ImAdapter
  bot_id: string
  qq_mode: QqMode | null
  label: string
  endpoint: string | null
  sandbox: boolean
  secret_enc: string
  enabled: boolean
  revision: number
  persona_id: string | null
  conversation_id: string | null
  owner_selected_conversation_id: string | null
  groups: string[]
  group_mode: GroupMode
  allow_visitors: boolean
  bound_id: string | null
  pairing_hash: string | null
  pairing_expected_id: string | null
  pairing_expires_at: number | null
  pairing_attempts: number
  pairing_issued_at: number | null
  group_pairing_hash: string | null
  group_pairing_expires_at: number | null
  group_pairing_attempts: number
  group_pairing_issued_at: number | null
  status: string
  last_event_at: number | null
  silent: boolean
  model_override: string | null
}

export interface Policy {
  mode: 'isolated' | 'shared'
  public_prompt: string
  revision: number
}

export interface ImEvent {
  id: string
  connection_id: string
  kind: ImKind
  target_id: string
  external_id: string
  sender_id: string
  sender_name: string | null
  persona_id: string | null
  connection_revision: number
  policy_revision: number
  scope: 'owner' | 'isolated' | 'shared' | 'control' | 'proactive'
  conversation_id: string | null
  message_id: string | null
  received_at: number
  expires_at: number
  input: string | null
  reply: string | null
  status: string
  reason: string | null
  delivery_id: string | null
}

function qqWebhook(id: string): string | null {
  try {
    const base = new URL(env.PUBLIC_BASE_URL)
    if (base.protocol === 'https:' && !base.username && !base.password) {
      return new URL('/api/v1/im/qq/' + id, base).href
    }
  } catch {
    // An invalid public URL cannot be used for a callback.
  }
  return null
}

export function connection(db: DB, id: string, lock = false) {
  return one<Connection>(db, 'SELECT * FROM im_connections WHERE id = ?' + (lock ? ' FOR UPDATE' : ''), [id])
}

export function policy(db: DB, personaId: string, lock = false) {
  return one<Policy>(db, 'SELECT * FROM im_persona_policies WHERE persona_id = ?' + (lock ? ' FOR SHARE' : ''), [personaId])
}

export function publicConnection(row: Connection, bridgeEnabled: boolean) {
  return {
    id: row.id,
    label: row.label,
    adapter: row.adapter,
    botId: row.bot_id,
    endpoint: row.endpoint,
    hasSecret: Boolean(row.secret_enc),
    sandbox: row.sandbox,
    enabled: row.enabled,
    status: bridgeEnabled ? row.status : 'disabled',
    lastEventAt: row.last_event_at,
    qqMode: row.qq_mode,
    webhook: row.qq_mode === 'webhook' ? qqWebhook(row.id) : null,
    personaId: row.persona_id,
    conversationId: row.conversation_id,
    selectedConversationId: row.owner_selected_conversation_id ?? row.conversation_id,
    whiteList: row.groups,
    groupMode: row.group_mode,
    allowVisitors: row.allow_visitors,
    boundId: row.bound_id,
  }
}

export async function ownedConnection(db: DB, id: string, ownerId: string, lock = false): Promise<Connection> {
  const row = await one<Connection>(db,
    'SELECT * FROM im_connections WHERE id = ? AND owner_id = ?' + (lock ? ' FOR UPDATE' : ''), [id, ownerId])
  if (!row) throw err.notFound('接入不存在')
  return row
}

export async function deleteConnection(db: DB, id: string, ownerId: string): Promise<void> {
  await withTx(db, async (tx) => {
    await ownedConnection(tx, id, ownerId, true)
    await run(tx, 'DELETE FROM im_connections WHERE id = ? AND owner_id = ?', [id, ownerId])
  })
}

export async function assertPersona(db: DB, ownerId: string, personaId: string): Promise<void> {
  if (!(await one(db, `SELECT id FROM ai_personas WHERE id = ? AND owner_id = ? AND deleted_at IS NULL
        AND is_system = 0`, [personaId, ownerId]))) throw err.notFound('可接入的角色不存在')
}

export async function ownerSession(db: DB, ownerId: string, id: string) {
  return one<{ persona_id: string; conversation_id: string }>(db, `
    SELECT c.id AS conversation_id, c.ai_persona_id AS persona_id
    FROM conversations c JOIN ai_personas p ON p.id = c.ai_persona_id
    JOIN conversation_members m ON m.conversation_id = c.id AND m.user_id = ? AND m.left_at IS NULL
    LEFT JOIN ai_sessions s ON s.conversation_id = c.id
    WHERE c.id = ? AND c.type = 'ai' AND c.ai_owner_user_id = p.owner_id
      AND p.owner_id = m.user_id AND p.deleted_at IS NULL AND p.is_system = 0 AND c.deleted_at IS NULL
      AND (s.persona_id IS NULL OR s.persona_id = p.id)`, [ownerId, id])
}

export const IM_CONNECTION_LIMIT = 5

export async function createConnection(db: DB, ownerId: string, input: {
  label: string
  adapter: ImAdapter
  botId: string
  endpoint?: string
  secret: string
  sandbox: boolean
  qqMode?: QqMode
}) {
  const endpoint = input.adapter === 'onebot11'
    ? napcatEndpoint(input.endpoint ?? '', env.IM_NAPCAT_ENDPOINTS)
    : input.adapter === 'weixin' ? weixinBaseUrl(input.endpoint ?? WEIXIN_DEFAULT_BASE_URL) : null
  if (input.adapter === 'weixin' ? !weixinBotId(input.botId) : !numericId(input.botId)) {
    throw err.validation('机器人 QQ 号或 AppID 必须是数字字符串')
  }
  if (input.adapter === 'onebot11' && !endpoint) {
    throw err.validation('NapCat 地址须为服务器 IM_NAPCAT_ENDPOINTS 中明确允许的内网 WebSocket 地址')
  }
  if (input.adapter === 'weixin' && (!endpoint || !weixinToken(input.secret))) {
    throw err.validation('微信 ClawBot 凭证或服务地址无效')
  }
  if (input.adapter === 'qq' && input.endpoint !== undefined) throw err.validation('QQ 官方机器人无需填写连接地址')
  if (input.adapter !== 'qq' && input.qqMode !== undefined) throw err.validation('QQ 接收方式仅适用于官方机器人')
  const qqMode = input.adapter === 'qq' ? input.qqMode ?? 'websocket' : null

  return withTx(db, async (tx) => {
    if (!(await one(tx, `SELECT id FROM users WHERE id = ? AND status = 'active' AND is_bot = 0 FOR UPDATE`, [ownerId]))) {
      throw err.unauthenticated('账号不可用')
    }
    const total = await one<{ count: number }>(tx, 'SELECT COUNT(*) AS count FROM im_connections WHERE owner_id = ?', [ownerId])
    if ((total?.count ?? 0) >= IM_CONNECTION_LIMIT) throw err.conflict(`每个账号最多配置 ${IM_CONNECTION_LIMIT} 个机器人`)
    const row = await one<Connection>(tx, `
      INSERT INTO im_connections (id, owner_id, adapter, bot_id, label, endpoint, sandbox, secret_enc, qq_mode)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING *`,
    [ulid(), ownerId, input.adapter, input.botId, input.label, endpoint, input.sandbox, encryptSecret(input.secret), qqMode])
    if (!row) throw err.conflict(input.adapter === 'weixin' ? '此微信 ClawBot 已配置' : '此机器人或 NapCat 地址已配置')
    return publicConnection(row, false)
  })
}

export async function updateTransport(db: DB, id: string, ownerId: string, input: {
  enabled?: boolean
  secret?: string
  label?: string
  endpoint?: string
  sandbox?: boolean
  qqMode?: QqMode
}) {
  return withTx(db, async (tx) => {
    const gate = await imGate(tx, 'share')
    const row = await ownedConnection(tx, id, ownerId, true)
    const endpoint = input.endpoint === undefined ? row.endpoint : napcatEndpoint(input.endpoint, env.IM_NAPCAT_ENDPOINTS)
    if (input.endpoint !== undefined && (row.adapter !== 'onebot11' || !endpoint)) {
      throw err.validation('NapCat 地址须为服务器 IM_NAPCAT_ENDPOINTS 中明确允许的内网 WebSocket 地址')
    }
    if (endpoint !== row.endpoint && !input.secret) {
      throw err.validation('更换 NapCat 地址时，请为新地址填写 Token')
    }
    if (row.adapter !== 'qq' && input.qqMode !== undefined) throw err.validation('QQ 接收方式仅适用于官方机器人')
    const qqMode = input.qqMode ?? row.qq_mode
    const enabled = input.enabled ?? row.enabled
    if (input.enabled === true || (enabled && qqMode !== row.qq_mode)) {
      if (!gate.enabled) throw err.conflict('服务器管理员尚未开启外部 IM')
      if (qqMode === 'webhook' && !qqWebhook(row.id)) throw err.validation('请让服务器管理员将 PUBLIC_BASE_URL 配置为公网 HTTPS 地址')
      if (row.adapter === 'onebot11' && !napcatEndpoint(endpoint ?? '', env.IM_NAPCAT_ENDPOINTS)) {
        throw err.validation('NapCat 地址目前不在服务器 IM_NAPCAT_ENDPOINTS 允许列表内')
      }
      if (qqMode === 'websocket' && (!row.conversation_id || !(await ownerSession(tx, ownerId, row.conversation_id)))) {
        throw err.validation('请先选择现有 AI 私聊')
      }
      if (row.adapter === 'weixin' && (!row.conversation_id || !(await ownerSession(tx, ownerId, row.conversation_id)))) {
        throw err.validation('请先选择现有 AI 私聊')
      }
      if (!row.secret_enc && !input.secret) throw err.validation('请先填写机器人凭证')
    }
    const transportChanged = row.enabled !== enabled || endpoint !== row.endpoint || qqMode !== row.qq_mode || Boolean(input.secret)
    const updated = await one<Connection>(tx, `
      UPDATE im_connections SET enabled = ?, secret_enc = COALESCE(?, secret_enc),
        label = COALESCE(?, label), endpoint = ?, sandbox = ?, qq_mode = ?, revision = revision + ?,
        pairing_hash = CASE WHEN ? THEN NULL ELSE pairing_hash END,
        pairing_expected_id = CASE WHEN ? THEN NULL ELSE pairing_expected_id END,
        pairing_expires_at = CASE WHEN ? THEN NULL ELSE pairing_expires_at END,
        last_event_at = CASE WHEN ? THEN NULL ELSE last_event_at END, status = ?
      WHERE id = ? AND owner_id = ? RETURNING *`, [
      enabled, input.secret ? encryptSecret(input.secret) : null, input.label ?? null, endpoint,
      row.adapter === 'qq' ? input.sandbox ?? row.sandbox : row.sandbox, qqMode, transportChanged ? 1 : 0,
      transportChanged, transportChanged, transportChanged, transportChanged,
      transportChanged ? (enabled && gate.enabled ? 'waiting' : 'disabled') : row.status, id, ownerId,
    ])
    return publicConnection(updated!, gate.enabled)
  }).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === '23505') {
      throw err.conflict('此 NapCat 地址已配置')
    }
    throw error
  })
}

export async function updateRouting(db: DB, id: string, ownerId: string, input: {
  personaId: string
  conversationId: string
  whiteList: string[]
  allowVisitors: boolean
  groupMode?: GroupMode
}) {
  return withTx(db, async (tx) => {
    const row = await ownedConnection(tx, id, ownerId, true)
    await assertPersona(tx, ownerId, input.personaId)
    const session = await ownerSession(tx, ownerId, input.conversationId)
    if (session?.persona_id !== input.personaId) throw err.validation('请选择该角色属于你的现有 AI 私聊')
    const idValidator = row.adapter === 'onebot11' ? numericId : row.adapter === 'weixin' ? weixinUserId : openId
    if (!input.whiteList.every(idValidator)) throw err.validation('群白名单中的 ID 格式有误')
    if (row.adapter === 'weixin' && input.whiteList.length) throw err.validation('微信 ClawBot 仅支持私聊，不支持群白名单')
    const updated = await one<Connection>(tx, `
      UPDATE im_connections SET persona_id = ?, conversation_id = ?, owner_selected_conversation_id = NULL,
        groups = ?, group_mode = ?, allow_visitors = ?, revision = revision + 1,
        pairing_hash = NULL, pairing_expected_id = NULL, pairing_expires_at = NULL,
        group_pairing_hash = NULL, group_pairing_expires_at = NULL
      WHERE id = ? RETURNING *`,
      [input.personaId, input.conversationId, [...new Set(input.whiteList)], input.groupMode ?? row.group_mode,
        input.allowVisitors, id])
    return publicConnection(updated!, (await imGate(tx)).enabled)
  })
}

const hashPairing = (code: string) => createHash('sha256').update(code).digest('hex')

export async function issuePairing(db: DB, id: string, ownerId: string, input: {
  qq?: string
  openid?: string
  replaceBoundId?: string
}) {
  return withTx(db, async (tx) => {
    const gate = await imGate(tx, 'share')
    const row = await ownedConnection(tx, id, ownerId, true)
    if (!gate.enabled || !row.enabled) throw err.conflict('请先启用服务器外部 IM 和此机器人')
    if (row.adapter === 'weixin') throw err.validation('微信 ClawBot 仅限本人使用，无需配对，开启连接后直接私聊即可')
    if (!row.conversation_id || !(await ownerSession(tx, ownerId, row.conversation_id))) {
      throw err.validation('请先选择现有 AI 私聊')
    }
    if (row.bound_id !== (input.replaceBoundId ?? null)) throw err.conflict('绑定已存在或已变更，请刷新设置')
    if (row.adapter === 'onebot11' && (!numericId(input.qq) || input.qq === row.bot_id || input.openid !== undefined)) {
      throw err.validation('请填写你本人的 QQ 数字账号')
    }
    if (row.adapter === 'qq' && (input.qq !== undefined || (input.openid !== undefined && !openId(input.openid)))) {
      throw err.validation('请填写此机器人的私聊用户 OpenID，或留空进行配对识别')
    }
    const expectedId = row.adapter === 'onebot11' ? input.qq : input.openid
    const now = Date.now()
    if (row.pairing_issued_at && now - row.pairing_issued_at < 10_000) throw err.rateLimited('请稍后再申请配对码')
    const code = randomBytes(12).toString('hex')
    const expiresAt = now + 5 * 60_000
    await run(tx, `
      UPDATE im_connections SET pairing_hash = ?, pairing_expected_id = ?, pairing_expires_at = ?,
        pairing_attempts = 0, pairing_issued_at = ?, bound_id = NULL,
        owner_selected_conversation_id = CASE WHEN bound_id IS NOT NULL THEN NULL ELSE owner_selected_conversation_id END,
        revision = revision + CASE WHEN bound_id IS NOT NULL THEN 1 ELSE 0 END WHERE id = ?`,
    [hashPairing(code), expectedId ?? null, expiresAt, now, id])
    return { command: '/绑定 ' + code, expiresAt }
  })
}

export async function clearPairing(db: DB, id: string, ownerId: string) {
  await withTx(db, async (tx) => {
    await ownedConnection(tx, id, ownerId, true)
    await run(tx, `
      UPDATE im_connections SET bound_id = NULL, pairing_hash = NULL, pairing_expected_id = NULL,
        pairing_expires_at = NULL, owner_selected_conversation_id = NULL, revision = revision + 1 WHERE id = ?`, [id])
  })
}

export async function issueGroupPairing(db: DB, id: string, ownerId: string) {
  return withTx(db, async (tx) => {
    const gate = await imGate(tx, 'share')
    const row = await ownedConnection(tx, id, ownerId, true)
    if (!gate.enabled || !row.enabled) throw err.conflict('请先启用服务器外部 IM 和此机器人')
    if (row.adapter === 'weixin') throw err.validation('微信 ClawBot 仅限私聊，不支持群配对')
    if (!row.persona_id || !row.conversation_id) throw err.validation('请先保存角色与 AI 私聊')
    const now = Date.now()
    if (row.group_pairing_issued_at && now - row.group_pairing_issued_at < 10_000) {
      throw err.rateLimited('请稍后再申请群配对码')
    }
    const code = randomBytes(12).toString('hex')
    const expiresAt = now + 5 * 60_000
    await run(tx, `UPDATE im_connections SET group_pairing_hash = ?, group_pairing_expires_at = ?,
      group_pairing_attempts = 0, group_pairing_issued_at = ? WHERE id = ?`,
    [hashPairing(code), expiresAt, now, id])
    return { command: '/绑定群 ' + code, expiresAt }
  })
}

export async function clearGroupPairing(db: DB, id: string, ownerId: string) {
  await withTx(db, async (tx) => {
    await ownedConnection(tx, id, ownerId, true)
    await run(tx, `UPDATE im_connections SET group_pairing_hash = NULL, group_pairing_expires_at = NULL,
      group_pairing_issued_at = NULL WHERE id = ?`, [id])
  })
}

async function consumeGroupPairing(db: DB, row: Connection, event: Incoming, receivedAt: number): Promise<string | null> {
  if (event.kind !== 'group' || !row.group_pairing_hash || !row.group_pairing_expires_at
      || receivedAt >= row.group_pairing_expires_at || event.occurredAt < (row.group_pairing_issued_at ?? 0) - 1000
      || row.group_pairing_attempts >= 5) return null
  const code = /^\/绑定群\s+([0-9a-f]{24})$/.exec(event.content)?.[1]
  // One wrong attempt in any group burns one of the five tries, same as owner pairing.
  if (!code || !timingSafeEqual(Buffer.from(hashPairing(code), 'hex'), Buffer.from(row.group_pairing_hash, 'hex'))) {
    await run(db, 'UPDATE im_connections SET group_pairing_attempts = group_pairing_attempts + 1 WHERE id = ?', [row.id])
    return null
  }
  const listed = row.groups.includes(event.targetId)
  await run(db, `UPDATE im_connections SET groups = CASE WHEN ? THEN groups ELSE array_append(groups, ?) END,
    group_pairing_hash = NULL, group_pairing_expires_at = NULL WHERE id = ?`,
  [listed, event.targetId, row.id])
  return listed
    ? '本群已在名单中，配对码已失效。'
    : `群绑定成功，已将本群加入${row.group_mode === 'blacklist' ? '黑名单' : '白名单'}。配对码已失效。`
}

async function consumePairing(db: DB, row: Connection, event: Incoming, receivedAt: number): Promise<string | null> {
  if (event.kind !== 'private' || row.bound_id || !row.pairing_hash || !row.pairing_expires_at
      || receivedAt >= row.pairing_expires_at || event.occurredAt < (row.pairing_issued_at ?? 0) - 1000
      || row.pairing_attempts >= 5 || (row.pairing_expected_id && row.pairing_expected_id !== event.senderId)) return null
  const code = /^\/绑定\s+([0-9a-f]{24})$/.exec(event.content)?.[1]
  // The connection row is locked for the entire insert and single-use consumption.
  if (!code || !timingSafeEqual(Buffer.from(hashPairing(code), 'hex'), Buffer.from(row.pairing_hash, 'hex'))) {
    await run(db, 'UPDATE im_connections SET pairing_attempts = pairing_attempts + 1 WHERE id = ?', [row.id])
    return null
  }
  if (!row.conversation_id || !(await ownerSession(db, row.owner_id, row.conversation_id))) return null
  await run(db, `UPDATE im_connections SET bound_id = ?, pairing_hash = NULL, pairing_expected_id = NULL,
    pairing_expires_at = NULL WHERE id = ?`, [event.senderId, row.id])
  return '配对成功。之后发给我的私聊会继续你选定的 NenoChat 会话。'
}

async function selectSession(db: DB, row: Connection, name: string) {
  const candidates = await all<{ id: string }>(db, `
    SELECT c.id FROM conversations c JOIN ai_personas p ON p.id = c.ai_persona_id
    JOIN conversation_members m ON m.conversation_id = c.id AND m.user_id = ? AND m.left_at IS NULL
    WHERE c.type = 'ai' AND c.ai_owner_user_id = m.user_id AND c.deleted_at IS NULL
      AND p.owner_id = m.user_id AND p.deleted_at IS NULL AND p.is_system = 0
      AND (c.id = ? OR p.name = ?) ORDER BY CASE WHEN c.id = ? THEN 0 ELSE 1 END, c.updated_at DESC, c.id LIMIT 1`,
    [row.owner_id, name, name, name])
  const target = candidates[0] && await ownerSession(db, row.owner_id, candidates[0].id)
  if (!target) return '找不到可用的角色私聊。请先在 NenoChat 打开该角色的会话。'
  await run(db, 'UPDATE im_connections SET owner_selected_conversation_id = ? WHERE id = ?', [target.conversation_id, row.id])
  return '已切换到所选的 NenoChat 私聊。'
}

/** Only the built-in transport calls this after authenticating the bot. */
export async function enqueue(db: DB, authenticated: Connection, incoming: Incoming, gateRevision: number) {
  const receivedAt = Date.now()
  const expiresAt = passiveDeadline(authenticated.adapter, incoming, receivedAt)
  let mirror: Awaited<ReturnType<typeof mirrorInbound>> = undefined
  const accepted = await withTx(db, async (tx) => {
    const gate = await imGate(tx, 'share')
    if (!gate.enabled || gate.revision !== gateRevision) return 'closed' as const
    const row = await connection(tx, authenticated.id, true)
    if (!row?.enabled || row.revision !== authenticated.revision) return 'closed' as const
    if (!(await one(tx, "SELECT id FROM users WHERE id = ? AND status = 'active'", [row.owner_id]))) return 'closed' as const
    await run(tx, "UPDATE im_connections SET status = 'connected', last_event_at = ? WHERE id = ?", [receivedAt, row.id])
    const groupPairing = /^\/绑定群(?:\s|$)/.test(incoming.content)
    const pairing = /^\/绑定(?:\s|$)/.test(incoming.content)
    const selection = /^\/角色(?:\s|$)/.test(incoming.content)
    const proposal = /^\/共享(?:\s|$)/.test(incoming.content)
    const memoryCommand = /^\/(记住|忘记)(?:\s|$)/.exec(incoming.content)?.[1]
    const builtin = parseCommand(incoming.content)
    if (incoming.kind === 'group' && !groupPairing) {
      const listed = row.groups.includes(incoming.targetId)
      if (row.group_mode === 'whitelist' ? !listed : listed) return false
    }
    if (incoming.occurredAt < receivedAt - 24 * 60 * 60_000) return false
    const weixin = row.adapter === 'weixin'
    const owner = incoming.kind === 'private' && (weixin || Boolean(row.bound_id && row.bound_id === incoming.senderId))
    if (weixin && owner && row.bound_id !== incoming.senderId) {
      await run(tx, `UPDATE im_connections SET bound_id = ?, pairing_hash = NULL, pairing_expected_id = NULL,
        pairing_expires_at = NULL WHERE id = ?`, [incoming.senderId, row.id])
      row.bound_id = incoming.senderId
    }
    const control = groupPairing || pairing || selection || proposal || Boolean(memoryCommand) || Boolean(builtin)
    if (!control && incoming.kind === 'private' && !owner && !row.allow_visitors) return false

    const ownerConversation = row.owner_selected_conversation_id ?? row.conversation_id
    const session = owner && ownerConversation ? await ownerSession(tx, row.owner_id, ownerConversation) : null
    const personaId = owner ? session?.persona_id ?? null : row.persona_id
    const currentPolicy = !owner && personaId ? await policy(tx, personaId, true) : undefined
    const scope = control ? 'control' : owner ? 'owner' : currentPolicy?.mode ?? 'isolated'
    // Bounded pending work prevents a public account from growing the live queue indefinitely.
    const pending = await one<{ count: number }>(tx, `
      SELECT COUNT(*) FROM im_events WHERE connection_id = ? AND status IN ('pending', 'generating', 'ready', 'sending')`, [row.id])
    if ((pending?.count ?? 0) >= 100) throw err.rateLimited('IM 接收队列已满')
    const id = ulid()
    const inserted = await one<ImEvent>(tx, `
      INSERT INTO im_events (id, connection_id, kind, target_id, external_id, sender_id, sender_name,
        persona_id, connection_revision, policy_revision, scope, conversation_id, received_at, expires_at, input, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING *`,
    [id, row.id, incoming.kind, incoming.targetId, incoming.externalId, incoming.senderId, incoming.senderName,
      personaId, row.revision, currentPolicy?.revision ?? 0, scope, session?.conversation_id ?? null,
      receivedAt, expiresAt, control ? null : incoming.content, control ? 'ignored' : 'pending'])
    if (!inserted) return false
    if (!control) {
      mirror = await mirrorInbound(tx, row, inserted)
      return true
    }
    if (expiresAt <= receivedAt) return true

    let reply: string | null = null
    if (groupPairing) reply = await consumeGroupPairing(tx, row, incoming, receivedAt)
    else if (pairing) reply = await consumePairing(tx, row, incoming, receivedAt)
    else if (builtin && (!isOwnerOnly(builtin.name) || owner)) {
      reply = await handleCommand(tx, row, builtin, { session, receivedAt })
    }
    else if (selection && owner) reply = await selectSession(tx, row, incoming.content.slice('/角色'.length).trim())
    else if (memoryCommand && !owner && personaId && (incoming.kind === 'group' || row.allow_visitors)) {
      const persona = await findPersona(tx, personaId)
      if (!persona || persona.owner_id !== row.owner_id || persona.is_system === 1) return true
      const privateScope = { ...inserted, persona_id: persona.id }
      const content = incoming.content.slice(memoryCommand.length + 1).trim()
      if (memoryCommand === '忘记') {
        reply = await forgetPrivateFacts(tx, privateScope, incoming.senderId, content)
      } else {
        const roleplayEnabled = await isRoleplayEnabled(tx, row.owner_id)
        const assistant = persona.is_assistant === 1
        const guestRoleplay = incoming.kind === 'private' && !assistant && toChatMode(persona.default_chat_mode) === ChatMode.Roleplay
        const roleAvailable = roleplayEnabled ? !assistant : assistant
        if (currentPolicy?.mode === 'shared' || !roleAvailable || guestRoleplay) {
          reply = '仅能在各自记忆的日常对话中保存独立记忆。'
        } else {
          reply = await rememberPrivateFact(tx, privateScope, id, incoming.senderId, content)
        }
      }
    }
    else if (proposal && !owner && personaId && currentPolicy?.mode === 'shared'
        && (incoming.kind === 'group' || row.allow_visitors)) {
      const content = incoming.content.slice('/共享'.length).trim()
      if (content && content.length <= 500) {
        const count = await one<{ count: number }>(tx, `
          SELECT COUNT(*) FROM im_shared_proposals WHERE persona_id = ? AND reviewed_at IS NULL`, [personaId])
        if ((count?.count ?? 0) < 30) {
          await run(tx, `INSERT INTO im_shared_proposals (id, persona_id, connection_id, sender_id, content, created_at)
            VALUES (?, ?, ?, ?, ?, ?)`, [id, personaId, row.id, incoming.senderId, content, receivedAt])
          reply = '共享提议已提交，主人审核后才会向其他访客公开。'
        }
      }
    }
    if (reply) await run(tx, "UPDATE im_events SET reply = ?, status = 'ready' WHERE id = ?", [reply, id])
    return true
  })
  void emitMirror(db, mirror)
  return accepted
}
