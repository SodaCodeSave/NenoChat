import type {
  Attachment,
  AiGroupDecision,
  ConnectorActionMeta,
  Contact,
  Conversation,
  Member,
  Message,
  MessageMeta,
  Post,
  PostComment,
  PostLiker,
  Receipt,
  Sticker,
  StickerPack,
  User,
} from './entities'
import type { MessageType, ReceiptState } from './enums'

/** 服务端 -> 客户端的增量变更记录 */
export interface ChangeRecord {
  seq: number
  entity: string
  entityId: string
  op: 'upsert' | 'delete'
  conversationId?: string | null
  userId?: string | null
  payload: unknown
  createdAt: number
}

/** 客户端发起的事件与其 payload */
export interface ClientEventPayloads {
  auth: {
    token: string
    deviceId: string
    /** 上次同步到的 change_log 位置；首次为 0 */
    cursor: number
    resume: boolean
  }
  ping: { ts: number }
  'message.send': {
    conversationId: string
    clientNonce: string
    type: MessageType
    content: string
    meta?: MessageMeta
    replyToId?: string | null
    /** 客户端本地时间，仅作展示参考 */
    ts?: number
  }
  'message.edit': { messageId: string; content: string }
  'message.delete': { messageId: string }
  typing: { conversationId: string; state: 'start' | 'stop' }
  read: { conversationId: string; messageSeq: number }
  receipt: { messageId: string; state: ReceiptState }
  presence: { status: 'online' | 'away' | 'dnd' }
  'sync.pull': { since: number; limit?: number }
  'ai.cancel': { generationId: string }
  subscribe: { conversationId: string; off?: boolean }
}

export type ClientEventName = keyof ClientEventPayloads

/** 服务端推送的事件与其 payload */
export interface ServerEventPayloads {
  'auth.ok': {
    user: User
    sessionId: string
    serverTime: number
    cursor: number
    catchUp: { hasMore: boolean; nextCursor: number }
  }
  'auth.err': { code: string; message: string }
  pong: { ts: number; serverTime: number }

  'message.created': {
    message: Message
    conversationId: string
    /** 回显客户端 nonce，用于把本地 pending 消息转正 */
    tempId?: string | null
  }
  'message.updated': { message: Message }
  'message.deleted': { id: string; conversationId: string; seq: number }

  'receipt.updated': {
    conversationId: string
    userId: string
    messageSeq: number
    state: ReceiptState
    at: number
  }

  typing: { conversationId: string; userId: string; state: 'start' | 'stop'; expiresAt: number }
  'presence.updated': { userId: string; status: 'online' | 'away' | 'dnd' | 'offline'; lastSeenAt?: number }

  'conversation.updated': { conversation: Conversation; me?: Member | null }
  'conversation.member.upserted': { conversationId: string; member: Member; user?: User }
  'conversation.member.removed': { conversationId: string; userId: string }

  'post.created': { post: Post }
  'post.updated': { post: Post }
  'post.removed': { postId: string }
  'post.like.changed': {
    postId: string
    userId: string
    liked: boolean
    likeCount: number
    likers: PostLiker[]
  }
  'post.comment.created': { comment: PostComment }
  'post.comment.removed': { postId: string; commentId: string }

  'contact.updated': { contact: Contact }
  'sticker.upserted': { sticker: Sticker }
  'sticker.removed': { stickerId: string }
  'stickerPack.upserted': { pack: StickerPack }
  'stickerPack.removed': { packId: string }
  'attachment.upserted': { attachment: Attachment }

  'ai.delta': { generationId: string; conversationId: string; clientNonce?: string; index: number; delta: string }
  'ai.segment': { generationId: string; conversationId: string; clientNonce?: string; index: number; text: string }
  /** 连接器动作的实时进度：在流式生成开始前逐个动作推送 */
  'ai.connector.status': {
    conversationId: string
    kind: ConnectorActionMeta['kind']
    phase: 'start' | 'done'
  }
  /** 工具调用（MCP / read_skill / 生图 / 语音）的实时进度：生成中的每一轮推送 */
  'ai.tool.status': {
    conversationId: string
    tool: string
    phase: 'start' | 'done'
    /** 工具类别，供头部输入中动画区分语音/图像/普通工具 */
    category?: 'voice' | 'image' | 'tool'
  }
  'ai.done': {
    generationId: string
    conversationId: string
    clientNonce?: string
    cancelled?: boolean
    messageIds: string[]
    usage?: { promptTokens?: number; completionTokens?: number }
    model?: string
  }
  'ai.error': {
    generationId: string
    conversationId: string
    clientNonce?: string
    messageIds?: string[]
    code: string
    message: string
    /** 上游 AI 服务的真实 HTTP 状态码，供前端给出针对性解释 */
    upstreamStatus?: number
    /** 上游响应正文片段 */
    details?: string
  }
  /** 调试模式：群聊成员的一次决策（规则层判定或模型层产出），推给开启调试的主人 */
  'ai.debug.decision': { decision: AiGroupDecision }
  'ai.proactive.due': { conversationId: string; personaId: string; hint?: string; dueAt: number }
  /**
   * 群聊里轮到某个角色说话，但它的密钥在本机。
   * 服务端已完成规则预筛并占好配额，在线客户端只需生成内容再回传。
   */
  'ai.group.due': {
    logId: string
    conversationId: string
    personaId: string
    kind: 'reply' | 'autonomy'
    /** 触发这次插话的消息，自主开口时为空 */
    triggerMessageId?: string | null
    mood: string
    energy: number
    dueAt: number
  }
  /**
   * 服务端判定某个角色该去动态广场活动了，但它的密钥在本机，
   * 只能由在线客户端代跑生成，结果通过动态接口回写。
   */
  'ai.moment.due': {
    taskId: string
    kind: 'post' | 'comment'
    personaId: string
    postId?: string
    dueAt: number
  }

  'sync.batch': { changes: ChangeRecord[]; nextCursor: number; hasMore: boolean }
  'sync.reset': { reason: 'cursor_expired'; snapshotCursor: number }



  'server.notice': { level: 'info' | 'warn' | 'error'; message: string }
  error: { code: string; message: string }
}

export type ServerEventName = keyof ServerEventPayloads

/** WS 帧：请求 / 响应 / 事件 / 确认 */
export type WsFrame =
  | { t: 'req'; id: string; e: ClientEventName; d: unknown }
  | { t: 'res'; id: string; ok: true; d: unknown }
  | { t: 'res'; id: string; ok: false; err: { code: string; message: string; details?: unknown } }
  | { t: 'evt'; e: ServerEventName; d: unknown; seq?: number }
  | { t: 'ack'; seq: number }

/** 统一的 REST 错误体 */
export interface ApiErrorBody {
  error: {
    code: string
    message: string
    details?: unknown
    /** 上游 AI 服务的真实 HTTP 状态码，供前端给出针对性解释 */
    upstreamStatus?: number
  }
}

export const ApiErrorCode = {
  UNAUTHENTICATED: 'UNAUTHENTICATED',
  TOKEN_EXPIRED: 'TOKEN_EXPIRED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  VALIDATION: 'VALIDATION',
  CONFLICT: 'CONFLICT',
  RATE_LIMITED: 'RATE_LIMITED',
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  UPSTREAM_AI_ERROR: 'UPSTREAM_AI_ERROR',
  INTERNAL: 'INTERNAL',
} as const
export type ApiErrorCode = (typeof ApiErrorCode)[keyof typeof ApiErrorCode]
