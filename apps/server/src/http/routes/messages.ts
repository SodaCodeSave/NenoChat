import type { FastifyInstance } from 'fastify'
import {
  type AttachmentRef,
  type ConversationAttachmentPage,
  EditMessageSchema,
  ForwardMessagesSchema,
  MarkReadSchema,
  MessagePageQuerySchema,
  PinMessageSchema,
  SendMessageSchema,
} from '@nenochat/shared'
import { z } from 'zod'
import { getDb } from '../../db'
import { parse } from '../plugins/validate'
import { requireUserId } from '../plugins/auth'
import * as messageService from '../../services/message-service'
import * as dataCleanupService from '../../services/data-cleanup-service'
import * as voiceService from '../../services/voice-service'
import * as agentService from '../../services/agent-service'
import { scheduleGroupResponse } from '../../services/group-ai-service'
import * as messagesRepo from '../../db/repo/messages'
import * as readCursorsRepo from '../../db/repo/read-cursors'
import { assertMember } from '../../services/permission-service'

function deviceIdOf(request: { headers: Record<string, unknown> }): string | undefined {
  const value = request.headers['x-device-id']
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

export async function messageRoutes(app: FastifyInstance): Promise<void> {
  const db = getDb()

  /** 清空当前账号服务端全部聊天记录 */
  app.delete('/me/messages', async (request) => {
    const userId = await requireUserId(request)
    await dataCleanupService.deleteAllChatHistory(db, userId)
    return { ok: true }
  })

  app.get<{ Params: { id: string } }>('/conversations/:id/messages', async (request) => {
    const userId = await requireUserId(request)
    const query = parse(MessagePageQuerySchema, request.query)

    return await messageService.listPage(db, {
      conversationId: request.params.id,
      userId,
      before: query.before ?? null,
      after: query.after ?? null,
      limit: query.limit,
    })
  })

  app.get<{ Params: { id: string; messageId: string } }>(
    '/conversations/:id/messages/around/:messageId',
    async (request) => {
      const userId = await requireUserId(request)
      return await messageService.around(db, {
        conversationId: request.params.id,
        userId,
        messageId: request.params.messageId,
      })
    },
  )

  app.get<{ Params: { id: string } }>('/conversations/:id/attachments', async (request): Promise<ConversationAttachmentPage> => {
    const userId = await requireUserId(request)
    const { before, limit } = parse(z.object({
      before: z.coerce.number().int().positive().optional(),
      limit: z.coerce.number().int().min(1).max(50).default(25),
    }), request.query)
    await assertMember(db, request.params.id, userId)
    const rows = await messagesRepo.pageAttachments(db, request.params.id, userId, before, limit + 1)
    const page = rows.slice(0, limit)
    return {
      groups: page.flatMap((row) => {
        const items: unknown = row.meta ? (JSON.parse(row.meta) as { attachments?: unknown }).attachments : null
        const attachments = (Array.isArray(items) ? items : [])
          .filter((item): item is AttachmentRef =>
            (item?.kind === 'image' || item?.kind === 'file') &&
            typeof item.id === 'string' && typeof item.url === 'string' && typeof item.filename === 'string',
          )
          .map(({ id, kind, filename, mime, size, url, thumbUrl }) => ({ id, kind, filename, mime, size, url, thumbUrl }))
        return attachments.length > 0 ? [{ messageId: row.id, createdAt: row.created_at, attachments }] : []
      }),
      nextBefore: rows.length > limit ? page.at(-1)!.seq : null,
    }
  })

  app.post('/messages', async (request) => {
    const userId = await requireUserId(request)
    const input = parse(SendMessageSchema, request.body)
    await agentService.assertAgentConversationAvailable(db, input.conversationId)

    // 语音消息落库前先转写：识别结果写进正文，历史与 AI 上下文都能直接读到
    let content = input.content
    if (input.type === 'voice' && !content.trim()) {
      const transcript = await voiceService.transcribeVoiceMessage(
        db,
        userId,
        input.meta?.attachments,
      )
      if (transcript) content = transcript
    }

    const result = await messageService.send(db, {
      conversationId: input.conversationId,
      senderId: userId,
      clientNonce: input.clientNonce,
      type: input.type,
      content,
      meta: input.meta ?? null,
      replyToId: input.replyToId ?? null,
      deviceId: deviceIdOf(request),
    })

    // 群聊里的 AI 成员按自己的规则与心情决定是否接话，不阻塞这次发送
    if (!result.duplicated && input.type === 'text') {
      void scheduleGroupResponse(db, {
        conversationId: input.conversationId,
        messageId: result.message.id,
        senderId: userId,
        content: result.message.content,
        mentions: result.message.meta?.mentions,
        mentionAll: result.message.meta?.mentionAll,
      })
    }

    return result
  })

  /**
   * 按幂等键回查自己发过的消息。
   * 客户端请求超时或连接中途断开时，回执可能已经丢失；靠它判断这条消息到底进没进库，
   * 避免「其实发出去了，界面却报发送失败」。
   */
  app.get<{ Params: { id: string; nonce: string } }>(
    '/conversations/:id/messages/by-nonce/:nonce',
    async (request) => {
      const userId = await requireUserId(request)
      await assertMember(db, request.params.id, userId)
      const row = await messagesRepo.findByNonceInConversation(db, request.params.id, request.params.nonce)
      // 只认自己发的：别人的 nonce 查了也不回，免得成为读他人消息的旁路
      return { message: row && row.sender_id === userId ? messagesRepo.mapMessage(row) : null }
    },
  )

  app.post<{ Params: { id: string } }>('/conversations/:id/messages/delete', async (request) => {
    const userId = await requireUserId(request)
    const input = parse(z.object({ messageIds: z.array(z.string().min(1)).min(1).max(500) }), request.body)
    await messageService.deleteForUser(db, { conversationId: request.params.id, userId, messageIds: input.messageIds })
    return { ok: true }
  })

  app.post('/messages/forward', async (request) => {
    const userId = await requireUserId(request)
    const input = parse(ForwardMessagesSchema, request.body)
    return await messageService.forward(db, {
      userId,
      messageIds: input.messageIds,
      targetConversationIds: input.targetConversationIds,
      deviceId: deviceIdOf(request),
    })
  })

  app.patch<{ Params: { id: string } }>('/messages/:id', async (request) => {
    const userId = await requireUserId(request)
    const input = parse(EditMessageSchema, request.body)
    return {
      message: await messageService.edit(db, {
        messageId: request.params.id,
        userId,
        content: input.content,
        deviceId: deviceIdOf(request),
      }),
    }
  })

  app.delete<{ Params: { id: string } }>('/messages/:id', async (request) => {
    const userId = await requireUserId(request)
    return { message: await messageService.recall(db, { messageId: request.params.id, userId }) }
  })

  app.post<{ Params: { id: string } }>('/messages/:id/pin', async (request) => {
    const userId = await requireUserId(request)
    const input = parse(PinMessageSchema, request.body)
    return { message: await messageService.pin(db, { messageId: request.params.id, userId, pinned: input.pinned }) }
  })

  /** 同一槽位的候选回复：重生成留下了旧版本，客户端据此显示 N/M 并左右切 */
  app.get<{ Params: { id: string } }>('/messages/:id/branches', async (request) => {
    const userId = await requireUserId(request)
    return await messageService.branches(db, { messageId: request.params.id, userId })
  })

  /** 切到另一条候选回复 */
  app.post<{ Params: { id: string } }>('/messages/:id/branches/activate', async (request) => {
    const userId = await requireUserId(request)
    return { messages: await messageService.activateBranch(db, { messageId: request.params.id, userId }) }
  })

  app.get<{ Params: { id: string } }>('/conversations/:id/pins', async (request) => {
    const userId = await requireUserId(request)
    await assertMember(db, request.params.id, userId)
    const pinned = await messagesRepo.listPinned(db, request.params.id, userId)
    return { messages: pinned.map(messagesRepo.mapMessage) }
  })

  app.post<{ Params: { id: string } }>('/conversations/:id/read', async (request) => {
    const userId = await requireUserId(request)
    const input = parse(MarkReadSchema, request.body)
    return await messageService.markRead(db, {
      conversationId: request.params.id,
      userId,
      seq: input.messageSeq,
      messageId: input.messageId ?? null,
      deviceId: deviceIdOf(request),
    })
  })

  /** 群聊已读人数：由已读游标聚合推导，不额外存每消息回执 */
  app.get<{ Params: { id: string }; Querystring: { seq?: string } }>(
    '/conversations/:id/read-count',
    async (request) => {
      const userId = await requireUserId(request)
      await assertMember(db, request.params.id, userId)
      const seq = Number(request.query.seq ?? 0)
      return {
        count: await readCursorsRepo.countReadUpTo(db, request.params.id, Number.isFinite(seq) ? seq : 0),
      }
    },
  )
}
