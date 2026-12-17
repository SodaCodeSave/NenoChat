import { ConversationType, Permission, Role, estimateTokens, imPlatformName, type ImMessageSource } from '@nenochat/shared'
import { one, run, type DB } from '../db'
import * as ai from '../db/repo/ai'
import * as conversations from '../db/repo/conversations'
import * as members from '../db/repo/members'
import * as messages from '../db/repo/messages'
import { writeChange } from '../services/change-log'
import { emitConversationUpdated, emitMessageCreated } from '../ws/emitter'
import type { Connection, ImEvent } from './store'

export function source(row: Connection, event: ImEvent, direction: ImMessageSource['direction'], status: ImMessageSource['status']): ImMessageSource {
  return {
    adapter: row.adapter, connectionId: row.id, kind: event.kind, targetId: event.target_id,
    senderId: direction === 'inbound' ? event.sender_id : row.bot_id,
    senderName: direction === 'inbound' ? event.sender_name : null,
    externalId: event.external_id, direction, status,
  }
}

export async function insertMessage(db: DB, row: Connection, event: ImEvent, conversationId: string, direction: ImMessageSource['direction']) {
  const inbound = direction === 'inbound'
  const content = inbound ? event.input! : event.reply!
  const seq = await conversations.nextSeq(db, conversationId)
  const record = await messages.insert(db, {
    conversationId, senderType: inbound ? 'user' : 'ai', type: 'text', content,
    senderId: inbound && event.scope === 'owner' ? row.owner_id : null,
    seq, createdAt: Date.now(),
    meta: { im: { ...source(row, event, direction, inbound ? 'pending' : 'sent'), deliveryId: event.delivery_id } },
  })
  const message = messages.mapMessage(record)
  await conversations.touchLastMessage(db, conversationId, message.id, message.createdAt)
  await writeChange(db, { entity: 'message', entityId: message.id, op: 'upsert', conversationId, payload: message, actorId: row.owner_id })
  if (event.scope === 'owner') await ai.bumpSessionProgress(db, conversationId, 1, estimateTokens(content))
  return message
}

export async function mirrorInbound(tx: DB, row: Connection, event: ImEvent) {
  if (event.message_id || !event.input || (event.scope !== 'owner' && event.kind !== 'group')) return
  if (event.scope === 'owner' && !event.conversation_id) return
  let conversationId = event.conversation_id
  let created: Awaited<ReturnType<typeof conversations.create>> | undefined
  let member: Awaited<ReturnType<typeof members.upsert>> | undefined
  if (event.kind === 'group') {
    const mirror = await one<{ conversation_id: string }>(tx,
      'SELECT conversation_id FROM im_group_mirrors WHERE connection_id = ? AND target_id = ?', [row.id, event.target_id])
    conversationId = mirror?.conversation_id ?? null
    if (!conversationId) {
      created = await conversations.create(tx, { type: ConversationType.Group, ownerId: row.owner_id,
        name: `${imPlatformName(row.adapter)} 群 ${event.target_id} · ${row.label}` })
      conversationId = created.id
      // A private read-only mirror. No bot members means the native group scheduler never selects it.
      await members.upsert(tx, { conversationId, userId: row.owner_id, role: Role.Member })
      member = await members.update(tx, conversationId, row.owner_id, { deny: Permission.SEND_MESSAGE | Permission.ATTACH })
      await run(tx, 'INSERT INTO im_group_mirrors (connection_id, target_id, conversation_id) VALUES (?, ?, ?)',
        [row.id, event.target_id, conversationId])
      await writeChange(tx, { entity: 'conversation', entityId: conversationId, op: 'upsert',
        conversationId, payload: conversations.mapConversation(created), actorId: row.owner_id })
      await writeChange(tx, { entity: 'member', entityId: row.owner_id, op: 'upsert',
        conversationId, payload: members.mapMember(member), actorId: row.owner_id })
    }
  }
  const message = await insertMessage(tx, row, event, conversationId!, 'inbound')
  await run(tx, 'UPDATE im_events SET conversation_id = ?, message_id = ?, input = ? WHERE id = ?',
    [conversationId, message.id, event.scope === 'owner' ? null : event.input, event.id])
  return { message, created, member }
}

export async function emitMirror(db: DB, saved: Awaited<ReturnType<typeof mirrorInbound>>) {
  if (!saved) return
  if (saved.created && saved.member) {
    await emitConversationUpdated(db, conversations.mapConversation(saved.created), members.mapMember(saved.member)).catch(() => undefined)
  }
  await emitMessageCreated(db, saved.message, null).catch(() => undefined)
}
