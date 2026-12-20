import {
  isOtherOnlyMove,
  isDeferredWorldMove,
  ChatMode,
  ContactRelation,
  ConversationType,
  Role,
  MEMORY_COMPACT,
  RELATIONSHIP_STAGE_LABELS,
  RelationshipStage,
  buildPersonaUpgradePrompt,
  composeChatPrompt,
  connectorModeOf,
  cutStreamingSegments,
  deriveContextBudget,
  estimateTokens,
  extractNenoActions,
  extractStickerMarker,
  stripImageMarkers,
  pickStickerId,
  prepareStickerOptions,
  PLATFORM_RULES_ROLEPLAY,
  WORLD_TIME_RULES,
  WORLD_TOOL_RULES,
  STICKER_EMOTIONS,
  stickerEmotionOfKeywords,
  stickerValidEmotions,
  parseStickerEmotionOutput,
  packProviderMessages,
  resolveProviderProfile,
  segmentDelay,
  splitSegments,
  stripPlaceholderNotes,
  stripStickerMarkers,
  stripVoiceMarkers,
  renderVoiceBlock,
  type AiMemoryItem,
  type AiTurnMemory,
  type AiMemorySummary,
  type AiDebugSummary,
  type AiGenerationDebug,
  type AiGlobalSettings,
  type AiGroupDecision,
  type AiPersona,
  type AiProvider,
  type AiProviderKey,
  type AiProviderModel,
  type AiUsageEntry,
  type AiUsageKind,
  type AiUsageStats,
  type AiUsageWindow,
  type ChatMessage,
  type ChatToolCall,
  type ChatToolDef,
  type ConnectorActionMeta,
  type ConnectorConfig,
  type Conversation,
  type AttachmentRef,
  type Message,
  type MessageMeta,
  type PersonaRelationship,
  type PersonaPromptFormat,
  type PersonaSystemPromptMode,
  type PromptPartNote,
  type ResolvedSystemPromptMode,
  type ReplyStyle,
  type SegmentRule,
  SenderType,
  type TurnImage,
} from '@nenochat/shared'
import fs from 'node:fs'
import path from 'node:path'
import { all, dataDir, one, run, type DB } from '../db'
import { withTx } from '../db/tx'
import { retirePrivateFactsForOwner } from '../im/private-facts'
import { allowPrivateAiEndpoint } from '../env'
import { assertPublicUrl } from '../util/ssrf'
import * as aiRepo from '../db/repo/ai'
import * as attachmentsRepo from '../db/repo/attachments'
import * as contactsRepo from '../db/repo/contacts'
import * as conversationsRepo from '../db/repo/conversations'
import * as debugRepo from '../db/repo/debug'
import * as membersRepo from '../db/repo/members'
import * as messagesRepo from '../db/repo/messages'
import * as memoryRepo from '../db/repo/memory'
import * as scheduleRepo from '../db/repo/schedule'
import { isNenoWorldEnabled, isRoleplayEnabled } from '../db/repo/settings'
import * as stickersRepo from '../db/repo/stickers'
import * as billing from './ai-billing-service'
import * as assistantService from './assistant-service'
import * as memoryService from './memory-service'
import type { EmbeddingTarget } from './embedding-service'
import { localDayKey, minutesOfDay, serverTzOffsetMinutes } from './proactive-rules'
import { buildConnectorContext } from './connector-context'
import * as connectorService from './connector-service'
import { buildConnectorToolset } from './connector-tools'
import {
  buildImageToolset,
  deliverTaggedImages,
  getImageSettings,
  imageKeywordBlock,
  GENERATE_IMAGE_TOOL,
} from './image-gen-service'
import * as mcpService from './mcp-service'
import * as skillsRepo from '../db/repo/skills'
import * as skillService from './skill-service'
import * as usersRepo from '../db/repo/users'
import { IMAGE_MIME } from './file-service'
import { writeChange } from './change-log'
import { AppError, UpstreamStatusError, err, normalizeError } from '../util/errors'
import { decryptSecret, encryptSecret, maskSecret } from '../util/crypto'
import { appendSystemMessage } from './message-service'
import * as voiceService from './voice-service'
import * as voiceProviderService from './voice-provider-service'
import * as worldService from './world-service'
import { lastShopPurchase } from './world-regular-customer'
import { buildWorldToolset, type WorldToolset } from './world-tools'
import { createWorldActionJournal, moveOutcome, purchaseOutcome, type WorldActionJournal } from './world-action-outcome'
import {
  emitAiConnectorStatus,
  emitAiToolStatus,
  emitAiDelta,
  emitAiDone,
  emitAiError,
  emitAiSegment,
  emitConversationUpdated,
  emitMemberRemoved,
  emitMessageCreated,
  emitMessageUpdated,
} from '../ws/emitter'

/** 与服务端定时任务保持同一套时区口径 */
const TZ_OFFSET_MIN = serverTzOffsetMinutes()

/* ------------------------------ 服务商 ------------------------------ */

/** 明文只留服务端：解密失败按"未配置"回显，避免把坏密钥伪装成已配置 */
function maskStoredSecret(enc: string | null): string | null {
  if (!enc) return null
  try {
    return maskSecret(decryptSecret(enc))
  } catch {
    return null
  }
}

function mapProviderKey(row: aiRepo.ProviderKeyRow): AiProviderKey {
  return {
    id: row.id,
    label: row.label,
    apiKeyMasked: maskStoredSecret(row.api_key_enc),
    models: aiRepo.parseKeyModels(row.models_json),
    priority: row.priority,
    enabled: row.enabled === 1,
    lastUsedAt: row.last_used_at,
  }
}

/** 服务商视图：密钥只给掩码，Key 列表按优先级排好给客户端 */
async function toPublicProvider(db: DB, row: aiRepo.ProviderRow): Promise<AiProvider> {
  const keys = (await aiRepo.listProviderKeys(db, row.id)).map(mapProviderKey)
  const provider = aiRepo.mapProvider(row, keys[0]?.apiKeyMasked ?? null)
  // 旧版单密钥已由迁移搬进 Key 表，行上的 api_key_enc 只作兜底
  const legacyMask = keys.length === 0 ? maskStoredSecret(row.api_key_enc) : null
  return { ...provider, apiKeyMasked: provider.apiKeyMasked ?? legacyMask, apiKeys: keys }
}

export async function listProviders(db: DB, ownerId: string): Promise<AiProvider[]> {
  const rows = await aiRepo.listProviders(db, ownerId)
  return Promise.all(rows.map((row) => toPublicProvider(db, row)))
}

export interface ProviderKeyPayload {
  id?: string
  label?: string
  apiKey?: string
  models?: string[]
  priority?: number
  enabled?: boolean
}

export interface ProviderPayload {
  name: string
  baseUrl: string
  model: string
  iconUrl?: string | null
  apiKey?: string
  temperature?: number
  maxTokens?: number
  isDefault?: boolean
  visionModel?: string | null
  contextWindow?: number | null
  models?: AiProviderModel[] | null
  /** Key 列表整体替换；不传表示不动 */
  keys?: ProviderKeyPayload[]
}

/**
 * 整体替换服务商的 Key 列表：带 id 的更新、没 id 的新建、不在列表里的软删。
 * 密钥留空表示沿用旧密文，避免「改标签顺手把密钥清掉」。
 */
async function replaceProviderKeys(
  db: DB,
  providerId: string,
  ownerId: string,
  keys: ProviderKeyPayload[],
): Promise<void> {
  const existing = await aiRepo.listProviderKeys(db, providerId)
  const existingById = new Map(existing.map((key) => [key.id, key]))
  const keep = new Set<string>()

  for (const key of keys) {
    const label = key.label?.trim() || '默认密钥'
    const models = key.models ?? []
    const priority = key.priority ?? 0
    const enabled = key.enabled ?? true

    if (key.id && existingById.has(key.id)) {
      await aiRepo.updateProviderKey(db, key.id, {
        label,
        models,
        priority,
        enabled,
        ...(key.apiKey ? { apiKeyEnc: encryptSecret(key.apiKey) } : {}),
      })
      keep.add(key.id)
      continue
    }

    if (!key.apiKey) throw err.validation(`Key「${label}」缺少密钥明文，无法新建`)
    const created = await aiRepo.createProviderKey(db, {
      providerId,
      ownerId,
      label,
      apiKeyEnc: encryptSecret(key.apiKey),
      models,
      priority,
      enabled,
    })
    keep.add(created.id)
  }

  for (const row of existing) {
    if (!keep.has(row.id)) await aiRepo.softDeleteProviderKey(db, row.id)
  }
}

/** 旧版单密钥接口：作用于「默认密钥」那一把，空串表示清空全部 Key */
async function applyLegacyApiKey(
  db: DB,
  providerId: string,
  ownerId: string,
  apiKey: string,
): Promise<void> {
  const existing = await aiRepo.listProviderKeys(db, providerId)
  if (!apiKey) {
    for (const row of existing) await aiRepo.softDeleteProviderKey(db, row.id)
    return
  }
  const target = existing.find((row) => row.label === '默认密钥') ?? existing[0]
  if (target) {
    await aiRepo.updateProviderKey(db, target.id, { apiKeyEnc: encryptSecret(apiKey) })
    return
  }
  await aiRepo.createProviderKey(db, {
    providerId,
    ownerId,
    label: '默认密钥',
    apiKeyEnc: encryptSecret(apiKey),
    models: [],
    priority: 0,
    enabled: true,
  })
}

/** 模型不在供应商 AI 列表里视为可用（兼容自由输入）；在列表里且停用则不可被任何 AI 功能选用 */
export function isModelEnabled(provider: aiRepo.ProviderRow, model: string): boolean {
  const entry = aiRepo.parseProviderModels(provider.models_json).find((m) => m.model === model)
  return !entry || entry.enabled
}

export async function createProvider(db: DB, ownerId: string, input: ProviderPayload): Promise<AiProvider> {
  const row = await withTx(db, async (tx) => {
    const created = await aiRepo.createProvider(tx, {
      ownerId,
      name: input.name,
      baseUrl: input.baseUrl,
      apiKeyEnc: null,
      iconUrl: input.iconUrl,
      model: input.model,
      visionModel: input.visionModel,
      contextWindow: input.contextWindow,
      models: input.models,
      temperature: input.temperature,
      maxTokens: input.maxTokens,
      isDefault: input.isDefault,
    })
    if (input.keys && input.keys.length > 0) {
      await replaceProviderKeys(tx, created.id, ownerId, input.keys)
    } else if (input.apiKey) {
      await replaceProviderKeys(tx, created.id, ownerId, [
        { label: '默认密钥', apiKey: input.apiKey, models: [], priority: 0, enabled: true },
      ])
    }
    return created
  })
  return toPublicProvider(db, row)
}

export async function updateProvider(db: DB, ownerId: string, id: string, input: Partial<ProviderPayload>): Promise<AiProvider> {
  const current = await aiRepo.findProvider(db, id)
  if (!current || current.owner_id !== ownerId) throw err.notFound('服务商不存在')

  const row = await withTx(db, async (tx) => {
    const updated = await aiRepo.updateProvider(tx, id, {
      name: input.name,
      baseUrl: input.baseUrl,
      iconUrl: input.iconUrl,
      model: input.model,
      visionModel: input.visionModel,
      contextWindow: input.contextWindow,
      models: input.models,
      temperature: input.temperature,
      maxTokens: input.maxTokens,
      isDefault: input.isDefault,
    })
    if (input.keys !== undefined) {
      await replaceProviderKeys(tx, id, ownerId, input.keys)
    } else if (input.apiKey !== undefined) {
      await applyLegacyApiKey(tx, id, ownerId, input.apiKey)
    }
    return updated
  })
  return toPublicProvider(db, row)
}

export async function deleteProvider(db: DB, ownerId: string, id: string): Promise<void> {
  const current = await aiRepo.findProvider(db, id)
  if (!current || current.owner_id !== ownerId) throw err.notFound('服务商不存在')
  await aiRepo.softDeleteProvider(db, id)
}

export interface ApiKeyCandidate {
  id: string | null
  label: string
  apiKey: string
}

/**
 * 按模型挑 Key 的顺序：显式绑定该模型的排前面，兜底 Key 排后面；
 * 同组内按优先级升序，同优先级用最久未用优先，天然摊开额度压力。
 */
export function rankProviderKeys(
  keys: aiRepo.ProviderKeyRow[],
  model: string | null,
): aiRepo.ProviderKeyRow[] {
  const bound: aiRepo.ProviderKeyRow[] = []
  const fallback: aiRepo.ProviderKeyRow[] = []
  for (const key of keys) {
    if (key.enabled !== 1 || !key.api_key_enc) continue
    const models = aiRepo.parseKeyModels(key.models_json)
    if (models.length === 0) fallback.push(key)
    else if (model && models.includes(model)) bound.push(key)
  }
  const order = (a: aiRepo.ProviderKeyRow, b: aiRepo.ProviderKeyRow): number =>
    a.priority - b.priority || (a.last_used_at ?? 0) - (b.last_used_at ?? 0)
  return [...bound.sort(order), ...fallback.sort(order)]
}

/** 解密该模型可用的 Key；解不开的跳过，一把坏 Key 不该拖住整个服务商 */
export async function resolveProviderApiKeys(
  db: DB,
  provider: aiRepo.ProviderRow,
  model: string | null,
): Promise<ApiKeyCandidate[]> {
  const rows = await aiRepo.listProviderKeys(db, provider.id)
  const candidates: ApiKeyCandidate[] = []
  for (const row of rankProviderKeys(rows, model)) {
    try {
      candidates.push({ id: row.id, label: row.label, apiKey: decryptSecret(row.api_key_enc) })
    } catch {
      /* 解密失败：跳过，下一把顶上 */
    }
  }
  if (candidates.length === 0 && provider.api_key_enc) {
    try {
      candidates.push({ id: null, label: '旧版密钥', apiKey: decryptSecret(provider.api_key_enc) })
    } catch {
      /* 旧密钥也解不开就当没配 */
    }
  }
  // 本地端点（Ollama 之类）本来就不需要密钥，给一个空密钥候选，别把请求挡在设置页
  if (candidates.length === 0) candidates.push({ id: null, label: '无密钥端点', apiKey: '' })
  return candidates
}

/** 取该模型首选 Key 的明文；没有可用 Key 时返回空串，兼容不需要密钥的本地端点 */
export async function resolveServerApiKey(
  db: DB,
  provider: aiRepo.ProviderRow,
  model?: string | null,
): Promise<string> {
  const [first] = await resolveProviderApiKeys(db, provider, model ?? provider.model)
  return first?.apiKey ?? ''
}

/** 上游返回这些状态说明是这把 Key 的问题（失效/限流/额度），换下一把还有救 */
const ROTATABLE_UPSTREAM_STATUS = new Set([401, 403, 408, 425, 429])

/** 是否值得换 Key 重试：鉴权、限流、超时与上游 5xx 换一把试，参数错误换谁都白搭 */
export function shouldRotateApiKey(e: unknown): boolean {
  if (!(e instanceof UpstreamStatusError)) return false
  return e.upstreamStatus >= 500 || ROTATABLE_UPSTREAM_STATUS.has(e.upstreamStatus)
}

/**
 * 用指定 Key 拉模型列表，并把拉到的模型记成这把 Key 的绑定。
 * 没拉到模型时保留原绑定，避免上游抖动把绑定清空。
 */
export async function syncProviderKeyModels(
  db: DB,
  ownerId: string,
  providerId: string,
  keyId: string,
): Promise<{ models: string[]; provider: AiProvider }> {
  const provider = await aiRepo.findProvider(db, providerId)
  if (!provider || provider.owner_id !== ownerId) throw err.notFound('服务商不存在')
  const keyRow = await aiRepo.findProviderKey(db, keyId)
  if (!keyRow || keyRow.provider_id !== providerId) throw err.notFound('API Key 不存在')

  const apiKey = decryptSecret(keyRow.api_key_enc)
  const models = await listProviderModels({ baseUrl: provider.base_url, apiKey })
  if (models.length > 0) await aiRepo.updateProviderKey(db, keyId, { models })
  return { models, provider: await toPublicProvider(db, provider) }
}

/**
 * 用该模型的首选 Key 执行一次调用，失败时按排序换下一把。
 * 只有「换 Key 可能解决」的错误才重试，最后一把失败原样抛出。
 */
export async function withProviderKey<T>(
  db: DB,
  provider: aiRepo.ProviderRow,
  model: string | null,
  run: (apiKey: string) => Promise<T>,
): Promise<T> {
  const candidates = await resolveProviderApiKeys(db, provider, model)
  if (candidates.length === 0) {
    throw err.validation(`服务商「${provider.name}」没有可用的 API Key，请先在设置里配置`)
  }

  let lastError: unknown = null
  for (const candidate of candidates) {
    try {
      const result = await run(candidate.apiKey)
      if (candidate.id) void aiRepo.touchProviderKey(db, candidate.id).catch(() => undefined)
      return result
    } catch (e) {
      lastError = e
      if (!shouldRotateApiKey(e)) throw e
    }
  }
  throw lastError
}

/* ------------------------------- 角色 ------------------------------- */

function toPublicPersona(row: aiRepo.PersonaRow): AiPersona {
  return aiRepo.mapPersona(row)
}

/**
 * 角色的开场白候选：首条是 First Message，后面按顺序跟备用开场白。
 * 两者都为空时返回空数组，调用方据此不发开场消息。
 */
export function personaGreetings(row: aiRepo.PersonaRow): string[] {
  return [(row.greeting ?? '').trim(), ...aiRepo.alternateGreetingsOf(row)].filter(
    (text) => text.length > 0,
  )
}

/** 取第 index 条开场白；越界时退回最后一条，不返回 undefined */
export function pickGreeting(row: aiRepo.PersonaRow, index = 0): string | null {
  const list = personaGreetings(row)
  if (list.length === 0) return null
  return list[Math.min(Math.max(index, 0), list.length - 1)] ?? list[0] ?? null
}

export async function listPersonas(db: DB, ownerId: string): Promise<AiPersona[]> {
  const rows = await aiRepo.listPersonas(db, ownerId)
  return rows.map(toPublicPersona)
}

export interface PersonaPayload {
  name: string
  systemPrompt: string
  avatarUrl?: string | null
  interests?: string[]
  /** 角色设定：简介 / 性格 / 场景 */
  description?: string | null
  personality?: string | null
  scenario?: string | null
  /** 外貌特征：只供生图工具按需注入 */
  appearance?: string | null
  /** 参考图附件地址：生图时作为图生图的输入图 */
  referenceImageUrl?: string | null
  /** 元数据，不注入模型 */
  creatorNotes?: string | null
  tags?: string[]
  /** 角色提示词的注入方式：append（默认）/ replace（SillyTavern V2 语义） */
  systemPromptMode?: PersonaSystemPromptMode
  /** 角色设定的格式：legacy（旧版角色卡）/ structured（结构化设定）；null = 按内容判断 */
  promptFormat?: PersonaPromptFormat | null
  /** NenoChat 扩展字段 */
  speechStyle?: string | null
  behaviorRules?: string | null
  exampleMessages?: string | null
  postHistoryInstructions?: string | null
  alternateGreetings?: string[]
  /** 导入来源与原始卡 JSON */
  cardSpec?: string | null
  cardRaw?: string | null
  card?: string | null
  cardUrl?: string | null
  cardFilename?: string | null
  inContacts?: boolean
  providerId?: string | null
  modelOverride?: string | null
  temperature?: number | null
  replyStyle?: ReplyStyle
  greeting?: string | null
  /** 该角色可用的表情包分组白名单；null / 空 = 跟随全局授权 */
  stickerPackIds?: string[] | null
  /** 与用户的关系；null = 清掉 */
  relationship?: PersonaRelationship | null
  /** 新会话的默认对话模式；只影响之后新建的会话 */
  defaultChatMode?: ChatMode
  proactive?: {
    enabled: boolean
    minIdleHours: number
    maxPerDay: number
    windowStart?: string
    windowEnd?: string
  }
}

/** 新会话的初始模式：角色上的默认值只在扮演开着、且不是通用助手时才采纳 */
function initialChatMode(persona: aiRepo.PersonaRow, roleplayOn: boolean): ChatMode {
  if (persona.is_assistant === 1) return ChatMode.Daily
  return roleplayOn ? aiRepo.toChatMode(persona.default_chat_mode) : ChatMode.Daily
}

/**
 * 保证一个角色有一条 type='ai' 会话（幂等）。
 * - 会话、成员、ai_sessions 与 change_log 全在一个事务里，调用方可以放心把它嵌进更大的事务
 * - 内部不发任何 WS 事件，emit 一律由调用方在事务提交后做，避免「已广播但回滚」
 * - 没有 providerId 时只建会话不建 ai_sessions，等拿到服务商再补
 *   （保留「没配服务商也能先建角色」的既有能力）
 */
export async function ensureAiConversation(
  db: DB,
  input: {
    userId: string
    persona: aiRepo.PersonaRow
    providerId?: string | null
    title?: string | null
    /** 不复用已有会话，直接建一条新的（「新建对话」入口用） */
    fresh?: boolean
  },
): Promise<{ conversationId: string; created: boolean; conversation: Conversation }> {
  const roleplayOn = await isRoleplayEnabled(db, input.userId)
  const existing = input.fresh
    ? undefined
    : await one<conversationsRepo.ConversationRow>(
        db,
        `SELECT * FROM conversations
       WHERE type = 'ai' AND ai_owner_user_id = ? AND ai_persona_id = ? AND deleted_at IS NULL
       ORDER BY created_at LIMIT 1`,
        [input.userId, input.persona.id],
      )

  if (existing) {
    return {
      conversationId: existing.id,
      created: false,
      conversation: conversationsRepo.mapConversation(existing),
    }
  }

  // 复用路径只建一条时用角色名；显式要新对话时先用占位标题，首轮生成再换成用户的第一句话
  const name =
    input.title ??
    (input.persona.is_assistant === 1 && input.fresh ? assistantService.NEW_CONVERSATION_NAME : input.persona.name)

  const row = await withTx(db, async (tx) => {
    const conv = await conversationsRepo.create(tx, {
      type: ConversationType.Ai,
      name,
      avatarUrl: input.persona.avatar_url,
      ownerId: input.userId,
      aiPersonaId: input.persona.id,
      aiOwnerUserId: input.userId,
    })

    await membersRepo.upsert(tx, { conversationId: conv.id, userId: input.userId, role: Role.Owner })

    if (input.providerId) {
      await aiRepo.createSession(tx, {
        conversationId: conv.id,
        personaId: input.persona.id,
        providerId: input.providerId,
        chatMode: initialChatMode(input.persona, roleplayOn),
      })
    }

    await writeChange(tx, {
      entity: 'conversation',
      entityId: conv.id,
      op: 'upsert',
      conversationId: conv.id,
      payload: conversationsRepo.mapConversation(conv),
      actorId: input.userId,
    })
    return conv
  })

  return {
    conversationId: row.id,
    created: true,
    conversation: conversationsRepo.mapConversation(row),
  }
}

export async function createPersona(db: DB, ownerId: string, input: PersonaPayload): Promise<AiPersona> {
  const result = await withTx(db, async (tx) => {
    const created = await aiRepo.createPersona(tx, {
      ownerId,
      name: input.name,
      systemPrompt: input.systemPrompt,
      avatarUrl: input.avatarUrl ?? null,
      interests: input.interests,
      description: input.description ?? null,
      personality: input.personality ?? null,
      scenario: input.scenario ?? null,
      appearance: input.appearance ?? null,
      referenceImageUrl: input.referenceImageUrl ?? null,
      creatorNotes: input.creatorNotes ?? null,
      tags: input.tags,
      systemPromptMode: input.systemPromptMode,
      promptFormat: input.promptFormat ?? null,
      speechStyle: input.speechStyle ?? null,
      behaviorRules: input.behaviorRules ?? null,
      exampleMessages: input.exampleMessages ?? null,
      postHistoryInstructions: input.postHistoryInstructions ?? null,
      alternateGreetings: input.alternateGreetings,
      cardSpec: input.cardSpec ?? null,
      cardRaw: input.cardRaw ?? null,
      card: input.card ?? null,
      cardUrl: input.cardUrl ?? null,
      cardFilename: input.cardFilename ?? null,
      inContacts: input.inContacts,
      providerId: input.providerId ?? null,
      modelOverride: input.modelOverride ?? null,
      temperature: input.temperature ?? null,
      replyStyle: input.replyStyle,
      greeting: input.greeting ?? null,
      stickerPackIds: input.stickerPackIds ?? null,
      relationship: input.relationship ?? null,
      defaultChatMode: input.defaultChatMode,
      proactive: input.proactive,
    })

    // 角色同时是一个「用户」：进群、加好友、通讯录都复用它
    const botId = `bot-${created.id}`
    const bot = await usersRepo.createBot(tx, {
      id: botId,
      displayName: created.name,
      avatarUrl: created.avatar_url,
    })
    await aiRepo.setPersonaUserId(tx, created.id, botId)
    const row = (await aiRepo.findPersona(tx, created.id)) ?? created

    // 通讯录里 AI 和真人一视同仁：建角色即成为好友
    if (row.in_contacts === 1) {
      const contact = await contactsRepo.upsert(tx, {
        ownerId,
        contactUserId: botId,
        relation: ContactRelation.Friend,
      })
      await writeChange(tx, {
        entity: 'contact',
        entityId: `${ownerId}:${botId}`,
        op: 'upsert',
        userId: ownerId,
        payload: {
          ownerId,
          contactUserId: botId,
          alias: contact.alias,
          relation: contact.relation,
          requestMessage: null,
          createdAt: contact.created_at,
          updatedAt: contact.updated_at,
          user: usersRepo.mapPublicUser(bot),
        },
        actorId: ownerId,
      })
    }

    const mapped = aiRepo.mapPersona(row)

    await writeChange(tx, {
      entity: 'ai_persona',
      entityId: row.id,
      op: 'upsert',
      userId: ownerId,
      payload: mapped,
      actorId: ownerId,
    })

    // 产品行为：建好角色就出现在「消息」与「通讯录」里，不用再点一次「聊天」
    const providerId = row.provider_id ?? (await aiRepo.defaultProvider(tx, ownerId))?.id ?? null
    const ensured = mapped.inContacts
      ? await ensureAiConversation(tx, { userId: ownerId, persona: row, providerId })
      : null

    return { row, mapped, ensured }
  })

  // 事务提交后再广播
  if (result.ensured) {
    const { conversation, conversationId, created } = result.ensured
    await emitConversationUpdated(db, conversation)
    const greeting = created ? pickGreeting(result.row) : null
    if (greeting) {
      await appendAiSegment(db, conversationId, {
        generationId: `greet-${conversationId}`,
        index: 0,
        content: greeting,
        clientNonce: `greet-${conversationId}`,
        personaId: result.row.id,
      })
    }
  }

  return result.mapped
}

/** 角色改名/换头像后，把其所有 AI 会话的快照一起刷掉（会话列表与聊天头部直接读会话字段） */
async function syncPersonaToConversations(db: DB, persona: aiRepo.PersonaRow): Promise<Conversation[]> {
  const rows = await all<conversationsRepo.ConversationRow>(
    db,
    `SELECT * FROM conversations WHERE type = 'ai' AND ai_persona_id = ? AND deleted_at IS NULL`,
    [persona.id],
  )

  const out: Conversation[] = []
  for (const row of rows) {
    const updated = await conversationsRepo.update(db, row.id, {
      name: persona.name,
      avatarUrl: persona.avatar_url,
    })
    const mapped = conversationsRepo.mapConversation(updated)
    await writeChange(db, {
      entity: 'conversation',
      entityId: updated.id,
      op: 'upsert',
      conversationId: updated.id,
      payload: mapped,
      actorId: persona.owner_id,
    })
    out.push(mapped)
  }
  return out
}

export async function updatePersona(db: DB, ownerId: string, id: string, input: Partial<PersonaPayload>): Promise<AiPersona> {
  const current = await aiRepo.findPersona(db, id)
  if (!current || current.owner_id !== ownerId) throw err.notFound('角色不存在')
  if (current.is_system === 1) throw err.forbidden('内置助手不可修改')
  // 通用助手是 Agent 模式的固定容器，不能当角色改人设/换服务商，否则两种模式会互相污染
  if (current.is_assistant === 1) throw err.forbidden('通用助手不可修改')

  const result = await withTx(db, async (tx) => {
    const row = await aiRepo.updatePersona(tx, id, input)
    const conversations = await syncPersonaToConversations(tx, row)

    // 群成员列表与通讯录都读 users 表，角色改名/换头像必须同步影子账号
    if (row.user_id) {
      await usersRepo.updateBotProfile(tx, row.user_id, {
        displayName: row.name,
        avatarUrl: row.avatar_url,
      })

      const existing = await contactsRepo.find(tx, ownerId, row.user_id)
      if (row.in_contacts === 1) {
        if (!existing) {
          const contact = await contactsRepo.upsert(tx, {
            ownerId,
            contactUserId: row.user_id,
            relation: ContactRelation.Friend,
          })
          const botUser = await usersRepo.findById(tx, row.user_id)
          await writeChange(tx, {
            entity: 'contact',
            entityId: `${ownerId}:${row.user_id}`,
            op: 'upsert',
            userId: ownerId,
            payload: {
              ownerId,
              contactUserId: row.user_id,
              alias: contact.alias,
              relation: contact.relation,
              requestMessage: null,
              createdAt: contact.created_at,
              updatedAt: contact.updated_at,
              user: botUser ? usersRepo.mapPublicUser(botUser) : null,
            },
            actorId: ownerId,
          })
        }
      } else if (existing) {
        await contactsRepo.removePair(tx, ownerId, row.user_id)
        await writeChange(tx, {
          entity: 'contact',
          entityId: `${ownerId}:${row.user_id}`,
          op: 'delete',
          userId: ownerId,
          payload: { ownerId, contactUserId: row.user_id },
          actorId: ownerId,
        })
      }
    }

    // 从「不在通讯录」改回「在通讯录」时补建会话
    let ensured: Awaited<ReturnType<typeof ensureAiConversation>> | null = null
    if (row.in_contacts === 1) {
      const providerId = row.provider_id ?? (await aiRepo.defaultProvider(tx, ownerId))?.id ?? null
      ensured = await ensureAiConversation(tx, { userId: ownerId, persona: row, providerId })
    }

    const mapped = aiRepo.mapPersona(row)
    await writeChange(tx, {
      entity: 'ai_persona',
      entityId: row.id,
      op: 'upsert',
      userId: ownerId,
      payload: mapped,
      actorId: ownerId,
    })

    return { mapped, conversations, ensured }
  })

  for (const conversation of result.conversations) await emitConversationUpdated(db, conversation)
  if (result.ensured?.created) await emitConversationUpdated(db, result.ensured.conversation)

  return result.mapped
}

export async function deletePersona(db: DB, ownerId: string, id: string): Promise<void> {
  const current = await aiRepo.findPersona(db, id)
  if (!current || current.owner_id !== ownerId) throw err.notFound('角色不存在')
  if (current.is_system === 1) throw err.forbidden('内置助手不可删除')
  if (current.is_assistant === 1) throw err.forbidden('通用助手不可删除')

  const result = await withTx(db, async (tx) => {
    await retirePrivateFactsForOwner(tx, ownerId, id)
    await aiRepo.softDeletePersona(tx, id)

    const rows = await all<conversationsRepo.ConversationRow>(
      tx,
      `SELECT * FROM conversations WHERE type = 'ai' AND ai_persona_id = ? AND deleted_at IS NULL`,
      [id],
    )

    const out: Conversation[] = []
    for (const row of rows) {
      await conversationsRepo.softDelete(tx, row.id)
      const next = await conversationsRepo.findById(tx, row.id)
      if (!next) continue
      const mapped = conversationsRepo.mapConversation(next)
      await writeChange(tx, {
        entity: 'conversation',
        entityId: row.id,
        op: 'delete',
        conversationId: row.id,
        payload: mapped,
        actorId: ownerId,
      })
      out.push(mapped)
    }

    // 影子账号、好友关系、群成员身份一起收尾，避免群里留下一个不会说话的成员
    const botId = current.user_id
    const leftGroups: string[] = []
    if (botId) {
      await contactsRepo.removePair(tx, ownerId, botId)
      await writeChange(tx, {
        entity: 'contact',
        entityId: `${ownerId}:${botId}`,
        op: 'delete',
        userId: ownerId,
        payload: { ownerId, contactUserId: botId },
        actorId: ownerId,
      })
      await usersRepo.disableBot(tx, botId)

      const memberships = await all<{ conversation_id: string }>(
        tx,
        'SELECT conversation_id FROM conversation_members WHERE user_id = ? AND left_at IS NULL',
        [botId],
      )
      for (const membership of memberships) {
        await membersRepo.markLeft(tx, membership.conversation_id, botId)
        await writeChange(tx, {
          entity: 'member',
          entityId: botId,
          op: 'delete',
          conversationId: membership.conversation_id,
          payload: { conversationId: membership.conversation_id, userId: botId },
          actorId: ownerId,
        })
        leftGroups.push(membership.conversation_id)
      }
    }

    await writeChange(tx, {
      entity: 'ai_persona',
      entityId: id,
      op: 'delete',
      userId: ownerId,
      payload: { id },
      actorId: ownerId,
    })
    return { conversations: out, leftGroups, botId }
  })

  for (const conversation of result.conversations) await emitConversationUpdated(db, conversation)
  if (result.botId) {
    for (const conversationId of result.leftGroups) {
      await emitMemberRemoved(db, conversationId, result.botId, [])
    }
  }
}

/* ---------------------------- 提示词预览 ---------------------------- */

export interface PromptPreviewMessage {
  role: ChatMessage['role']
  content: string
}

export interface PromptPreviewResult {
  messages: PromptPreviewMessage[]
  parts: PromptPartNote[]
  systemPromptMode: ResolvedSystemPromptMode
}

/** 预览用的空角色：字段全空，只有名字，用来承接还没保存的草稿 */
function blankPersona(name: string): AiPersona {
  return {
    id: 'preview',
    ownerId: '',
    name,
    systemPrompt: '',
    interests: [],
    inContacts: false,
    replyStyle: 'chatty' as ReplyStyle,
    proactive: { enabled: false, minIdleHours: 0, maxPerDay: 0 },
    proactiveMode: 'global',
    createdAt: 0,
    updatedAt: 0,
  }
}

/**
 * 把草稿叠到角色上：只覆盖明确给了值的字段。
 * 这样编辑器可以只提交改动过的那几项，其余沿用已保存的内容。
 */
function mergePersonaDraft(persona: AiPersona, draft: Partial<PersonaPayload> | undefined): AiPersona {
  if (!draft) return persona
  const patch: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(draft)) {
    if (value !== undefined) patch[key] = value
  }
  return { ...persona, ...patch } as AiPersona
}

/** 语音标记只在关键词模式下进入提示词；工具模式由 send_voice 工具承担 */
function keywordVoiceBlock(runtime: voiceProviderService.VoiceRuntime | null): string {
  if (!runtime) return ''
  return runtime.voiceTool && runtime.mode === 'keyword' ? renderVoiceBlock() : ''
}

/**
 * 组装一份「最终会发给模型」的上下文给用户看。
 * 走的是与真实回复完全相同的 composeChatPrompt，不带历史与记忆，
 * 所以预览里看到的就是固定前缀长什么样，不会和线上行为跑偏。
 */
export async function previewPersonaPrompt(
  db: DB,
  ownerId: string,
  input: {
    personaId?: string
    persona?: Partial<PersonaPayload>
    userName?: string
    userInput?: string
    /** 按哪种模式预览：日常 / 扮演，缺省日常 */
    chatMode?: ChatMode
  },
): Promise<PromptPreviewResult> {
  const owner = await one<{ display_name: string }>(db, 'SELECT display_name FROM users WHERE id = ?', [
    ownerId,
  ])
  const userName = input.userName?.trim() || owner?.display_name || '用户'

  let base: AiPersona
  let stickers: Awaited<ReturnType<typeof aiStickerOptionsForPersona>> = []
  let voiceBlock = ''
  let skillCatalog: string | null = null
  if (input.personaId) {
    const row = await aiRepo.findPersona(db, input.personaId)
    if (!row || row.owner_id !== ownerId) throw err.notFound('角色不存在')
    base = aiRepo.mapPersona(row)
    const [voiceRuntime, enabledSkills] = await Promise.all([
      voiceProviderService.resolveVoice(db, ownerId),
      skillsRepo.listEnabledSkills(db, ownerId),
    ])
    stickers = await aiStickerOptionsForPersona(db, row)
    voiceBlock = keywordVoiceBlock(voiceRuntime)
    skillCatalog = enabledSkills.length > 0 ? skillService.renderSkillCatalog(enabledSkills) : null
  } else {
    base = blankPersona(input.persona?.name?.trim() || '角色')
  }

  const persona = mergePersonaDraft(
    base,
    input.persona?.name ? { ...input.persona, name: input.persona.name.trim() } : input.persona,
  )
  const settings = await aiRepo.readGlobalSettings(db, ownerId)
  // 预览必须跟真实请求一致：关掉扮演时预览也只出日常那套
  const previewRoleplayOn = await isRoleplayEnabled(db, ownerId)
  const previewMode = previewRoleplayOn ? (input.chatMode ?? ChatMode.Daily) : ChatMode.Daily

  // 角色接过 World 时，扮演预览要带上世界概览、状态与真实时间，否则用户看到的
  // 提示词和线上差一大截；预览不触发排班对齐，避免看一眼就把打卡/工资写进库
  let worldContext: string | null = null
  let worldAtlas: string | null = null
  let worldClockLabel: string | null = null
  if (input.personaId && previewMode === ChatMode.Roleplay) {
    const worldOn = await isNenoWorldEnabled(db, ownerId).catch(() => true)
    const worldSession = worldOn
      ? await one<{ world_id: string; actor_id: string }>(
          db,
          `SELECT world_id, actor_id FROM ai_sessions
            WHERE persona_id = ? AND world_id IS NOT NULL AND actor_id IS NOT NULL
            ORDER BY updated_at DESC LIMIT 1`,
          [input.personaId],
        ).catch(() => undefined)
      : undefined
    if (worldSession) {
      const [bundle, atlas] = await Promise.all([
        worldService
          .buildWorldContext(db, {
            ownerId,
            worldId: worldSession.world_id,
            actorId: worldSession.actor_id,
            budgetTokens: 700,
            reconcile: false,
          })
          .catch(() => null),
        worldService
          .buildWorldAtlas(db, { ownerId, worldId: worldSession.world_id })
          .then((result) => result.text)
          .catch(() => null),
      ])
      worldContext = bundle?.text ?? null
      worldClockLabel = bundle?.clockLabel ?? null
      worldAtlas = atlas
    }
  }

  const composition = composeChatPrompt({
    persona,
    recent: [],
    userInput: input.userInput?.trim() || '（这是一条示例消息）',
    userName,
    // 预览也走模式：扮演模式的规则、时间基准与跳过项要和真实请求一致
    chatMode: previewMode,
    relationshipEnabled: settings.relationshipEnabled,
    contextLimits: settings.contextLimits,
    stickers,
    voiceBlock,
    skillCatalog,
    worldContext,
    worldAtlas,
    worldClockLabel,
  })

  return {
    messages: composition.messages.map((message) => ({
      role: message.role,
      content:
        typeof message.content === 'string'
          ? message.content
          : (message.content ?? [])
              .map((part) => (part.type === 'text' ? part.text : '[图片]'))
              .join('\n'),
    })),
    parts: composition.parts,
    systemPromptMode: composition.systemPromptMode,
  }
}

/* ------------------------- 旧版角色内容 AI 迁移 ------------------------- */

export interface PersonaUpgradeDraft {
  systemPrompt: string
  description: string
  personality: string
  scenario: string
  speechStyle: string
  behaviorRules: string
  postHistoryInstructions: string
  exampleMessages: string
  /** 迁移完成即视为结构化格式，客户端据此切换编辑视图 */
  promptFormat: 'structured'
}

export interface PersonaUpgradeResult {
  draft: PersonaUpgradeDraft
  /** 模型对无法归位或原文矛盾之处的说明，可能为空 */
  notes: string
  /** 实际使用的模型，便于用户核对这次调用走了哪个服务商 */
  model: string
}

function upgradeText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

/** 模型偶尔裹代码块或带解释，尽量把第一段 JSON 抠出来（与记忆压缩同一套容错） */
function parseUpgradePayload(raw: string): Record<string, unknown> {
  const text = raw.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim()
  try {
    return JSON.parse(text) as Record<string, unknown>
  } catch {
    const start = text.indexOf('{')
    const end = text.lastIndexOf('}')
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>
      } catch {
        return {}
      }
    }
    return {}
  }
}

/** 迁移用哪套服务商与模型：角色自己的优先，其次全局默认，最后账号默认服务商 */
async function resolveUpgradeTarget(
  db: DB,
  ownerId: string,
  persona: AiPersona,
): Promise<{ provider: aiRepo.ProviderRow; model: string }> {
  const sharedOn = await aiRepo.isSharedModeEnabled(db)
  const settings = await aiRepo.readGlobalSettings(db, ownerId)

  let providerId: string | undefined
  if (sharedOn) {
    providerId = (await aiRepo.defaultProvider(db, aiRepo.SYSTEM_AI_OWNER_ID))?.id
  } else {
    providerId =
      persona.providerId ??
      settings.defaultModelProviderId ??
      (await aiRepo.defaultProvider(db, ownerId))?.id
  }
  if (!providerId) throw err.validation('请先配置 AI 服务商，才能用 AI 迁移')

  const provider = await aiRepo.findProvider(db, providerId)
  if (!provider || (provider.owner_id !== ownerId && provider.owner_id !== aiRepo.SYSTEM_AI_OWNER_ID)) {
    throw err.notFound('服务商不存在')
  }

  const globalModel =
    settings.defaultModelProviderId === providerId ? settings.defaultModel?.trim() : null
  const model = persona.modelOverride?.trim() || globalModel || provider.model
  return { provider, model }
}

/**
 * 用 AI 把旧版「人设提示词 + 角色卡」拆成结构化字段。
 *
 * 只返回草稿、不写库：原文在保存前一直留在原字段里，用户在编辑器里核对后自己保存。
 * 这是用户显式点击的迁移，不是自动迁移，所以不会出现「悄悄改写原文」。
 */
export async function upgradePersonaPrompt(
  db: DB,
  ownerId: string,
  input: { personaId?: string; persona?: Partial<PersonaPayload> },
): Promise<PersonaUpgradeResult> {
  let base: AiPersona
  if (input.personaId) {
    const row = await aiRepo.findPersona(db, input.personaId)
    if (!row || row.owner_id !== ownerId) throw err.notFound('角色不存在')
    base = aiRepo.mapPersona(row)
  } else {
    base = blankPersona(input.persona?.name?.trim() || '角色')
  }
  const persona = mergePersonaDraft(
    base,
    input.persona?.name ? { ...input.persona, name: input.persona.name.trim() } : input.persona,
  )

  if (!(persona.systemPrompt ?? '').trim() && !(persona.card ?? '').trim()) {
    throw err.validation('这个角色没有旧版内容可迁移，先填角色卡或提示词')
  }

  const { provider, model } = await resolveUpgradeTarget(db, ownerId, persona)
  const messages = buildPersonaUpgradePrompt({
    name: persona.name,
    systemPrompt: persona.systemPrompt,
    card: persona.card,
    interests: persona.interests,
    current: {
      description: persona.description,
      personality: persona.personality,
      scenario: persona.scenario,
      speechStyle: persona.speechStyle,
      behaviorRules: persona.behaviorRules,
      exampleMessages: persona.exampleMessages,
      postHistoryInstructions: persona.postHistoryInstructions,
    },
  })

  const result = await withProviderKey(db, provider, model, (apiKey) =>
    callUpstream({
      baseUrl: provider.base_url,
      apiKey,
      model,
      temperature: 0.2,
      maxTokens: 2400,
      messages,
      record: {
        db,
        ownerId,
        conversationId: null,
        personaId: input.personaId ?? null,
        providerId: provider.id,
        kind: 'persona_upgrade',
        refId: input.personaId ?? null,
      },
    }),
  )

  const payload = parseUpgradePayload(result.content)
  const draft: PersonaUpgradeDraft = {
    systemPrompt: upgradeText(payload.systemPrompt, 8000),
    description: upgradeText(payload.description, 12000),
    personality: upgradeText(payload.personality, 12000),
    scenario: upgradeText(payload.scenario, 12000),
    speechStyle: upgradeText(payload.speechStyle, 4000),
    behaviorRules: upgradeText(payload.behaviorRules, 8000),
    postHistoryInstructions: upgradeText(payload.postHistoryInstructions, 8000),
    exampleMessages: upgradeText(payload.exampleMessages, 12000),
    promptFormat: 'structured',
  }

  if (!draft.description && !draft.personality && !draft.scenario && !draft.systemPrompt) {
    throw err.upstreamAi('模型没有返回可用的拆分结果，请重试')
  }

  return { draft, notes: upgradeText(payload.notes, 500), model }
}

/**
 * 打开与某个角色的会话：同一角色已有会话时复用，
 * 避免每点一次「聊天」就多出一个空会话。
 */
/** 打开会话时的角色归属校验：缺 personaId 与不存在一律按「角色不存在」处理 */
async function requireOwnedPersona(
  db: DB,
  userId: string,
  personaId: string | undefined,
): Promise<aiRepo.PersonaRow> {
  const persona = personaId ? await aiRepo.findPersona(db, personaId) : undefined
  if (!persona || persona.owner_id !== userId) throw err.notFound('角色不存在')
  return persona
}

export async function openConversation(
  db: DB,
  userId: string,
  input: { personaId?: string; providerId?: string; title?: string; greetingIndex?: number; fresh?: boolean },
): Promise<Conversation> {
  // 关闭扮演后不再让用户挑角色：所有 AI 对话都落在通用助手名下，
  // 传上来的 personaId 直接忽略，避免旧客户端绕过开关又开出一条角色会话。
  // 扮演开着但调用方没带 personaId（Agent 入口，或开关刚切换、PATCH 还没落库的竞态）
  // 同样落到通用助手，别因为「没指定角色」回一个容易误解的「角色不存在」。
  const roleplayOn = await isRoleplayEnabled(db, userId)
  const persona =
    roleplayOn && input.personaId
      ? await requireOwnedPersona(db, userId, input.personaId)
      : await assistantService.ensureAssistantPersona(db, userId)

  // 共享模式开启时无视显式指定与角色 pin，一律服务器供应商；
  // 否则角色没指定服务商时，先试全局默认模型的服务商，再兜底默认服务商
  const sharedOn = await aiRepo.isSharedModeEnabled(db)
  let providerId = sharedOn
    ? (await aiRepo.defaultProvider(db, aiRepo.SYSTEM_AI_OWNER_ID))?.id
    : (input.providerId ?? persona.provider_id ?? undefined)
  if (!providerId && !sharedOn) {
    const settings = await aiRepo.readGlobalSettings(db, userId)
    providerId = settings.defaultModelProviderId ?? (await aiRepo.defaultProvider(db, userId))?.id
  }
  if (!providerId) throw err.validation('请先配置 AI 服务商')

  const provider = await aiRepo.findProvider(db, providerId)
  // 共享模式回退到服务器供应商时 owner 是影子账号，放行；其余必须是自己名下的
  if (!provider || (provider.owner_id !== userId && provider.owner_id !== aiRepo.SYSTEM_AI_OWNER_ID)) {
    throw err.notFound('服务商不存在')
  }

  // 要新对话时先看最近那条是不是还没人说过话：是就直接用，别堆一串空会话
  const reusableId = input.fresh ? await assistantService.findEmptyAssistantConversation(db, userId, persona.id) : null
  const reusableRow = reusableId ? await conversationsRepo.findById(db, reusableId) : undefined

  const ensured = reusableRow
    ? {
        conversationId: reusableRow.id,
        created: false,
        conversation: conversationsRepo.mapConversation(reusableRow),
      }
    : await ensureAiConversation(db, {
        userId,
        persona,
        providerId,
        title: input.title ?? null,
        fresh: input.fresh,
      })

  // 复用已有会话时：服务商可能被换过，或之前没有服务商所以还没建 session
  if (!ensured.created) {
    await withTx(db, async (tx) => {
      const session = await aiRepo.findSession(tx, ensured.conversationId)
      if (!session) {
        await aiRepo.createSession(tx, {
          conversationId: ensured.conversationId,
          personaId: persona.id,
          providerId,
          chatMode: initialChatMode(persona, roleplayOn),
        })
      } else if (session.provider_id !== providerId) {
        await run(
          tx,
          'UPDATE ai_sessions SET provider_id = ?, updated_at = ? WHERE conversation_id = ?',
          [providerId, Date.now(), ensured.conversationId],
        )
      }
    })
  }

  if (ensured.created) {
    // 新会话发一条开场白：默认 First Message，调用方也可以指定用第几条备用开场白
    const greeting = pickGreeting(persona, input.greetingIndex ?? 0)
    if (greeting) {
      await appendAiSegment(db, ensured.conversationId, {
        generationId: `greet-${ensured.conversationId}`,
        index: 0,
        content: greeting,
        clientNonce: `greet-${ensured.conversationId}`,
        personaId: persona.id,
      })
    }
  }

  return ensured.conversation
}

/* ---------------------------- AI 消息落库 ---------------------------- */

/** 表情消息的附件快照，与客户端手动发表情时构造的 meta 保持同一形态 */
function stickerAttachmentRef(sticker: stickersRepo.StickerRow, attachment: attachmentsRepo.AttachmentRow): AttachmentRef {
  return {
    id: sticker.attachment_id ?? sticker.id,
    kind: 'sticker',
    filename: `${sticker.id}.${sticker.kind === 'gif' ? 'gif' : 'png'}`,
    mime: sticker.kind === 'gif' ? 'image/gif' : 'image/png',
    size: 0,
    url: `/files/${attachment.storage_key}`,
  }
}

/**
 * 落一条 AI 的表情消息。表情可能刚被删掉或文件丢失，
 * 此时返回 null 让调用方只发文字，不要让整条回复消失。
 */
export async function appendStickerMessage(
  db: DB,
  input: {
    conversationId: string
    stickerId: string
    generationId: string
    memoryGenerationId?: string
    index: number
    clientNonce?: string | null
    personaId?: string
    model?: string
    totalSegments?: number
    proactive?: boolean
  },
): Promise<Message | null> {
  const sticker = await stickersRepo.findSticker(db, input.stickerId)
  if (!sticker || !sticker.attachment_id) return null
  const attachment = await attachmentsRepo.findById(db, sticker.attachment_id)
  if (!attachment) return null

  const meta: MessageMeta = {
    ai: {
      generationId: input.generationId,
      index: input.index,
      model: input.model,
      personaId: input.personaId,
      totalSegments: input.totalSegments,
      ...(input.proactive ? { proactive: true } : {}),
    },
    stickerId: sticker.id,
    attachments: [stickerAttachmentRef(sticker, attachment)],
  }

  return appendSystemMessage(db, {
    conversationId: input.conversationId,
    senderType: 'ai' as SenderType,
    type: 'sticker',
    content: '',
    meta,
    aiGenerationId: input.generationId,
    memoryGenerationId: input.memoryGenerationId,
    aiIndex: input.index,
    clientNonce: input.clientNonce ?? null,
  })
}

/**
 * 追加一条 AI 分段消息。
 * 分段在服务端与客户端都按「一条消息一个片段」处理，
 * 这样置顶、未读、搜索、离线补拉全部复用普通消息能力。
 * 分段里若带有效的表情标记，会拆成文字与表情两条消息；
 * 每条分段最多解析一个标记，其余标记按噪音剔除。
 * 带 [[voice]] 标记或语音连接器概率命中时，整条分段转成语音消息。
 */
export async function appendAiSegment(
  db: DB,
  conversationId: string,
  input: {
    generationId: string
    memoryGenerationId?: string
    index: number
    content: string
    clientNonce?: string
    model?: string
    totalSegments?: number
    personaId?: string
    proactive?: boolean
    connector?: ConnectorActionMeta[]
  },
): Promise<Message> {
  const conv = await conversationsRepo.findById(db, conversationId)
  if (!conv || conv.type !== 'ai') throw err.notFound('AI 会话不存在')

  // 幂等：greeting 与主动消息在某些并发路径下可能被调两次
  if (input.clientNonce) {
    const dup = await messagesRepo.findByNonceInConversation(db, conversationId, input.clientNonce)
    if (dup) return messagesRepo.mapMessage(dup)
  }

  const session = await aiRepo.findSession(db, conversationId)
  const personaId = input.personaId ?? session?.persona_id ?? conv.ai_persona_id ?? undefined
  const ownerId = conv.ai_owner_user_id ?? null

  // 表情标记解析：提示词里写的是序号，这里按同一份清单映射回真实表情 id
  const personaRow = personaId ? await aiRepo.findPersona(db, personaId) : undefined
  // 助手回复里的客户端指令先剥出来：正文不留指令块，指令随消息 meta 下发给客户端
  const agentActions = personaRow?.is_system === 1 ? extractNenoActions(input.content) : null
  let body = stripPlaceholderNotes(agentActions ? agentActions.text : input.content)
  // 伪工具生图：正文里的 [[image:提示词]] 在落库前换成真正的图片消息，标记不留在正文里
  if (ownerId && body.includes('[[image:')) {
    const imgSettings = await getImageSettings(db, ownerId)
    if (imgSettings.enabled && imgSettings.triggerMode === 'keyword') {
      const delivered = await deliverTaggedImages(
        db,
        {
          conversationId,
          ownerId,
          generationId: input.generationId,
          memoryGenerationId: input.memoryGenerationId,
          personaId,
          model: input.model,
          itemIndex: input.index,
          totalSegments: input.totalSegments ?? 1,
        },
        body,
      )
      body = delivered.text
    } else {
      body = stripImageMarkers(body)
    }
  }
  const stickerOptions = ownerId
    ? personaRow
      ? await aiStickerOptionsForPersona(db, personaRow)
      : (await stickersRepo.listAiStickers(db, ownerId)).flatMap((row) => {
          const emotion = stickerEmotionOfKeywords(row.keywords)
          return emotion ? [{ id: row.id, emotion }] : []
        })
    : []
  const stickerSettings = ownerId ? await aiRepo.readGlobalSettings(db, ownerId) : null
  const emotionGroups = prepareStickerOptions(
    stickerOptions,
    deriveContextBudget(stickerSettings?.contextLimits).stickers,
  )
  const validEmotions = stickerValidEmotions(emotionGroups)
  const marker = validEmotions.size > 0 ? extractStickerMarker(body, validEmotions) : null
  const stickerId = pickStickerId(emotionGroups, marker ? marker.emotion : null)

  // 语音：[[voice]] 标记（工具模式）或连接器概率命中时整条分段转语音；
  // 与表情标记同段出现时表情优先，语音只吃纯文字分段，合成失败降级为文字。
  const voicePlan =
    ownerId && !stickerId
      ? await voiceService.planVoiceSegment(db, ownerId, body)
      : null
  const text =
    voicePlan && (voicePlan.voice || voicePlan.marked)
      ? voicePlan.text
      : stickerId && marker
        ? marker.text
        : body

  if (voicePlan?.voice && voicePlan.text && ownerId) {
    const voiceMessage = await voiceService.appendVoiceMessage(db, {
      conversationId,
      ownerId,
      text: voicePlan.text,
      generationId: input.generationId,
      memoryGenerationId: input.memoryGenerationId,
      index: input.index,
      personaId,
      model: input.model,
      totalSegments: input.totalSegments,
      proactive: input.proactive,
      connector: input.connector,
      clientNonce: input.clientNonce ?? null,
    })
    if (voiceMessage) {
      if (session) {
        await aiRepo.bumpSessionProgress(db, conversationId, 1, estimateTokens(voicePlan.text))
      }
      return voiceMessage
    }
  }

  const buildMeta = (index: number): MessageMeta => ({
    ai: {
      generationId: input.generationId,
      index,
      model: input.model,
      personaId,
      totalSegments: input.totalSegments,
      ...(input.proactive ? { proactive: true } : {}),
      ...(input.connector?.length ? { connector: input.connector } : {}),
    },
    ...(agentActions?.actions.length ? { actions: agentActions.actions } : {}),
  })

  const stickerPayload = (index: number, clientNonce: string | null) => ({
    conversationId,
    stickerId: stickerId!,
    generationId: input.generationId,
    memoryGenerationId: input.memoryGenerationId,
    index,
    clientNonce,
    personaId,
    model: input.model,
    totalSegments: input.totalSegments,
    proactive: input.proactive,
  })

  const appendText = async (content: string, index: number, clientNonce?: string | null): Promise<Message> =>
    appendSystemMessage(db, {
      conversationId,
      senderType: 'ai' as SenderType,
      type: 'text',
      content,
      meta: buildMeta(index),
      aiGenerationId: input.generationId,
      memoryGenerationId: input.memoryGenerationId,
      aiIndex: index,
      clientNonce: clientNonce ?? input.clientNonce ?? null,
    })

  let first: Message
  if (stickerId && marker?.stickerFirst) {
    const sticker = await appendStickerMessage(db, stickerPayload(input.index, input.clientNonce ? `${input.clientNonce}-s` : null))
    const textIndex = sticker ? input.index + 1 : input.index
    first = sticker ?? (await appendText(text, input.index))
    if (text.trim()) await appendText(text, textIndex)
  } else if (stickerId) {
    const textMessage = text.trim() ? await appendText(text, input.index) : null
    const sticker = await appendStickerMessage(
      db,
      stickerPayload(textMessage ? input.index + 1 : input.index, input.clientNonce ? `${input.clientNonce}-s` : null),
    )
    // 文字与表情都没落成时退回原文，宁可显示标记也不能丢整条回复
    first = textMessage ?? sticker ?? (await appendText(marker ? marker.text : body, input.index))
  } else {
    first = await appendText(text, input.index)
  }

  if (session) {
    await aiRepo.bumpSessionProgress(db, conversationId, 1, estimateTokens(text))
  }
  return first
}

/* ------------------------------- 记忆 ------------------------------- */

/** 会话归属校验：同时把 persona 一起带回来，记忆作用域要靠它 */
async function ownedConversation(db: DB, userId: string, conversationId: string) {
  const conv = await conversationsRepo.findById(db, conversationId)
  if (!conv || conv.type !== 'ai') throw err.notFound('AI 会话不存在')
  if (conv.ai_owner_user_id !== userId) throw err.forbidden('无权访问该 AI 会话')
  return conv
}

/* ------------------------------ 对话模式 ------------------------------ */

/** 批量读模式：客户端启动时一次拿全，之后切换只在本地更新 */
export async function listChatModes(
  db: DB,
  userId: string,
): Promise<Array<{ conversationId: string; chatMode: ChatMode }>> {
  const modes = await aiRepo.listSessionModes(db, userId)
  const roleplayOn = await isRoleplayEnabled(db, userId)
  // 关闭扮演时一律报日常；通用助手的会话永远按日常报，翻回开关也不会带出扮演标记
  return modes.map((item) => ({
    conversationId: item.conversationId,
    chatMode: !roleplayOn || item.isAssistant ? ChatMode.Daily : item.chatMode,
  }))
}

/**
 * 切换某个 AI 会话的对话模式。
 * 只改 ai_sessions，不碰角色的默认值——角色那列只决定新会话的初值，
 * 已有会话的模式完全独立。
 */
export async function setConversationChatMode(
  db: DB,
  userId: string,
  conversationId: string,
  chatMode: ChatMode,
): Promise<ChatMode> {
  return withTx(db, async (tx) => {
    await ownedConversation(tx, userId, conversationId)
    const initial = await aiRepo.findSession(tx, conversationId)
    if (!initial) throw err.validation('这个会话还没初始化，先发一条消息再切换模式')
    // Serialize visits in the same world before locking individual sessions.
    if (initial.world_id) await one(tx, 'SELECT id FROM worlds WHERE id = ? AND owner_id = ? FOR UPDATE', [initial.world_id, userId])
    await one(tx, 'SELECT conversation_id FROM ai_sessions WHERE conversation_id = ? FOR UPDATE', [conversationId])
    const session = await aiRepo.findSession(tx, conversationId)
    if (!session) throw err.validation('这个会话还没初始化，先发一条消息再切换模式')
    if (chatMode === ChatMode.Roleplay) {
      if (!(await isRoleplayEnabled(tx, userId))) throw err.forbidden('角色扮演模式已关闭')
      const persona = await aiRepo.findPersona(tx, session.persona_id)
      if (persona?.is_assistant === 1) throw err.forbidden('通用助手不支持扮演模式')
    }
    if (chatMode === ChatMode.Roleplay && session.chat_mode === ChatMode.Daily && session.world_id && session.actor_id && session.world_id === initial.world_id) {
      const visit = await one<{ player_id: string; old_location: string | null; destination: string }>(tx, `
        SELECT player.id AS player_id, player.location_id AS old_location, target.location_id AS destination
        FROM worlds w
        LEFT JOIN user_settings settings ON settings.user_id = w.owner_id
        JOIN world_actors player ON player.world_id = w.id AND player.owner_id = w.owner_id AND player.user_id = w.owner_id AND player.kind = 'user'
        JOIN world_actors target ON target.id = ? AND target.world_id = w.id AND target.owner_id = w.owner_id AND target.kind = 'ai' AND target.persona_id = ?
        JOIN world_locations destination ON destination.id = target.location_id AND destination.world_id = w.id
        WHERE w.id = ? AND w.owner_id = ? AND COALESCE(settings.neno_world_enabled, 1) <> 0
        FOR UPDATE OF player, target
      `, [session.actor_id, session.persona_id, session.world_id, userId])
      if (visit && visit.old_location !== visit.destination) {
        if (visit.old_location) {
          await run(tx, `UPDATE ai_sessions SET chat_mode = 'daily', updated_at = ?
            WHERE conversation_id IN (
              SELECT s.conversation_id FROM ai_sessions s
              JOIN conversations c ON c.id = s.conversation_id AND c.type = 'ai' AND c.ai_owner_user_id = ?
              JOIN world_actors a ON a.id = s.actor_id AND a.world_id = s.world_id AND a.owner_id = ? AND a.kind = 'ai' AND a.persona_id = s.persona_id
              WHERE s.world_id = ? AND s.conversation_id <> ? AND s.actor_id <> ? AND s.chat_mode = 'roleplay' AND a.location_id = ?
            )`, [Date.now(), userId, userId, session.world_id, conversationId, session.actor_id, visit.old_location])
        }
        await worldService.moveWithCompanion(tx, { worldId: session.world_id, ownerId: userId, actorId: visit.player_id, locationId: visit.destination })
      }
    }
    await aiRepo.setSessionChatMode(tx, conversationId, chatMode)
    return chatMode
  })
}

async function editableSceneSession(db: DB, userId: string, conversationId: string) {
  await ownedConversation(db, userId, conversationId)
  const session = await aiRepo.findSession(db, conversationId)
  if (!session) throw err.validation('这个会话还没开始，请先发一条消息')
  const persona = await aiRepo.findPersona(db, session.persona_id)
  if (!persona || persona.is_assistant === 1) throw err.forbidden('通用助手不支持当前场景')
  const worldActive = Boolean(session.world_id && session.actor_id)
    && await isNenoWorldEnabled(db, userId)
  return {
    currentScene: session.current_scene ?? null,
    editable: !worldActive && session.chat_mode === ChatMode.Roleplay
      && await isRoleplayEnabled(db, userId),
  }
}

export async function getConversationScene(db: DB, userId: string, conversationId: string) {
  return editableSceneSession(db, userId, conversationId)
}

export async function setConversationScene(
  db: DB,
  userId: string,
  conversationId: string,
  value: string | null,
) {
  const scene = await editableSceneSession(db, userId, conversationId)
  if (!scene.editable) throw err.forbidden('仅普通扮演会话支持修改当前场景')
  const currentScene = value?.trim() || null
  await aiRepo.updateSessionScene(db, conversationId, currentScene)
  return { currentScene, editable: true }
}

export async function listMemory(
  db: DB,
  userId: string,
  conversationId: string,
): Promise<memoryService.MemoryPanelData> {
  const conv = await ownedConversation(db, userId, conversationId)
  return memoryService.listMemoryForPanel(db, {
    ownerId: userId,
    personaId: conv.ai_persona_id,
    conversationId,
  })
}

export async function listTurnMemory(
  db: DB,
  userId: string,
  conversationId: string,
  messageId: string,
): Promise<AiTurnMemory> {
  const conv = await ownedConversation(db, userId, conversationId)
  const message = await messagesRepo.findVisibleById(db, messageId, userId)
  if (
    !message ||
    message.conversation_id !== conversationId ||
    message.sender_type !== SenderType.Ai ||
    message.deleted_at !== null ||
    message.replaced_at !== null
  ) {
    throw err.notFound('AI 回复不存在')
  }

  if (!message.memory_generation_id) return { status: 'unrecorded' }
  const ids = await aiRepo.findGenerationMemoryItemIds(db, message.memory_generation_id, conversationId, userId)
  if (ids === null) return { status: 'unrecorded' }
  if (ids.length === 0) return { status: 'unused' }

  const scopes = memoryService.scopesFor(userId, conv.ai_persona_id, conversationId)
  const rows = await memoryRepo.listActiveByIds(db, userId, scopes, ids)
  const itemsById = new Map(rows.map((row) => [row.id, memoryRepo.mapItem(row)]))
  const items = ids.flatMap((id) => {
    const item = itemsById.get(id)
    return item ? [item] : []
  })
  return { status: 'used', items, hasUnavailableItems: items.length < ids.length }
}

export async function deleteFact(db: DB, userId: string, conversationId: string, factId: string): Promise<void> {
  await ownedConversation(db, userId, conversationId)
  await memoryService.rejectMemoryItem(db, { ownerId: userId, itemId: factId })
}

export async function updateMemoryItem(
  db: DB,
  userId: string,
  conversationId: string,
  itemId: string,
  patch: { content?: string; kind?: string; importance?: number },
): Promise<void> {
  await ownedConversation(db, userId, conversationId)
  await memoryService.updateMemoryItem(db, { ownerId: userId, itemId, patch })
}

export interface MemoryWritePayload {
  summary?: { fromSeq: number; toSeq: number; text: string; model?: string | null }
  items?: Array<{
    scope?: 'global' | 'persona' | 'conversation'
    kind?: string
    content: string
    importance?: number
    confidence?: number
  }>
  /** 旧的扁平事实入参，服务端映射成条目后落库 */
  facts?: Array<{
    subject: 'user' | 'persona' | 'relation' | 'world'
    key: string
    value: string
    confidence?: number
  }>
}

const FACT_SUBJECT_KIND: Record<string, string> = {
  user: 'profile',
  persona: 'persona',
  relation: 'relation',
  world: 'world',
}

/** 客户端压缩完成后回传结果，服务端负责落库与摘要滚动链维护 */
export async function writeMemory(
  db: DB,
  userId: string,
  conversationId: string,
  payload: MemoryWritePayload,
): Promise<void> {
  const conv = await ownedConversation(db, userId, conversationId)
  const personaId = conv.ai_persona_id

  const items = [
    ...(payload.items ?? []).map((item) => ({
      scope: item.scope ?? 'persona',
      kind: item.kind ?? 'profile',
      content: item.content.trim(),
      importance: item.importance ?? 0.6,
      confidence: item.confidence ?? 0.7,
    })),
    ...(payload.facts ?? []).map((fact) => ({
      scope: 'conversation' as const,
      kind: FACT_SUBJECT_KIND[fact.subject] ?? 'profile',
      content: `${fact.key}：${fact.value}`,
      importance: 0.6,
      confidence: fact.confidence ?? 0.7,
    })),
  ].filter((item) => item.content.length > 0)

  await withTx(db, async (tx) => {
    if (payload.summary) {
      await memoryRepo.insertSummary(tx, {
        conversationId,
        fromSeq: payload.summary.fromSeq,
        toSeq: payload.summary.toSeq,
        summary: payload.summary.text,
        tokenEstimate: estimateTokens(payload.summary.text),
        model: payload.summary.model ?? null,
        kind: 'rolling',
      })
      await aiRepo.markCompacted(tx, conversationId, payload.summary.toSeq)
    }

    for (const item of items) {
      const scopeId =
        item.scope === 'global' ? userId : item.scope === 'conversation' ? conversationId : (personaId ?? conversationId)
      // 客户端可能重复回传同一批结果，内容完全相同的就不再重复落库
      if (await memoryRepo.hasActiveContent(tx, userId, scopeId, item.content.slice(0, 500))) continue
      await memoryRepo.insertItem(tx, {
        ownerId: userId,
        scope: item.scope,
        scopeId,
        personaId,
        kind: item.kind,
        content: item.content.slice(0, 500),
        importance: item.importance,
        confidence: item.confidence,
        sourceConversationId: conversationId,
      })
    }
  })
}

/** 向量模型：没配就返回 null，记忆链路自动退回关键词打分 */
export async function resolveEmbeddingTarget(
  db: DB,
  ownerId: string,
  fallback: aiRepo.ProviderRow | null,
): Promise<EmbeddingTarget | null> {
  const settings = await aiRepo.readGlobalSettings(db, ownerId)
  if (!settings.embeddingModel) return null
  const provider = settings.embeddingModelProviderId
    ? ((await aiRepo.findProvider(db, settings.embeddingModelProviderId)) ?? fallback)
    : fallback
  if (!provider) return null
  // 向量模型也可能绑在别的 Key 上，这里就把 Key 定下来
  const [firstKey] = await resolveProviderApiKeys(db, provider, settings.embeddingModel)
  if (!firstKey) return null
  return { provider, model: settings.embeddingModel, apiKey: firstKey.apiKey }
}

/**
 * 生成结束后的记忆整理：未压缩的发言攒够阈值，就把这段对话交给模型
 * 产出「近期摘要 + 长期画像 + 记忆操作」，关系系统开着时顺带更新关系。
 * 整个函数自吞错误，失败等下次生成再试。
 */
export async function compactMemoryAfterGeneration(
  db: DB,
  input: {
    conversationId: string
    userId: string
    persona: aiRepo.PersonaRow
    provider: aiRepo.ProviderRow
    userName: string
    signal?: AbortSignal
  },
): Promise<void> {
  // 内置助手不沉淀记忆：它的对话只关于设置，写进画像只会污染后续所有角色
  if (input.persona.is_system === 1 || input.signal?.aborted) return
  // 通用助手：Agent 模式没有角色私事，记忆永远写全局，也不参与关系系统
  const isAssistant = input.persona.is_assistant === 1
  try {
    const session = await aiRepo.findSession(db, input.conversationId)
    if (!session || session.messages_since_compact < MEMORY_COMPACT.messagesSinceCompact) return

    // 扮演模式不沉淀记忆：剧情里编造的设定一旦被写成「用户的事实」，
    // 会污染这个角色之后的所有日常会话，而且没有回滚手段。
    // 水位照常推到最新，免得切回日常时一次性补课一大批剧情对话。
    // 用户关掉扮演开关后这条豁免随之失效——那时会话本来就按日常规则跑，不存在剧情污染。
    const roleplayOn = await isRoleplayEnabled(db, input.userId)
    if (session.chat_mode === 'roleplay' && roleplayOn && !isAssistant) {
      const newest = await one<{ seq: number }>(
        db,
        'SELECT COALESCE(MAX(seq), 0) AS seq FROM messages WHERE conversation_id = ?',
        [input.conversationId],
      )
      const lastCompactedSeq = await memoryRepo.lastCompactedSeq(db, input.conversationId)
      if (newest && newest.seq > lastCompactedSeq) {
        await aiRepo.markCompacted(db, input.conversationId, newest.seq)
      }
      return
    }

    const lastCompacted = await memoryRepo.lastCompactedSeq(db, input.conversationId)
    const pendingRows = await all<{ seq: number; sender_type: string; content: string }>(
      db,
      `SELECT seq, sender_type, content FROM messages
         WHERE conversation_id = ? AND seq > ? AND deleted_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM message_user_deletions d WHERE d.message_id = messages.id AND d.user_id = ?)
         ORDER BY seq ASC LIMIT ?`,
      [input.conversationId, lastCompacted, input.userId, MEMORY_COMPACT.batchMessages],
    )
    if (pendingRows.length < MEMORY_COMPACT.messagesSinceCompact) return

    // 单条超长与整批超量都在这里裁掉：粘贴的日志不该把整理请求撑到几万 token
    const batch = memoryService.trimTranscript(pendingRows)
    const lastMessage = batch[batch.length - 1]!

    const personaEntity = aiRepo.mapPersona(input.persona)
    const settings = await aiRepo.readGlobalSettings(db, input.userId)
    // 设置了记忆模型就优先用它；否则沿用角色的模型链
    const scenario = await resolveScenarioModel(
      db,
      input.provider,
      settings.memoryModelProviderId,
      settings.memoryModel,
    )
    const model = scenario?.model ?? input.persona.model_override ?? input.provider.model
    const memProvider = scenario?.provider ?? input.provider
    const embedding = await resolveEmbeddingTarget(db, input.userId, memProvider)

    const result = await memoryService.consolidateMemory(db, {
      ownerId: input.userId,
      personaId: input.persona.id,
      personaName: personaEntity.name,
      conversationId: input.conversationId,
      transcript: batch
        .map((row) =>
          memoryService.transcriptLine(row.sender_type === 'ai' ? personaEntity.name : input.userName, row.content),
        )
        .join('\n'),
      fromSeq: lastCompacted,
      toSeq: lastMessage.seq,
      embedding,
      // 关闭扮演后没有角色私事：条目一律落到全局，跨会话共享；通用助手同样只写全局
      globalScopeOnly: !roleplayOn || isAssistant,
      // 关系系统关闭时不传，模型就不会输出关系更新；通用助手不维护关系
      currentRelationship:
        settings.relationshipEnabled && !isAssistant ? (personaEntity.relationship ?? null) : undefined,
      chat: async (messages) =>
        (
          await withProviderKey(db, memProvider, model, (apiKey) =>
            callUpstream({
              baseUrl: memProvider.base_url,
              apiKey,
              model,
              temperature: 0.2,
              maxTokens: 1200,
              messages,
              signal: input.signal,
              record: {
                db,
                ownerId: input.userId,
                conversationId: input.conversationId,
                personaId: input.persona.id,
                providerId: memProvider.id,
                kind: 'summary',
                refId: input.conversationId,
              },
            }),
          )
        ).content,
    })

    await aiRepo.markCompacted(db, input.conversationId, lastMessage.seq)

    // 关系写回角色：只有阶段或描述真的变了才动库，免得每轮都发 persona 变更事件
    if (!isAssistant && settings.relationshipEnabled && result.relationship?.description) {
      const stage = (result.relationship.stage ?? '') in RELATIONSHIP_STAGE_LABELS
        ? (result.relationship.stage as RelationshipStage)
        : RelationshipStage.Stranger
      const next: PersonaRelationship = {
        stage,
        description: result.relationship.description,
      }
      const current = personaEntity.relationship
      if (current?.stage !== next.stage || current?.description !== next.description) {
        await updatePersona(db, input.userId, input.persona.id, { relationship: next })
      }
    }
  } catch {
    /* 整理失败不影响主流程，下次对话继续尝试 */
  }
}

/* --------------------------- 服务端生成模式 --------------------------- */

export interface ServerGenerationInput {
  conversationId: string
  userId: string
  content: string
  clientNonce: string
  providerId?: string
  /** 客户端时区偏移（分钟）；缺省退回服务端配置的 AI_TZ_OFFSET_MIN */
  tzOffset?: number
  /**
   * 客户端回传的工具执行结果。
   * 设置后不落用户消息：这段文本只作为本轮输入交给模型，聊天气泡里不会多出一条假消息。
   */
  systemNote?: string
  /** 普通场景的单轮场外提示，不写入消息或记忆。 */
  sceneNote?: string
  /** reply：普通一轮；regenerate：替换掉指定回复重跑；continue：接着上一条往下写 */
  mode?: 'reply' | 'regenerate' | 'continue'
  /** 重生成要替换的那条 AI 回复 */
  regenerateMessageId?: string
  retryUserMessageId?: string
}

export interface ServerGenerationResult {
  generationId: string
  segments: number
}

/* 同一会话的生成互斥：两个并发请求会各自跑一整轮上游，分段 setTimeout 交错了 seq 就乱了 */
const generationQueues = new Map<string, Promise<unknown>>()

/**
 * 后到的排队等前一个落地（成败都算），链排空了就删掉，免得 Map 无限膨胀。
 * 只在 generateOnServer 顶层入队，任务内部绝不再对同一 key 入队，不会死锁。
 */
export function enqueueGeneration<T>(conversationId: string, task: () => Promise<T>): Promise<T> {
  const previous = generationQueues.get(conversationId) ?? Promise.resolve()
  const run = previous.then(task, task)
  const settled = run.then(
    () => undefined,
    () => undefined,
  )
  generationQueues.set(conversationId, settled)
  void settled.then(() => {
    if (generationQueues.get(conversationId) === settled) generationQueues.delete(conversationId)
  })
  return run
}

/**
 * 重生成：把要替换的那条回复标成「被替换的分支」，但不删。
 * 必须在读历史之前完成——提示词是从库里捞最近消息的，旧回复不清掉，
 * 模型会在自己上一版的基础上改稿，而不是重新回答。
 */
async function replaceReplyForRegeneration(
  db: DB,
  input: ServerGenerationInput,
): Promise<{ content: string; userRow: messagesRepo.MessageRow; branchKey: string }> {
  const targetId = input.regenerateMessageId
  if (!targetId) throw err.validation('缺少要重新生成的消息')

  const target = await messagesRepo.findVisibleById(db, targetId, input.userId)
  if (!target || target.conversation_id !== input.conversationId) {
    throw err.notFound('要重新生成的消息不存在')
  }
  if (target.deleted_at !== null) throw err.validation('这条消息已经撤回，无法重新生成')
  if (target.sender_type !== SenderType.Ai) throw err.validation('只能重新生成 AI 的回复')

  // 本条回复所回应的那句用户消息：重生成沿用它，不再新增一条
  const userRow = await one<messagesRepo.MessageRow>(
    db,
    `SELECT * FROM messages WHERE conversation_id = ? AND seq < ? AND deleted_at IS NULL
       AND sender_type = ? AND NOT EXISTS (SELECT 1 FROM message_user_deletions d WHERE d.message_id = messages.id AND d.user_id = ?)
       ORDER BY seq DESC LIMIT 1`,
    [input.conversationId, target.seq, SenderType.User, input.userId],
  )
  if (!userRow) throw err.validation('这条回复之前没有用户消息，无法重新生成')

  // 一次生成可能切成多条分段，只藏一条会留下半截旧回答
  const siblings = target.ai_generation_id
    ? await messagesRepo.listByGeneration(db, input.conversationId, target.ai_generation_id)
    : [target]

  const branchKey = messagesRepo.branchKeyOf(target)
  const replaced = await messagesRepo.markReplaced(
    db,
    siblings.map((row) => row.id),
    branchKey,
    Date.now(),
  )
  for (const row of replaced) {
    const mapped = messagesRepo.mapMessage(row)
    await writeChange(db, {
      entity: 'message',
      entityId: row.id,
      op: 'upsert',
      conversationId: row.conversation_id,
      payload: mapped,
      actorId: input.userId,
    })
    await emitMessageUpdated(db, mapped)
  }

  return { content: userRow.content, userRow, branchKey }
}

/**
 * 密钥托管在服务端时由服务端调用上游。
 * 开了流式或自动分段时走 SSE 流式上游：逐字推送 ai.delta，
 * 分段切好一段就落库一条，客户端靠 message.created 实时看到每一段；
 * 两个开关都关时保持旧行为，拿到完整回复后延迟逐条落库。
 */
const runningGenerationRequests = new Map<
  string,
  { controller: AbortController; result: Promise<ServerGenerationResult> }
>()

function generationRequestKey(userId: string, conversationId: string, clientNonce: string): string {
  return JSON.stringify([userId, conversationId, clientNonce])
}

export function cancelServerGeneration(
  userId: string,
  conversationId: string,
  clientNonce: string,
): boolean {
  const entry = runningGenerationRequests.get(generationRequestKey(userId, conversationId, clientNonce))
  if (!entry) return false
  entry.controller.abort()
  return true
}

export function generateOnServer(
  db: DB,
  input: ServerGenerationInput,
): Promise<ServerGenerationResult> {
  const key = generationRequestKey(input.userId, input.conversationId, input.clientNonce)
  const existing = runningGenerationRequests.get(key)
  if (existing) return existing.result
  const controller = new AbortController()
  const result = enqueueGeneration(input.conversationId, async () => {
    const value = await runGenerationOnServer(db, input, controller.signal)
    if (input.mode === 'regenerate' && input.regenerateMessageId) {
      const target = await messagesRepo.findById(db, input.regenerateMessageId)
      if (target?.branch_key) {
        await messagesRepo.attachBranch(db, value.generationId, target.branch_key).catch(() => undefined)
      }
    }
    return value
  }).finally(() => runningGenerationRequests.delete(key))
  runningGenerationRequests.set(key, { controller, result })
  return result
}

async function userMessageForReplyRetry(db: DB, input: ServerGenerationInput): Promise<messagesRepo.MessageRow> {
  const row = input.retryUserMessageId
    ? await messagesRepo.findVisibleById(db, input.retryUserMessageId, input.userId)
    : undefined
  if (!row || row.deleted_at !== null || row.conversation_id !== input.conversationId ||
      row.sender_type !== SenderType.User || row.sender_id !== input.userId) {
    throw err.notFound('要重试的用户消息不存在')
  }
  // 不允许重放历史、重复回答或把已存下的半截回复再生成一遍。
  const next = await one<{ id: string }>(
    db,
    `SELECT id FROM messages WHERE conversation_id = ? AND seq > ? AND deleted_at IS NULL
       AND sender_type IN (?, ?)
       AND NOT EXISTS (SELECT 1 FROM message_user_deletions d WHERE d.message_id = messages.id AND d.user_id = ?)
       LIMIT 1`,
    [input.conversationId, row.seq, SenderType.User, SenderType.Ai, input.userId],
  )
  if (next) throw err.validation('只能重试尚未收到回复的最后一条消息')
  return row
}

function waitForDelivery(delay: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason)
    const stop = (): void => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', stop)
      resolve()
    }, delay)
    signal.addEventListener('abort', stop, { once: true })
  })
}

/** 多轮对话列表里全是「新对话」就没法挑，用用户的第一句话当标题 */
async function nameNewConversation(
  db: DB,
  userId: string,
  conversation: conversationsRepo.ConversationRow,
  content: string | null | undefined,
): Promise<conversationsRepo.ConversationRow> {
  if (conversation.type !== ConversationType.Ai) return conversation
  if (conversation.name !== assistantService.NEW_CONVERSATION_NAME) return conversation
  const text = (content ?? '').trim().replace(/\s+/g, ' ')
  if (!text) return conversation

  const renamed = await withTx(db, async (tx) => {
    const row = await conversationsRepo.update(tx, conversation.id, { name: text.slice(0, 24) })
    const mapped = conversationsRepo.mapConversation(row)
    await writeChange(tx, {
      entity: 'conversation',
      entityId: row.id,
      op: 'upsert',
      conversationId: row.id,
      payload: mapped,
      actorId: userId,
    })
    return row
  })
  await emitConversationUpdated(db, conversationsRepo.mapConversation(renamed))
  return renamed
}

/** 场外说明只给自己的普通 AI 场景发送；World 和内置助手沿用原路径。 */
export async function assertSceneNoteScope(db: DB, userId: string, conversationId: string): Promise<void> {
  const conv = await ownedConversation(db, userId, conversationId)
  const session = await aiRepo.findSession(db, conversationId)
  const personaId = session?.persona_id ?? conv.ai_persona_id
  const persona = personaId ? await aiRepo.findPersona(db, personaId) : undefined
  const worldActive = Boolean(session?.world_id && session?.actor_id) && await isNenoWorldEnabled(db, userId)
  if (!(await isRoleplayEnabled(db, userId)) || session?.chat_mode !== ChatMode.Roleplay ||
      worldActive || !persona || persona.is_assistant === 1 || persona.is_system === 1) {
    throw err.validation('只能在普通场景模式中添加场外说明')
  }
}

async function runGenerationOnServer(
  db: DB,
  input: ServerGenerationInput,
  signal: AbortSignal,
): Promise<ServerGenerationResult> {
  if (input.sceneNote) {
    if (!input.retryUserMessageId || input.systemNote || input.mode) throw err.validation('缺少本轮用户消息')
    await assertSceneNoteScope(db, input.userId, input.conversationId)
  }
  let conversation = await ownedConversation(db, input.userId, input.conversationId)
  // 占位标题的新对话在第一句话发出后换成这句本身，列表里才分得清谁是谁
  if (!input.sceneNote) conversation = await nameNewConversation(db, input.userId, conversation, input.content)

  // 幂等检查要在替换旧回复或验证重试目标之前：同一请求的重发不会重复改历史。
  if (!input.systemNote) {
    const previous = await aiRepo.findGenerationByNonce(db, input.conversationId, input.clientNonce)
    if (previous) return { generationId: previous.id, segments: previous.messageIds.length }
  }

  const regenerating = input.mode === 'regenerate'
  const continuing = input.mode === 'continue'
  const retrying = Boolean(input.retryUserMessageId)
  // HTTP 普通回合的 mode 默认是 reply，不是 undefined。
  const allowWorldResponse = !input.systemNote && !input.sceneNote && (!input.mode || input.mode === 'reply')
  if (retrying && (regenerating || continuing || input.systemNote)) {
    throw err.validation('无法在此生成模式重试用户消息')
  }
  const retrySource = retrying ? await userMessageForReplyRetry(db, input) : null
  if (input.sceneNote && retrySource) {
    conversation = await nameNewConversation(db, input.userId, conversation, retrySource.content)
  }
  const clientNonce = input.systemNote ? undefined : input.clientNonce
  let regeneratedContent: string | null = null
  if (regenerating && !signal.aborted) {
    const replaced = await replaceReplyForRegeneration(db, input)
    regeneratedContent = replaced.content
  }
  const skipUserMessage = regenerating || continuing || retrying
  const userText = retrySource?.content ?? regeneratedContent ?? input.content

  // 用户关掉扮演后一律按日常规则跑：会话行上的 chat_mode 保留原值不动，
  // 重新打开开关就能原样回到那段扮演。
  const roleplayOn = await isRoleplayEnabled(db, input.userId)

  // 老版本建出来的会话可能没有 ai_sessions 行，这里补建而不是直接报错
  let session = await aiRepo.findSession(db, input.conversationId)
  const personaId = session?.persona_id ?? conversation.ai_persona_id
  let persona = personaId ? await aiRepo.findPersona(db, personaId) : undefined
  if (!persona) {
    // 扮演开着时角色缺失就是真异常，照旧报「角色不存在」；
    // 关闭扮演后通用助手才是唯一对话对象，旧会话指向已删角色时兜底修回通用助手，
    // 不能让 Agent 模式因为历史角色被删而彻底聊不了。
    if (roleplayOn) throw err.notFound('角色不存在')
    const fallback = await assistantService.ensureAssistantPersona(db, input.userId)
    const repaired = await withTx(db, async (tx) => {
      if (session) {
        await run(
          tx,
          'UPDATE ai_sessions SET persona_id = ?, updated_at = ? WHERE conversation_id = ?',
          [fallback.id, Date.now(), input.conversationId],
        )
      }
      if (conversation.ai_persona_id !== fallback.id) {
        const updated = await one<conversationsRepo.ConversationRow>(
          tx,
          'UPDATE conversations SET ai_persona_id = ?, avatar_url = ?, updated_at = ? WHERE id = ? RETURNING *',
          [fallback.id, fallback.avatar_url, Date.now(), input.conversationId],
        )
        if (updated) {
          const mapped = conversationsRepo.mapConversation(updated)
          await writeChange(tx, {
            entity: 'conversation',
            entityId: updated.id,
            op: 'upsert',
            conversationId: updated.id,
            payload: mapped,
            actorId: input.userId,
          })
          return mapped
        }
      }
      return null
    })
    if (repaired) await emitConversationUpdated(db, repaired)
    persona = fallback
  }

  // 共享模式开启 = 自定义供应商整体禁用，无视会话/角色的旧 pin，一律服务器供应商；
  // 会话与角色都没 pin 服务商时，全局默认模型兜底，最后才是默认服务商
  const sharedOn = await aiRepo.isSharedModeEnabled(db)
  const settings = await aiRepo.readGlobalSettings(db, input.userId)
  let usingDefaultModel = false
  let providerId = sharedOn
    ? (await aiRepo.defaultProvider(db, aiRepo.SYSTEM_AI_OWNER_ID))?.id
    : (input.providerId ?? session?.provider_id ?? persona.provider_id ?? undefined)
  if (!providerId && !sharedOn) {
    if (settings.defaultModelProviderId) {
      providerId = settings.defaultModelProviderId
      usingDefaultModel = true
    } else {
      providerId = (await aiRepo.defaultProvider(db, input.userId))?.id
    }
  }
  if (!providerId) throw err.validation('请先配置 AI 服务商')

  const provider = await aiRepo.findProvider(db, providerId)
  if (!provider) throw err.notFound('服务商不存在')

  // 关闭的模型不可被选用：角色指定的模型或供应商主模型被停用时直接拒绝这轮回复
  const requestedModel =
    persona.model_override ?? (usingDefaultModel ? settings.defaultModel ?? provider.model : provider.model)
  if (!isModelEnabled(provider, requestedModel)) {
    throw err.validation(`模型 ${requestedModel} 已在 AI 设置里停用，请改用其它模型`)
  }

  if (!session) {
    await withTx(db, async (tx) =>
      aiRepo.createSession(tx, {
        conversationId: input.conversationId,
        personaId: persona.id,
        providerId,
        chatMode: initialChatMode(persona, roleplayOn),
      }),
    )
    session = await aiRepo.findSession(db, input.conversationId)
  }
  // 聊天按这次实际要用的模型选 Key；一把都没有就没必要继续往下走
  const apiKeys = await resolveProviderApiKeys(db, provider, requestedModel)
  if (apiKeys.length === 0) {
    throw err.validation(`服务商「${provider.name}」没有可用的 API Key，请先在设置里配置`)
  }

  // 先落用户消息，保证即使上游失败用户输入也不丢；
  // 回传工具结果时没有用户输入，跳过落库，模型仍能在本轮看到结果文本
  const userMessageId = retrySource?.id ??
    (input.systemNote || skipUserMessage || signal.aborted
      ? null
      : await appendUserMessage(db, input.conversationId, input.userId, input.content, input.clientNonce))

  // 用户是在引用某条历史消息后发问时，把被引原文一并交给模型
  const userRow = userMessageId ? await messagesRepo.findById(db, userMessageId) : undefined
  const quotedRow = userRow?.reply_to_id ? await messagesRepo.findVisibleById(db, userRow.reply_to_id, input.userId) : null
  const quoted =
    quotedRow && quotedRow.conversation_id === input.conversationId && !quotedRow.deleted_at
      ? quotedRow.content.trim().slice(0, 400)
      : null

  /* ------------------- World：世界状态与 @ 到的人物 ------------------- */

  /*
   * 会话接了 World 才有这一段。@ 到的 NPC 必须先应答，主角色随后才生成——
   * 因为主角色是在历史里读到 NPC 说了什么、交易成没成，而不是被"告知"一个结论。
   */
  const worldId = session?.world_id ?? null
  const worldActorId = session?.actor_id ?? null
  // 用户可能在设置里彻底关掉了 NenoWorld：关掉就不注入世界、也不挂工具，
  // 不然聊天里还会冒出位置、余额这些他明确不想看到的东西
  const nenoWorldOn = worldId ? await isNenoWorldEnabled(db, input.userId).catch(() => true) : false
  let worldContext: worldService.WorldContextBundle | null = null
  // 城镇概览：地方、店铺、居民。不做这块，角色只知道脚下这一格，
  // 用户提「河岸咖啡」时她连这个名字都没见过，只能现编。
  let worldAtlas: string | null = null
  let worldToolset: WorldToolset | null = null
  let worldActions: WorldActionJournal | null = null
  // 本轮 NPC 是否已经回过话：回了就不再让主角色重复回答同一句
  let sceneReplied = false
  let sceneProducedEvent = false
  /** 这轮真的开过口的 NPC：对话事件要把他们记成当事人 */
  const sceneSpoken: Array<{ id: string; name: string }> = []
  /** 生成结束后把「这里刚聊过什么」落成世界事件；没接世界时为空 */
  let recordTalk: (() => Promise<void>) | null = null

  if (nenoWorldOn && worldId && worldActorId && !signal.aborted && !input.systemNote && !skipUserMessage) {
    try {
      const ownerRow = await one<{ display_name: string }>(
        db,
        'SELECT display_name FROM users WHERE id = ?',
        [input.userId],
      )
      const userName = ownerRow?.display_name ?? '用户'
      const userActorId = await worldService.ensureUserActor(db, {
        worldId,
        ownerId: input.userId,
        userId: input.userId,
        name: userName,
      })

      worldActions = createWorldActionJournal(async (outcome) => {
        await appendSystemMessage(db, {
          conversationId: input.conversationId,
          senderType: 'system',
          type: 'system',
          content: `*${outcome.text}*`,
          ...(outcome.status === 'rejected' && outcome.suggestion === 'open_shops'
            ? { meta: { worldActionSuggestion: { kind: 'open_shops' as const, worldId } } } : {}),
        })
      })
      const mentioned = actorMentionsOf(userRow?.meta)

      /*
       * 位置兜底：模型不一定每次都调移动工具，但「我现在在哪」必须跟话对上。
       * 先用规则判一次去意，命中就直接走服务端的移动；模型随后再调也只是幂等。
       * 放在 @ 的 NPC 之前：人要先进店，店员才听得到你点单。
       */
      {
        const moved = await worldService
          .applyMoveIntent(db, {
            worldId,
            ownerId: input.userId,
            userId: input.userId,
            userActorId,
            companionId: worldActorId,
            text: input.content,
          })
          .catch(() => null)
        if (moved) await worldActions.record(moveOutcome(moved))
      }

      /*
       * 购买兜底：和移动同一个坑——「买」是关键写操作，不能靠模型自觉。
       * 站在店里说了「买瓶水」，这钱就该当场扣掉、货就该进背包。
       * 成交/失败都落一条系统消息：用户看得到账，被 @ 的店员在历史里读得到结果，
       * 于是它报价、收钱都以既成事实为准，不会再自己编一个「三块钱」。
       */
      {
        const bought = await worldService
          .applyPurchaseIntent(db, {
            worldId,
            userActorId,
            text: input.content,
            generationKey: `${input.conversationId}:${input.clientNonce}`,
            handledByActorId: mentioned.length === 1 ? mentioned[0]! : null,
          })
          .catch(() => null)
        if (bought) {
          const outcome = await worldActions.record(purchaseOutcome(bought.result, bought.currency, bought.productId))
          if (outcome.status === 'confirmed') sceneProducedEvent = true
        }
      }

      if (mentioned.length > 0) {
        const scene = await runSceneParticipants({
          db,
          conversationId: input.conversationId,
          ownerId: input.userId,
          userName,
          primaryName: persona.name,
          excludeMessageId: userMessageId,
          worldId,
          primaryActorId: worldActorId,
          userActorId,
          mentionActorIds: mentioned,
          content: input.content,
          provider,
          model: requestedModel,
          apiKeys,
          generationKey: `${input.conversationId}:${input.clientNonce}`,
          actionJournal: worldActions,
        })
        sceneReplied = scene.replied > 0
        sceneProducedEvent = scene.producedEvent || sceneProducedEvent
        sceneSpoken.push(...scene.spoken)
      }

      worldContext = await worldService.buildWorldContext(db, {
        ownerId: input.userId,
        worldId,
        actorId: worldActorId,
        budgetTokens: 700,
        includeAppointmentInvites: allowWorldResponse,
        includePrivateGiftNotes: true,
      })
      worldAtlas = await worldService
        .buildWorldAtlas(db, { ownerId: input.userId, worldId })
        .then((bundle) => bundle.text)
        .catch(() => null)
      worldToolset = buildWorldToolset({
        db,
        ownerId: input.userId,
        worldId,
        actorId: worldActorId,
        userActorId,
        companionCanLead: true,
        userText: input.content,
        allowAppointmentResponse: allowWorldResponse,
        allowAppointmentDraft: allowWorldResponse && !retrying,
        actionJournal: worldActions,
        generationKey: `${input.conversationId}:${input.clientNonce}`,
        onToolStatus: (tool, phase) => {
          void emitAiToolStatus(db, { conversationId: input.conversationId, tool, phase }).catch(() => {})
        },
      })

      // 这一轮说了什么要留在世界里：同一地点的其他角色才「听得见」，后续相遇时还能转述
      recordTalk = () =>
        worldService.recordWorldTalk(db, {
          ownerId: input.userId,
          worldId,
          anchorActorId: userActorId,
          speakers: [
            { id: userActorId, name: userName },
            { id: worldActorId, name: persona.name },
            ...sceneSpoken,
          ],
          topic: input.content,
        })

      // 有 NPC 真实回应、但这轮没有任何世界事件时，主角色不重复接话：
      // 她不是被 @ 的人，插一句只会把店员的回复淹掉，还白烧一次调用
      if (sceneReplied && !sceneProducedEvent) {
        void recordTalk().catch(() => undefined)
        const skipped = await aiRepo.createGeneration(db, {
          conversationId: input.conversationId,
          userId: input.userId,
          userMessageId: null,
          providerId: provider.id,
          personaId: persona.id,
          runLocation: 'server',
          model: requestedModel,
          clientNonce: input.clientNonce,
        })
        await aiRepo.finishGeneration(db, skipped, { status: 'done', messageIds: [] })
        return { generationId: skipped, segments: 0 }
      }
    } catch {
      // 世界状态取不到时降级为普通会话：聊天本身不能被世界拖垮
      worldContext = null
      worldToolset = null
    }
  }

  // 识图配置要先于图片上下文解析，其余上下文彼此无依赖
  const vision = await resolveVisionModel(db, provider, settings)

  // 历史窗口、记忆、日程、连接器、MCP、技能目录互不依赖，全部并发取，砍掉串行等待
  // 当前输入由 composeChatPrompt 统一追加一次，这里把它从 recent 里摘掉，
  // 否则模型会看到两遍同样的话（并发插入的 AI 消息也不影响这个判断）
  // 语音消息在历史里按占位注入：有转写（content）直接用，还没有转写时标注为语音
  // 条数上限来自用户设置：多取一条是为了把刚发出的这条过滤掉之后仍够数
  const historyLimit = Math.max(2, Math.round(settings.contextLimits.historyMessages))
  const recentPromise = loadRecentMessages(db, input.conversationId, historyLimit + 1, input.userId).then((rows) =>
    rows
      .filter((message) => !userMessageId || message.id !== userMessageId)
      .slice(-historyLimit)
      .map((message) =>
        message.type === 'voice' && !message.content.trim()
          ? { ...message, content: '[语音]（暂无转写）' }
          : message,
      ),
  )

  // 扮演会话不注入现实记忆与日程：连加载都省掉，避免白跑向量检索与无用的日程查询。
  // 通用助手永远按日常跑，不参与扮演。
  const roleplaySession =
    roleplayOn &&
    persona.is_assistant !== 1 &&
    aiRepo.toChatMode(session?.chat_mode) === ChatMode.Roleplay

  // 记忆上下文：常驻块（画像/摘要/高权重）进稳定区，相关块由本轮输入检索出来进易变区
  // 内置助手不接记忆：它谈的是设置，不该把用户的私事写进画像
  const memoryPromise = (async () =>
    persona.is_system === 1 || roleplaySession
      ? { profile: null, summaries: [], core: [], relevant: [] }
      : memoryService.loadMemory(db, {
          ownerId: input.userId,
          personaId: persona.id,
          conversationId: input.conversationId,
          query: userText,
          embedding: await resolveEmbeddingTarget(db, input.userId, provider),
        }))()

  const ownerPromise = one<{ display_name: string }>(
    db,
    'SELECT display_name FROM users WHERE id = ?',
    [input.userId],
  )

  // 图片上下文：配了识图模型就先转文字描述，没配就转成 data URL 直传主模型
  const imagePromise = recentPromise.then((rows) => prepareImageInput(db, vision, userRow, rows))

  // 角色日程：客户端打开会话时会确保已生成；这里只读，不阻塞回复
  // 通用助手是独立智能体，不该有「今天在做什么」的角色日程；扮演会话也不注入现实日程
  const schedulePromise =
    persona.is_assistant === 1 || roleplaySession
      ? Promise.resolve(undefined)
      : scheduleRepo.findSchedule(db, persona.id, localDayKey(Date.now(), TZ_OFFSET_MIN))

  // 连接器资料（网页搜索 / B 站视频 / 消息内链接正文）只进提示词，失败不影响回复
  const summaryModel = persona.model_override ?? provider.model
  const connectorPromise = buildConnectorContext(db, input.userId, userText, {
    onActionStart: (kind) => {
      emitAiConnectorStatus(db, { conversationId: input.conversationId, kind, phase: 'start' })
    },
    onActionDone: (action) => {
      emitAiConnectorStatus(db, {
        conversationId: input.conversationId,
        kind: action.kind,
        phase: 'done',
      })
    },
    summarize: async (prompt) => {
      // 压缩摘要是另一个模型，Key 也要按它自己绑定的来
      const result = await withProviderKey(db, provider, summaryModel, (key) =>
        callUpstream({
          baseUrl: provider.base_url,
          apiKey: key,
          model: summaryModel,
          temperature: 0.3,
          maxTokens: 900,
          messages: [{ role: 'user', content: prompt }],
          record: {
            db,
            ownerId: input.userId,
            conversationId: input.conversationId,
            personaId: persona.id,
            providerId: provider.id,
            kind: 'summary',
            refId: input.conversationId,
          },
        }),
      )
      return { text: result.content, model: summaryModel }
    },
  })

  // 通用助手不走角色扮演玩法：表情包只在角色模式下启用
  const stickersPromise =
    persona.is_assistant === 1 ? Promise.resolve([]) : aiStickerOptionsForPersona(db, persona)
  // 语音工具模式与 MCP/技能同属提示词附加项，一并并发
  const voicePromise = voiceProviderService.resolveVoice(db, input.userId)
  // MCP 工具集：逐服务器连接列工具，失败的服务器静默跳过
  const mcpPromise = mcpService.buildToolset(db, input.userId)
  // 连接器工具集：只有调用方式为 tool 的连接器才注册成 function calling 工具
  const pendingVoices: string[] = []
  const connectorToolsPromise = buildConnectorToolset(db, input.userId, {
    onActionStart: (kind) => {
      emitAiConnectorStatus(db, { conversationId: input.conversationId, kind, phase: 'start' })
    },
    onActionDone: (action) => {
      emitAiConnectorStatus(db, {
        conversationId: input.conversationId,
        kind: action.kind,
        phase: 'done',
      })
    },
    // 语音在生成结束后统一合成落库，避免打断主线回复
    onVoiceRequest: (text) => {
      if (!pendingVoices.includes(text)) pendingVoices.push(text)
    },
  })
  // 语音设置独立注册 send_voice；老 MiMo 连接器的同名工具由 connectorTools 注册，
  // 通过名字去重保证模型只看到一份
  const voiceToolsPromise = voiceProviderService.buildVoiceToolset(db, input.userId, (text) => {
    if (!pendingVoices.includes(text)) pendingVoices.push(text)
  })
  // 图像生成工具：所有会话统一注册，未配置时工具集为空，模型看不到它
  const imageToolsPromise = buildImageToolset(db, input.userId)
  const imageSettingsPromise = getImageSettings(db, input.userId)
  // 技能目录只注入名字+描述，正文留给 read_skill 按需读取
  const skillsPromise = skillsRepo.listEnabledSkills(db, input.userId)

  const [
    recent,
    memory,
    owner,
    imageInput,
    scheduleRow,
    connector,
    stickers,
    voiceRuntime,
    mcpToolset,
    connectorTools,
    voiceToolset,
    imageToolset,
    imageSettings,
    enabledSkills,
  ] = await Promise.all([
    recentPromise,
    memoryPromise,
    ownerPromise,
    imagePromise,
    schedulePromise,
    connectorPromise,
    stickersPromise,
    voicePromise,
    mcpPromise,
    connectorToolsPromise,
    voiceToolsPromise,
    imageToolsPromise,
    imageSettingsPromise,
    skillsPromise,
  ])

  // 全局设置在服务商解析时已读出：关系开关要参与 prompt 组装，分段/流式规则在后面用
  // 时间一律按客户端时区渲染：服务端容器多是 UTC，用进程时区会把晚上说成白天
  const tzOffset = input.tzOffset ?? TZ_OFFSET_MIN

  const voiceBlock = keywordVoiceBlock(voiceRuntime)
  // 关键词匹配的原文：语音用转写文本，系统备注（主动消息等）没有用户输入
  const keywordUserText =
    input.systemNote ??
    (userRow?.type === 'voice'
      ? userText.trim() || userRow.content.trim()
      : userText)
  const imageBlock = imageKeywordBlock(imageSettings, keywordUserText)
  const spokenInput = userRow?.type === 'voice'
    ? userText.trim() || userRow.content.trim() || '[语音]（暂无转写，用户刚发来一条语音消息）'
    : userText
  const { messages: chatMessages, memoryItemIds } = composeChatPrompt({
    persona: aiRepo.mapPersona(persona),
    memory,
    recent,
    // 用户发的是语音时，输入用转写文本：优先本轮正文，其次库里已转写好的消息内容，
    // 都没有才给占位说明，模型不至于对着空输入胡编
    userInput: input.systemNote ?? (input.sceneNote
      ? `[场外说明：仅用于调整本轮回复，不是角色台词或已经发生的剧情；不要复述或记忆说明。]\n${input.sceneNote}\n[以下才是本轮场景消息]\n${spokenInput}`
      : spokenInput),
    userName: owner?.display_name ?? '用户',
    quoted,
    userImages: imageInput.userImages,
    includeImages: imageInput.includeImages,
    stickers,
    voiceBlock,
    imageBlock,
    skillCatalog: enabledSkills.length > 0 ? skillService.renderSkillCatalog(enabledSkills) : null,
    schedule: scheduleRow ? scheduleRepo.mapSchedule(scheduleRow) : null,
    scheduleNowMinutes: minutesOfDay(Date.now(), tzOffset),
    connectorContext: connector.context,
    connectorFetchContext: connector.fetchContext,
    worldContext: worldContext?.text ?? null,
    worldActionOutcomes: worldContext ? worldActions?.prompt() : null,
    worldAtlas,
    worldClockLabel: worldContext?.clockLabel ?? null,
    currentScene: roleplaySession && !input.systemNote && !(nenoWorldOn && worldId && worldActorId)
      ? session?.current_scene ?? null
      : null,
    relationshipEnabled: settings.relationshipEnabled,
    // 模式读会话行：切换开关后下一轮立刻生效，不必重建会话；通用助手永远走日常
    chatMode: roleplaySession ? ChatMode.Roleplay : ChatMode.Daily,
    tzOffsetMinutes: tzOffset,
    contextLimits: settings.contextLimits,
  })

  /* ----------------- MCP 工具、连接器工具与技能目录（function calling） ----------------- */

  const genTools: ChatToolDef[] = [...mcpToolset.tools, ...connectorTools.tools, ...imageToolset.tools]
  for (const tool of voiceToolset.tools) {
    if (!genTools.some((existing) => existing.function.name === tool.function.name)) genTools.push(tool)
  }
  if (worldToolset) genTools.push(...worldToolset.tools)
  if (enabledSkills.length > 0) genTools.push(skillService.READ_SKILL_TOOL_DEF)
  const connectorToolNames = new Set(connectorTools.tools.map((tool) => tool.function.name))
  const voiceToolNames = new Set(voiceToolset.tools.map((tool) => tool.function.name))
  const worldToolNames = new Set(worldToolset?.tools.map((tool) => tool.function.name) ?? [])
  const imageToolNames = new Set(imageToolset.tools.map((tool) => tool.function.name))

  // 内置 read_skill、连接器、图像生成、World 与 MCP 工具统一走这一个执行入口
  const executeTool = async (name: string, argsJson: string): Promise<string> => {
    if (name === skillService.READ_SKILL_TOOL_DEF.function.name) {
      let wanted = ''
      try {
        wanted = String((JSON.parse(argsJson || '{}') as { name?: unknown }).name ?? '')
      } catch {
        /* 参数不合法时保持空串，走未找到分支 */
      }
      const content = await skillService.resolveSkillContent(db, input.userId, wanted)
      return content ?? `没有找到名为「${wanted.trim() || '（空）'}」的技能，可用技能以系统提示词目录为准`
    }
    if (imageToolNames.has(name)) {
      return imageToolset.call(name, argsJson, {
        conversationId: input.conversationId,
        ownerId: input.userId,
        generationId,
        memoryGenerationId: generationId,
        personaId: persona.id,
        model,
        itemIndex: 0,
        totalSegments: 1,
      })
    }
    if (connectorToolNames.has(name)) return connectorTools.call(name, argsJson)
    if (voiceToolNames.has(name)) return voiceToolset.call(name, argsJson)
    if (worldToolNames.has(name) && worldToolset) return worldToolset.call(name, argsJson)
    return mcpToolset.call(name, argsJson)
  }
  const onToolStatus = (tool: string, phase: 'start' | 'done'): void => {
    // 推给客户端的是展示名：内置工具用中文，MCP 工具用服务器上的原始名
    const label =
      tool === skillService.READ_SKILL_TOOL_DEF.function.name
        ? '读取技能'
        : imageToolNames.has(tool)
          ? imageToolset.labelOf(tool)
          : worldToolNames.has(tool) && worldToolset
            ? worldToolset.labelOf(tool)
            : connectorToolNames.has(tool)
              ? connectorTools.labelOf(tool)
              : mcpToolset.labelOf(tool)
    const category = voiceToolNames.has(tool)
      ? 'voice'
      : imageToolNames.has(tool)
        ? 'image'
        : 'tool'
    void emitAiToolStatus(db, { conversationId: input.conversationId, tool: label, phase, category }).catch(() => {})
  }
  const onToolCall = (
    tool: string,
    argsJson: string,
    status: 'done' | 'error',
    detail?: string | null,
  ): void => {
    void debugRepo.insertToolCall(db, {
      generationId,
      ownerId: input.userId,
      name: tool,
      args: argsJson || null,
      status,
      detail: detail ?? null,
    }).catch(() => {})
  }

  /** 关键词模式与工具模式执行过的连接器动作，统一挂到消息 meta */
  const connectorActions = (): ConnectorActionMeta[] => [...connector.actions, ...connectorTools.actions()]

  const rule: SegmentRule = {
    // 助手回复整轮出完再解析指令，不切段也不走流式，避免指令块在气泡里闪现
    enabled: persona.is_system === 1 ? false : settings.segmentEnabled,
    pattern: settings.segmentPattern,
  }
  const model = persona.model_override ?? provider.model

  // 组装上下文期间，其他设备仍可能送来下一条消息；开工前再确认一次。
  if (retrySource && !signal.aborted) await userMessageForReplyRetry(db, input)
  const generationId = await aiRepo.createGeneration(db, {
    conversationId: input.conversationId,
    userId: input.userId,
    userMessageId,
    providerId: provider.id,
    personaId: persona.id,
    runLocation: 'server',
    model,
    clientNonce: clientNonce ?? null,
    memoryItemIds,
  })

  const terminal = { generationId, conversationId: input.conversationId, clientNonce: input.clientNonce }
  const finishCancelled = async (messageIds: string[]): Promise<void> => {
    await aiRepo.finishGeneration(db, generationId, { status: 'cancelled', messageIds })
    await emitAiDone(db, { ...terminal, cancelled: true, messageIds, model })
  }
  const finishFailed = async (error: unknown, messageIds: string[]): Promise<void> => {
    const message = error instanceof Error ? error.message : '上游失败'
    const normalized = normalizeError(error)
    await aiRepo.finishGeneration(db, generationId, { status: 'error', error: message, messageIds })
    await emitAiError(db, {
      ...terminal, messageIds, code: 'UPSTREAM_AI_ERROR', message,
      upstreamStatus: normalized.upstreamStatus,
      details: typeof normalized.details === 'string' ? normalized.details : undefined,
    })
  }

  const syncCompletedWorldReturn = async (reply: string): Promise<void> => {
    const originId = worldContext?.self.locationId
    const userActorId = worldContext?.userActorId
    if (
      !worldId || !worldActorId || !originId || !userActorId || !worldToolset || signal.aborted ||
      isOtherOnlyMove(input.content) || isDeferredWorldMove(input.content) ||
      /(?:不想|不要|不肯|暂时不|先不)回家/.test(input.content) ||
      worldActions?.hasRejected('move') ||
      worldToolset.actions().some((action) => action.name === 'move_to_location')
    ) return
    const moved = await worldService.applyCompletedHomeReturn(db, {
      worldId,
      ownerId: input.userId,
      userActorId,
      companionId: worldActorId,
      originId,
      text: reply,
      signal,
    }).catch(() => null)
    if (moved?.movedNames.length === 2) await worldActions?.record(moveOutcome(moved))
  }

  // 流式开关与自动分段任一开启就走流式上游：
  // 前者为了逐字打字气泡，后者为了「切好一段就立刻发出一段」
  if (persona.is_system === 1 || (!settings.streamEnabled && !settings.segmentEnabled)) {
    let result: UpstreamResult
    try {
      result = await runToolLoop({
        db,
        signal,
        apiKeys,
        baseUrl: provider.base_url,
        model,
        temperature: persona.temperature ?? provider.temperature,
        maxTokens: provider.max_tokens,
        messages: chatMessages,
        tools: genTools,
        executeTool,
        onToolStatus,
        onToolCall,
        record: {
          db,
          ownerId: input.userId,
          conversationId: input.conversationId,
          personaId: persona.id,
          providerId: provider.id,
          kind: 'chat',
          refId: generationId,
        },
      })
    } catch (e) {
      if (signal.aborted) {
        await finishCancelled([])
        return { generationId, segments: 0 }
      }
      await finishFailed(e, [])
      throw e
    }
    const reply = result.content

    const segments = splitSegments(reply, rule, { preserveActions: roleplaySession })
    // send_voice 登记的语音排在文字分段之后，各自成为独立的语音消息
    const deliveries: Array<{ kind: 'text' | 'voice'; content: string }> = [
      ...segments.map((content) => ({ kind: 'text' as const, content })),
      ...pendingVoices.splice(0).map((content) => ({ kind: 'voice' as const, content })),
    ]
    const deliveredIds: string[] = []
    try {
      for (const [index, item] of deliveries.entries()) {
        if (index > 0) await waitForDelivery(segmentDelay(item.content), signal)
        signal.throwIfAborted()
        const options = {
          generationId,
          memoryGenerationId: generationId,
          index,
          personaId: persona.id,
          model,
          totalSegments: deliveries.length,
          connector: connectorActions(),
        }
        const voice = item.kind === 'voice'
          ? await voiceService.appendVoiceMessage(db, {
              ...options, conversationId: input.conversationId, ownerId: input.userId, text: item.content,
            })
          : null
        if (!voice) signal.throwIfAborted()
        const message = voice ?? await appendAiSegment(db, input.conversationId, {
          ...options, content: item.content,
        })
        deliveredIds.push(message.id)
        await aiRepo.trackGenerationMessages(db, generationId, deliveredIds)
      }
      signal.throwIfAborted()
      await syncCompletedWorldReturn(reply)
      await aiRepo.finishGeneration(db, generationId, {
        status: 'done',
        messageIds: deliveredIds,
        promptTokens: result.usage?.promptTokens ?? null,
        completionTokens: result.usage?.completionTokens ?? null,
      })
      await emitAiDone(db, { ...terminal, messageIds: deliveredIds, model })
      if (deliveredIds.length > 0) {
        void compactMemoryAfterGeneration(db, {
          conversationId: input.conversationId, userId: input.userId, persona, provider,
          userName: owner?.display_name ?? '用户',
        })
        void recordTalk?.().catch(() => undefined)
      }
    } catch (e) {
      if (signal.aborted) {
        await finishCancelled(deliveredIds)
      } else {
        await finishFailed(e, deliveredIds)
        throw e
      }
    }
    return { generationId, segments: deliveredIds.length }
  }

  /* ----------------------- 流式模式：边生成边下发 ----------------------- */

  const messageIds: string[] = []
  let segIndex = 0
  let pending = ''
  let firstTokenMarked = false

  // 落库按切出的顺序串行执行，切段只负责排程，结果统一在流结束后等待
  let appendChain: Promise<void> = Promise.resolve()
  let appendError: unknown = null

  // 逐字增量做节流：把上游的小片段攒 60ms 再推，避免 WS 被刷屏
  let pendingDelta = ''
  let deltaTimer: ReturnType<typeof setTimeout> | null = null
  const flushDelta = (): void => {
    if (!pendingDelta) return
    const text = pendingDelta
    pendingDelta = ''
    void (async () => {
      await emitAiDelta(db, {
        ...terminal,
        index: segIndex,
        delta: text,
      })
    })().catch(() => {})
  }
  const emitDelta = (delta: string): void => {
    pendingDelta += delta
    if (deltaTimer === null) {
      deltaTimer = setTimeout(() => {
        deltaTimer = null
        flushDelta()
      }, 60)
    }
  }

  const appendReady = async (segments: string[], startIndex: number): Promise<void> => {
    for (let i = 0; i < segments.length; i++) {
      const message = await appendAiSegment(db, input.conversationId, {
        generationId,
        memoryGenerationId: generationId,
        index: startIndex + i,
        content: segments[i]!,
        model,
        personaId: persona.id,
        connector: connectorActions(),
      })
      messageIds.push(message.id)
      await aiRepo.trackGenerationMessages(db, generationId, messageIds)
    }
  }

  /** 切缓冲：能切就先清客户端气泡、发 ai.segment、再把正式段落落库下发 */
  const cutPending = (finished: boolean): void => {
    const { ready, rest } = cutStreamingSegments(pending, rule, finished, {
      preserveActions: roleplaySession,
    })
    if (ready.length === 0) return
    pending = rest
    if (deltaTimer !== null) {
      clearTimeout(deltaTimer)
      deltaTimer = null
    }
    pendingDelta = ''
    const startIndex = segIndex
    segIndex += ready.length
    for (let i = 0; i < ready.length; i++) {
      void (async () => {
        await emitAiSegment(db, {
          ...terminal,
          index: startIndex + i,
          // 表情、语音与生图标记都在落库时才拆成真正的消息，实时气泡里不能露出原始标记
          text: stripVoiceMarkers(stripStickerMarkers(stripImageMarkers(stripPlaceholderNotes(ready[i]!)))),
        })
      })().catch(() => {})
    }
    appendChain = appendChain
      .then(() => appendReady(ready, startIndex))
      .catch((e) => {
        if (appendError === null) appendError = e
      })
  }

  try {
    const { usage, content: reply } = await runToolLoop({
      db,
      signal,
      apiKeys,
      baseUrl: provider.base_url,
      model,
      temperature: persona.temperature ?? provider.temperature,
      maxTokens: provider.max_tokens,
      messages: chatMessages,
      tools: genTools,
      executeTool,
      onToolStatus,
      onToolCall,
      onDelta: (delta) => {
        if (signal.aborted) return
        pending += delta
        // 扮演模式统一成单星号动作：模型偶发写成 **动作** 时先归一化，
        // 否则流式切点会落在双星号中间，落库后斜体标记只剩半截
        if (roleplaySession) pending = pending.replace(/\*\*/g, '*')
        if (settings.streamEnabled) {
          if (!firstTokenMarked) {
            firstTokenMarked = true
            void aiRepo.markGenerationFirstToken(db, generationId).catch(() => {})
          }
          emitDelta(delta)
        }
        cutPending(false)
      },
      record: {
        db,
        ownerId: input.userId,
        conversationId: input.conversationId,
        personaId: persona.id,
        providerId: provider.id,
        kind: 'chat',
        refId: generationId,
      },
    })
    cutPending(true)
    flushDelta()
    await appendChain
    if (appendError !== null) throw appendError

    signal.throwIfAborted()

    // send_voice 登记的语音排在所有文字分段之后；合成失败降级为文字
    const voices = pendingVoices.splice(0)
    for (let i = 0; i < voices.length; i++) {
      signal.throwIfAborted()
      const index = segIndex + i
      const voiceMessage = await voiceService.appendVoiceMessage(db, {
        conversationId: input.conversationId,
        ownerId: input.userId,
        text: voices[i]!,
        generationId,
        memoryGenerationId: generationId,
        index,
        personaId: persona.id,
        model,
        connector: connectorActions(),
      })
      if (voiceMessage) {
        messageIds.push(voiceMessage.id)
        continue
      }
      const fallback = await appendAiSegment(db, input.conversationId, {
        generationId,
        memoryGenerationId: generationId,
        index,
        content: voices[i]!,
        model,
        personaId: persona.id,
        connector: connectorActions(),
      })
      messageIds.push(fallback.id)
    }

    signal.throwIfAborted()
    await syncCompletedWorldReturn(reply)
    await aiRepo.finishGeneration(db, generationId, {
      status: 'done',
      messageIds,
      promptTokens: usage?.promptTokens ?? null,
      completionTokens: usage?.completionTokens ?? null,
    })
    await emitAiDone(db, { ...terminal, messageIds, model })
    // 全部段落落库后异步压缩记忆；失败不影响这轮回复
    void compactMemoryAfterGeneration(db, {
      conversationId: input.conversationId,
      userId: input.userId,
      persona,
      provider,
      userName: owner?.display_name ?? '用户',
    })
    void recordTalk?.().catch(() => undefined)
  } catch (e) {
    if (signal.aborted) {
      // 留下用户已经看到的这一截文字；其余未生成、未投递内容不再补发。
      if (settings.streamEnabled) cutPending(true)
      await appendChain
      await finishCancelled(messageIds)
    } else {
      await appendChain
      await finishFailed(e, messageIds)
      throw e
    }
  } finally {
    if (deltaTimer !== null) clearTimeout(deltaTimer)
  }

  return { generationId, segments: signal.aborted ? messageIds.length : Math.max(messageIds.length, 1) }
}

async function appendUserMessage(
  db: DB,
  conversationId: string,
  userId: string,
  content: string,
  clientNonce: string,
): Promise<string> {
  const existing = await messagesRepo.findByNonce(db, userId, clientNonce)
  if (existing) return existing.id

  /**
   * 兜底：客户端已经用另一个 nonce 把这句话发出来了（旧版本、并发重试等），
   * 再插一条就会在历史里出现两份。15 秒内同会话、同发送者、同内容视为同一条。
   * 正常客户端会先 findByNonce 命中，走不到这里。
   */
  const duplicate = await one<{ id: string }>(
    db,
    `SELECT id FROM messages
       WHERE conversation_id = ? AND sender_id = ? AND sender_type = 'user'
         AND deleted_at IS NULL AND content = ? AND created_at >= ?
         AND NOT EXISTS (SELECT 1 FROM message_user_deletions d WHERE d.message_id = messages.id AND d.user_id = ?)
       ORDER BY seq DESC LIMIT 1`,
    [conversationId, userId, content, Date.now() - 15_000, userId],
  )
  if (duplicate) return duplicate.id

  const seq = await conversationsRepo.nextSeq(db, conversationId)
  const ts = Date.now()
  const row = await messagesRepo.insert(db, {
    conversationId,
    senderId: userId,
    senderType: 'user',
    type: 'text',
    content,
    meta: null,
    seq,
    clientNonce,
    createdAt: ts,
  })
  await conversationsRepo.touchLastMessage(db, conversationId, row.id, ts)
  const message = messagesRepo.mapMessage(row)
  await writeChange(db, {
    entity: 'message',
    entityId: row.id,
    op: 'upsert',
    conversationId,
    payload: message,
    actorId: userId,
  })
  await emitMessageCreated(db, message, clientNonce)
  return row.id
}

async function loadRecentMessages(db: DB, conversationId: string, limit: number, userId: string): Promise<Message[]> {
  const rows = await messagesRepo.page(db, { conversationId, limit, before: null, after: null, visibleToUserId: userId })
  return rows.reverse().map(messagesRepo.mapMessage)
}

/* ------------------------------- 图片识图 ------------------------------- */

const VISION_PROMPT =
  '请客观描述这张图片的内容：主体、场景、画面里的文字等关键信息。' +
  '不超过 120 字，这段描述会交给另一个无法看图的 AI 用于回复用户。' +
  '直接输出描述正文，不要任何开场白或解释。'

/** 解析出的识图调用参数：服务商与模型名，密钥在调用时按模型现选 */
export interface VisionBundle {
  provider: aiRepo.ProviderRow
  model: string
}

/**
 * 解析识图模型：全局设置优先（可指定服务商），未设置时回落到服务商上的识图模型。
 * 返回 null 表示没配识图模型，图片改为直传主模型。
 */
export async function resolveVisionModel(
  db: DB,
  provider: aiRepo.ProviderRow,
  settings: AiGlobalSettings,
): Promise<VisionBundle | null> {
  let row = provider
  let model: string | null = provider.vision_model
  if (settings.visionModel) {
    model = settings.visionModel
    if (settings.visionModelProviderId) {
      row = (await aiRepo.findProvider(db, settings.visionModelProviderId)) ?? provider
    }
  }
  if (!model) return null
  return { provider: row, model }
}

/**
 * 场景专用模型解析：设置里配了（可指定服务商）就用它，否则返回 null 表示沿用原有解析链。
 * 记忆压缩、动态生成这类场景模型都走这里。
 */
export async function resolveScenarioModel(
  db: DB,
  fallback: aiRepo.ProviderRow,
  providerId: string | null | undefined,
  model: string | null | undefined,
): Promise<{ provider: aiRepo.ProviderRow; model: string } | null> {
  if (!model) return null
  const provider = providerId ? ((await aiRepo.findProvider(db, providerId)) ?? fallback) : fallback
  return { provider, model }
}

/** 把落盘的附件读成 base64 data URL，供识图模型或多模态主模型直接消费 */
function imageDataUrl(row: attachmentsRepo.AttachmentRow): string | null {
  try {
    const buffer = fs.readFileSync(path.join(dataDir(), 'files', row.storage_key))
    return `data:${row.mime};base64,${buffer.toString('base64')}`
  } catch {
    return null
  }
}

/** 用识图模型描述一张图片；结果按 sha256 缓存，同图不重复调用上游 */
async function describeAttachment(
  db: DB,
  vision: VisionBundle,
  attachmentId: string,
): Promise<string | null> {
  const row = await attachmentsRepo.findById(db, attachmentId)
  if (!row || !IMAGE_MIME.has(row.mime)) return null

  const cached = await aiRepo.findImageDescription(db, row.sha256)
  if (cached) return cached

  const dataUrl = imageDataUrl(row)
  if (!dataUrl) return null

  const description = (
    await withProviderKey(db, vision.provider, vision.model, (apiKey) =>
      callUpstream({
        baseUrl: vision.provider.base_url,
        apiKey,
        model: vision.model,
        temperature: 0.2,
        maxTokens: 400,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: VISION_PROMPT },
              { type: 'image_url', image_url: { url: dataUrl } },
            ],
          },
        ],
        record: {
          db,
          ownerId: vision.provider.owner_id,
          providerId: vision.provider.id,
          kind: 'vision',
          refId: attachmentId,
        },
      }),
    )
  )
    .content.trim()
    .slice(0, 1000)
  if (!description) return null

  await aiRepo.saveImageDescription(db, row.sha256, description, vision.model)
  return description
}

/** 把描述写回消息 meta 的 attachments，其他设备通过同步拿到同一份 */
async function writeAttachmentDescriptions(
  db: DB,
  message: Message,
  descriptions: Record<string, string>,
): Promise<void> {
  const attachments = message.meta?.attachments
  if (!attachments) return
  let changed = false
  for (const attachment of attachments) {
    const description = descriptions[attachment.id]
    if (description && attachment.description !== description) {
      attachment.description = description
      changed = true
    }
  }
  if (!changed) return
  await run(db, 'UPDATE messages SET meta = ? WHERE id = ?', [JSON.stringify(message.meta), message.id])
  await writeChange(db, {
    entity: 'message',
    entityId: message.id,
    op: 'upsert',
    conversationId: message.conversationId,
    payload: message,
  })
}

function imageRefsOf(message: Message | null | undefined): string[] {
  return (message?.meta?.attachments ?? [])
    .filter((a) => a.kind === 'image')
    .map((a) => a.id)
}

/**
 * 组装本次输入的图片上下文。
 * 配了识图模型：当前与最近消息里的图片全部补齐描述（缓存命中不再调上游），
 * 描述以文字注记进入提示词；没配：把本次的图片转成 data URL 直传主模型。
 */
async function prepareImageInput(
  db: DB,
  vision: VisionBundle | null,
  userRow: messagesRepo.MessageRow | null | undefined,
  recent: Message[],
): Promise<{ userImages: TurnImage[]; includeImages: boolean }> {
  const userMessage = userRow ? messagesRepo.mapMessage(userRow) : null

  if (vision) {
    // 待识图的图片：当前消息优先，其次近窗历史里还没有描述的
    const pending = new Map<string, { message: Message; attachmentId: string }>()
    for (const message of [userMessage, ...recent]) {
      if (!message) continue
      for (const attachmentId of imageRefsOf(message)) {
        const ref = message.meta?.attachments?.find((a) => a.id === attachmentId)
        if (ref?.description?.trim()) continue
        pending.set(attachmentId, { message, attachmentId })
      }
    }
    for (const { message, attachmentId } of pending.values()) {
      const description = await describeAttachment(db, vision, attachmentId).catch(
        () => null,
      )
      if (!description) continue
      const ref = message.meta?.attachments?.find((a) => a.id === attachmentId)
      if (ref) ref.description = description
      await writeAttachmentDescriptions(db, message, { [attachmentId]: description })
    }

    const userImages = imageRefsOf(userMessage).map((attachmentId) => ({
      dataUrl: '',
      description:
        userMessage?.meta?.attachments?.find((a) => a.id === attachmentId)?.description ?? null,
    }))
    return { userImages, includeImages: false }
  }

  // 没配识图模型：本次图片转 data URL 直传，主模型不支持多模态时会自己报错
  const userImages: TurnImage[] = []
  for (const attachmentId of imageRefsOf(userMessage)) {
    const row = await attachmentsRepo.findById(db, attachmentId)
    const dataUrl = row ? imageDataUrl(row) : null
    if (dataUrl) userImages.push({ dataUrl, description: null })
  }
  return { userImages, includeImages: true }
}

/* ---------------------------- 表情包情绪分析 ---------------------------- */

const STICKER_TAG_PROMPT =
  '这是聊天软件里的一张表情包。请判断它表达的主要情绪，从下面的英文情绪词里选最贴切的一个：\n' +
  `${STICKER_EMOTIONS.map((item) => `${item.word}（${item.label}）`).join('、')}\n` +
  '只输出这个英文单词，不要任何解释或标点。'

/**
 * 按角色取提示词里的表情清单：角色配了 stickerPackIds 白名单时只在白名单分组里挑，
 * 没配（null）则沿用全部授权分组。群聊与私聊的提示词共用这一个口径。
 */
export async function aiStickerOptionsForPersona(
  db: DB,
  persona: aiRepo.PersonaRow,
): Promise<Array<{ id: string; emotion: string }>> {
  const packFilter = aiRepo.parseStickerPackIds(persona.sticker_pack_ids)
  const rows = await stickersRepo.listAiStickers(db, persona.owner_id, packFilter)
  const out: Array<{ id: string; emotion: string }> = []
  for (const row of rows) {
    const emotion = stickerEmotionOfKeywords(row.keywords)
    if (emotion) out.push({ id: row.id, emotion })
  }
  return out
}

/** 落库校验用的有效表情 id 集合，口径与 aiStickerOptionsForPersona 一致 */
export async function aiEnabledStickerIds(db: DB, persona: aiRepo.PersonaRow): Promise<Set<string>> {
  const packFilter = aiRepo.parseStickerPackIds(persona.sticker_pack_ids)
  const rows = await stickersRepo.listAiStickers(db, persona.owner_id, packFilter)
  return new Set(rows.map((row) => row.id))
}

/**
 * 服务端识图分析一张表情包的情绪词，结果覆写 keywords。
 * 需要服务商配了识图模型。
 */
export async function analyzeStickerOnServer(db: DB, userId: string, stickerId: string): Promise<string[]> {
  const sticker = await stickersRepo.findSticker(db, stickerId)
  if (!sticker || !sticker.attachment_id) throw err.notFound('表情不存在')
  const pack = await stickersRepo.findPack(db, sticker.pack_id)
  if (!pack || pack.owner_id !== userId) throw err.forbidden('无权操作该表情')

  const attachment = await attachmentsRepo.findById(db, sticker.attachment_id)
  if (!attachment) throw err.notFound('表情文件不存在')

  // 共享模式开启 = 只在服务器供应商里找识图；关闭 = 只在用户自己的里找
  const visionScanOwner = (await aiRepo.isSharedModeEnabled(db))
    ? aiRepo.SYSTEM_AI_OWNER_ID
    : userId
  const provider = (await aiRepo.listProviders(db, visionScanOwner)).find(
    (row) => row.vision_model,
  )
  if (!provider) {
    throw err.validation('没有可用的识图模型：请给服务商配置识图模型')
  }

  const dataUrl = imageDataUrl(attachment)
  if (!dataUrl) throw err.validation('表情文件读取失败')

  const raw = (
    await withProviderKey(db, provider, provider.vision_model, (apiKey) =>
      callUpstream({
        baseUrl: provider.base_url,
        apiKey,
        model: provider.vision_model!,
        temperature: 0.2,
        maxTokens: 120,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: STICKER_TAG_PROMPT },
              { type: 'image_url', image_url: { url: dataUrl } },
            ],
          },
        ],
        record: {
          db,
          ownerId: userId,
          providerId: provider.id,
          kind: 'vision',
          refId: stickerId,
        },
      }),
    )
  )
    .content
    .trim()

  const emotion = parseStickerEmotionOutput(raw)
  if (!emotion) throw err.upstreamAi('识图模型没有返回有效的情绪词')

  await stickersRepo.updateStickerKeywords(db, stickerId, [emotion])
  return [emotion]
}

/** 上游返回的真实 token 用量；上游不给时字段为 null */
export interface UpstreamUsage {
  promptTokens: number | null
  completionTokens: number | null
  cachedTokens: number | null
}

/**
 * 校验用户配置的 AI 上游地址，防止通过 baseUrl 打内网/云元数据。
 * 本地模型（ollama 等）需设置 ALLOW_PRIVATE_AI_ENDPOINT=true 才放行私网。
 */
async function assertAiUpstreamUrl(raw: string): Promise<void> {
  try {
    await assertPublicUrl(raw, { allowPrivate: allowPrivateAiEndpoint })
  } catch (e) {
    throw err.validation(e instanceof Error ? e.message : 'AI 上游地址不合法')
  }
}

export interface UpstreamResult {
  content: string
  usage: UpstreamUsage | null
  /** 上游要求执行的函数调用；空（含 undefined）表示这是最终回复 */
  toolCalls?: ChatToolCall[]
}

/** 传入后这次调用的 usage 会写进 ai_usage_log，供调试模式聚合 */
export interface UpstreamRecordContext {
  db: DB
  ownerId: string
  conversationId?: string | null
  personaId?: string | null
  providerId?: string | null
  kind: AiUsageKind
  refId?: string | null
}

interface UpstreamUsagePayload {
  usage?: {
    prompt_tokens?: unknown
    completion_tokens?: unknown
    cached_tokens?: unknown
    prompt_tokens_details?: { cached_tokens?: unknown }
  } | null
}

function parseUpstreamUsage(payload: UpstreamUsagePayload): UpstreamUsage | null {
  const usage = payload.usage
  if (!usage) return null
  const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null)
  const promptTokens = num(usage.prompt_tokens)
  const completionTokens = num(usage.completion_tokens)
  const cachedTokens =
    num(usage.prompt_tokens_details?.cached_tokens) ?? num(usage.cached_tokens)
  if (promptTokens === null && completionTokens === null && cachedTokens === null) return null
  return { promptTokens, completionTokens, cachedTokens }
}

/** 解析出的 usage 落库；没有 usage 时什么都不写 */
async function recordUpstreamUsage(
  context: UpstreamRecordContext,
  usage: UpstreamUsage | null,
  model: string,
): Promise<void> {
  if (!usage) return
  await debugRepo.insertUsage(context.db, {
    ownerId: context.ownerId,
    conversationId: context.conversationId ?? null,
    personaId: context.personaId ?? null,
    providerId: context.providerId ?? null,
    kind: context.kind,
    refId: context.refId ?? null,
    model,
    promptTokens: usage.promptTokens ?? 0,
    completionTokens: usage.completionTokens ?? 0,
    cachedTokens: usage.cachedTokens ?? 0,
  })
  await chargeIfBilled(context, model, usage)
}

/** 共享模式门禁：走服务器供应商的调用，余额耗尽直接拒绝 */
async function gateSharedBalance(context: UpstreamRecordContext | undefined): Promise<void> {
  if (!context?.providerId) return
  const provider = await aiRepo.findProvider(context.db, context.providerId)
  if (!provider) return
  await billing.assertSharedBalance(context.db, context.ownerId, provider)
}

/** 用量落库后按模型单价扣个人余额；只对服务器供应商计费 */
async function chargeIfBilled(
  context: UpstreamRecordContext,
  model: string,
  usage: UpstreamUsage | null,
): Promise<void> {
  if (!usage || !context.providerId) return
  const provider = await aiRepo.findProvider(context.db, context.providerId)
  if (!provider || !billing.isBilledProvider(provider)) return
  // 计费是旁路：扣费出错不回滚已成功的生成，账务差异由管理员在余额页修正
  try {
    await billing.chargeUsage(context.db, context.ownerId, provider, model, usage)
  } catch {
    /* 余额扣减失败不影响本次回复 */
  }
}

/**
 * fetch 的传输层失败（DNS 解析、连接拒绝、TLS 握手等）抛的是普通 TypeError，
 * 不包装会被统一错误处理器当成 500 INTERNAL；这里统一转成 502 上游错误。
 */
function wrapUpstreamTransportError(e: unknown, timeoutMessage: string): unknown {
  if (e instanceof AppError) return e
  if (e instanceof Error && e.name === 'AbortError') return err.upstreamAi(timeoutMessage)
  return err.upstreamAi('无法连接 AI 上游', e instanceof Error ? e.message : String(e))
}

/** 非流式调用一次 OpenAI 兼容端点。主动消息等场景也复用它。 */
export async function callUpstream(input: {
  baseUrl: string
  apiKey: string
  model: string
  temperature: number
  maxTokens: number
  messages: ChatMessage[]
  /** 传入后走 function calling，上游可能回 tool_calls 而不是最终回复 */
  tools?: ChatToolDef[]
  signal?: AbortSignal
  record?: UpstreamRecordContext
}): Promise<UpstreamResult> {
  const base = input.baseUrl.trimEnd().replace(/\/$/, '')
  const url = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`
  await gateSharedBalance(input.record)

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 120000)
  try {
    input.signal?.throwIfAborted()
    await assertAiUpstreamUrl(url)
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${input.apiKey}`,
      },
      body: JSON.stringify({
        model: input.model,
        // 规范消息按上游能接受的结构装箱：推理模型换 developer 并上提 system，
        // 不接受 system 的端点把指令并进首条 user，字段一个都不丢
        messages: packProviderMessages(
          input.messages,
          resolveProviderProfile({ baseUrl: input.baseUrl, model: input.model }),
        ),
        temperature: input.temperature,
        max_tokens: input.maxTokens,
        stream: false,
        ...(input.tools && input.tools.length > 0 ? { tools: input.tools } : {}),
      }),
      signal: input.signal ? AbortSignal.any([input.signal, controller.signal]) : controller.signal,
    })

    if (!response.ok) {
      const text = await response.text()
      throw new UpstreamStatusError(response.status, `上游返回 ${response.status}`, text.slice(0, 300))
    }

    const payload = (await response.json()) as {
      choices?: Array<{ message?: { content?: string; tool_calls?: UpstreamToolCallPayload[] } }>
    } & UpstreamUsagePayload
    const message = payload.choices?.[0]?.message
    const content = message?.content
    const toolCalls = normalizeToolCalls(message?.tool_calls)
    if (!content && toolCalls.length === 0) throw err.upstreamAi('上游没有返回内容')

    const usage = parseUpstreamUsage(payload)
    if (input.record) await recordUpstreamUsage(input.record, usage, input.model)
    return { content: content ?? '', usage, ...(toolCalls.length > 0 ? { toolCalls } : {}) }
  } catch (e) {
    throw wrapUpstreamTransportError(e, '上游请求超时')
  } finally {
    clearTimeout(timer)
  }
}

/** 上游 tool_calls 的原始分片形态：字段可能残缺，收集完再归一化 */
interface UpstreamToolCallPayload {
  id?: string
  type?: string
  function?: { name?: string; arguments?: string }
}

/** 剔除缺 name 的残片；上游没给 id 时补一个全局唯一的 id */
function normalizeToolCalls(raw: UpstreamToolCallPayload[] | undefined): ChatToolCall[] {
  if (!raw || raw.length === 0) return []
  const calls: ChatToolCall[] = []
  raw.forEach((item) => {
    if (!item.function?.name) return
    calls.push({
      id: item.id || `call_${nextSyntheticCallId()}`,
      type: 'function',
      function: { name: item.function.name, arguments: normalizeToolArguments(item.function.arguments) },
    })
  })
  return calls
}

/**
 * 兜底 id 用进程内自增：tool_call_id 必须与 tool 结果一一配对且唯一，
 * 按轮内序号生成会在多轮里撞车。
 */
let syntheticCallSeq = 0

function nextSyntheticCallId(): number {
  syntheticCallSeq += 1
  return syntheticCallSeq
}

/** arguments 必须是合法 JSON 字符串，无参调用回填空串会被部分上游判为非法请求体 */
function normalizeToolArguments(value: string | undefined): string {
  const text = (value ?? '').trim()
  return text.length > 0 ? text : '{}'
}

/**
 * 流式调用 OpenAI 兼容端点：解析 SSE，把每个增量交给 onDelta，
 * 同时返回完整回复与真实 usage。上游不支持流式时会在读到的内容里找不到增量，按失败处理。
 */
export async function callUpstreamStream(input: {
  baseUrl: string
  apiKey: string
  model: string
  temperature: number
  maxTokens: number
  messages: ChatMessage[]
  /** 传入后走 function calling，上游可能回 tool_calls 而不是最终回复 */
  tools?: ChatToolDef[]
  onDelta: (delta: string) => void
  signal?: AbortSignal
  record?: UpstreamRecordContext
}): Promise<UpstreamResult> {
  const base = input.baseUrl.trimEnd().replace(/\/$/, '')
  const url = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`
  await gateSharedBalance(input.record)

  const controller = new AbortController()
  // 空闲超时：每收到一段数据就重置，长回复不会被总时长掐断
  let timer: ReturnType<typeof setTimeout> | null = null
  const armIdleTimeout = (): void => {
    if (timer !== null) clearTimeout(timer)
    timer = setTimeout(() => controller.abort(), 120000)
  }

  try {
    input.signal?.throwIfAborted()
    await assertAiUpstreamUrl(url)
    armIdleTimeout()
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${input.apiKey}`,
        accept: 'text/event-stream',
      },
      body: JSON.stringify({
        model: input.model,
        // 与非流式共用同一套装箱规则，流式与非流式不会发出两种不同的消息结构
        messages: packProviderMessages(
          input.messages,
          resolveProviderProfile({ baseUrl: input.baseUrl, model: input.model }),
        ),
        temperature: input.temperature,
        max_tokens: input.maxTokens,
        stream: true,
        stream_options: { include_usage: true },
        ...(input.tools && input.tools.length > 0 ? { tools: input.tools } : {}),
      }),
      signal: input.signal ? AbortSignal.any([controller.signal, input.signal]) : controller.signal,
    })

    if (!response.ok) {
      const text = await response.text()
      throw new UpstreamStatusError(response.status, `上游返回 ${response.status}`, text.slice(0, 300))
    }

    // 上游不支持流式（忽略 stream 参数直接回 JSON）时退回一次性读取
    const contentType = response.headers.get('content-type') ?? ''
    if (!contentType.includes('text/event-stream')) {
      const payload = (await response.json()) as {
        choices?: Array<{ message?: { content?: string; tool_calls?: UpstreamToolCallPayload[] } }>
      } & UpstreamUsagePayload
      const message = payload.choices?.[0]?.message
      const content = message?.content
      const toolCalls = normalizeToolCalls(message?.tool_calls)
      if (!content && toolCalls.length === 0) throw err.upstreamAi('上游没有返回内容')
      if (content) input.onDelta(content)
      const usage = parseUpstreamUsage(payload)
      if (input.record) await recordUpstreamUsage(input.record, usage, input.model)
      return { content: content ?? '', usage, ...(toolCalls.length > 0 ? { toolCalls } : {}) }
    }

    if (!response.body) throw err.upstreamAi('上游没有返回流式内容')

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let sseBuffer = ''
    let full = ''
    let usage: UpstreamUsage | null = null
    // delta.tool_calls 按 index 分片到达，逐个累积到齐再归一化
    const toolAcc: Array<{ id?: string; name?: string; arguments: string }> = []

    /**
     * 定位分片所属的调用槽。标准上游每片都带 index；漏发 index 时按 id 归槽，
     * 否则并行调用的参数会被拼进同一个 arguments。
     */
    const slotOf = (fragment: {
      index?: number
      id?: string
    }): { id?: string; name?: string; arguments: string } => {
      if (typeof fragment.index === 'number' && Number.isFinite(fragment.index)) {
        return (toolAcc[Math.max(0, fragment.index)] ??= { arguments: '' })
      }
      if (fragment.id) {
        const hit = toolAcc.find((acc) => acc?.id === fragment.id)
        if (hit) return hit
        const fresh: { id?: string; name?: string; arguments: string } = { arguments: '' }
        toolAcc.push(fresh)
        return fresh
      }
      return toolAcc[toolAcc.length - 1] ?? (toolAcc[0] ??= { arguments: '' })
    }

    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      armIdleTimeout()
      sseBuffer += decoder.decode(value, { stream: true })

      let newlineAt = sseBuffer.indexOf('\n')
      while (newlineAt >= 0) {
        const line = sseBuffer.slice(0, newlineAt).trim()
        sseBuffer = sseBuffer.slice(newlineAt + 1)
        newlineAt = sseBuffer.indexOf('\n')

        if (!line.startsWith('data:')) continue
        const data = line.slice(5).trim()
        if (!data || data === '[DONE]') continue
        try {
          const payload = JSON.parse(data) as {
            choices?: Array<{
              delta?: { content?: string; tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }> }
            }>
          } & UpstreamUsagePayload
          // usage 通常在最后一个 chunk；出现就覆盖，拿到的永远是最新一份
          const parsedUsage = parseUpstreamUsage(payload)
          if (parsedUsage) usage = parsedUsage
          const choice = payload.choices?.[0]
          const piece = choice?.delta?.content
          if (piece) {
            full += piece
            input.onDelta(piece)
          }
          for (const fragment of choice?.delta?.tool_calls ?? []) {
            const acc = slotOf(fragment)
            if (fragment.id) acc.id = fragment.id
            if (fragment.function?.name) acc.name = fragment.function.name
            if (fragment.function?.arguments) acc.arguments += fragment.function.arguments
          }
        } catch {
          /* 忽略解析不了的行，上游偶尔会混入注释或心跳 */
        }
      }
    }

    const toolCalls = normalizeToolCalls(
      toolAcc.filter((acc) => acc.name).map((acc) => ({ id: acc.id, function: { name: acc.name!, arguments: acc.arguments } })),
    )
    if (!full.trim() && toolCalls.length === 0) throw err.upstreamAi('上游没有返回内容')
    if (input.record) await recordUpstreamUsage(input.record, usage, input.model)
    return { content: full, usage, ...(toolCalls.length > 0 ? { toolCalls } : {}) }
  } catch (e) {
    throw wrapUpstreamTransportError(e, '上游请求超时')
  } finally {
    if (timer !== null) clearTimeout(timer)
  }
}

/** 工具调用轮数上限：防止模型反复调用工具不放 */
const MAX_TOOL_ROUNDS = 8

export interface ToolLoopInput {
  db: DB
  /** 按优先级排好的候选 Key；首把失败自动换下一把 */
  apiKeys: ApiKeyCandidate[]
  baseUrl: string
  model: string
  temperature: number
  maxTokens: number
  messages: ChatMessage[]
  /** 空数组/缺省时直接单轮调用，行为与无工具链路完全一致 */
  tools?: ChatToolDef[]
  /** 执行一个工具调用，返回给上游的文本结果 */
  executeTool: (name: string, argsJson: string) => Promise<string>
  /** 工具调用的实时进度回调（WS 推送用） */
  onToolStatus?: (tool: string, phase: 'start' | 'done') => void
  /** 工具调用落库回调，调试模式展开详情用；不传则不记录 */
  onToolCall?: (tool: string, argsJson: string, status: 'done' | 'error', detail?: string | null) => void
  /** 流式模式：每轮增量走这里；不传则整轮非流式 */
  onDelta?: (delta: string) => void
  signal?: AbortSignal
  record?: UpstreamRecordContext
}

/**
 * function calling 主循环：上游要求执行工具就执行并回填结果，直到给出最终回复。
 * 达到轮数上限后去掉工具再要一次，强制收口；各轮 usage 由底层逐轮落库，
 * 汇总后挂在最终结果上供 finishGeneration 记总账。
 */
/** 识别工具以文本形式返回的错误：部分工具不抛异常，把错误塞进 tool result 交给模型 */
export function toolErrorText(output: string): string | null {
  const text = output.trim()
  if (!text) return null
  const lower = text.toLowerCase()
  const prefixes = [
    '图像生成失败：',
    '图片生成失败：',
    '生成失败：',
    '没有找到',
    '没有名为',
    '未启用',
    '请先',
    '失败：',
    '错误：',
    'error:',
    'failed:',
  ]
  return prefixes.some((prefix) => lower.startsWith(prefix.toLowerCase())) ? text : null
}

export async function runToolLoop(input: ToolLoopInput): Promise<UpstreamResult> {
  const tools = input.tools && input.tools.length > 0 ? input.tools : undefined

  const callOnce = async (messages: ChatMessage[], withTools: boolean): Promise<UpstreamResult> => {
    // 本次尝试内是否已经吐出过内容：吐过就不能换 Key 重来，否则用户会看到两遍开头
    let emitted = false
    const onDelta = input.onDelta
      ? (delta: string): void => {
          emitted = true
          input.onDelta?.(delta)
        }
      : undefined
    const common = {
      baseUrl: input.baseUrl,
      model: input.model,
      temperature: input.temperature,
      maxTokens: input.maxTokens,
      messages,
      ...(withTools && tools ? { tools } : {}),
      record: input.record,
      signal: input.signal,
    }
    let lastError: unknown = null
    for (const candidate of input.apiKeys) {
      input.signal?.throwIfAborted()
      try {
        const result =
          onDelta !== undefined
            ? await callUpstreamStream({ ...common, apiKey: candidate.apiKey, onDelta })
            : await callUpstream({ ...common, apiKey: candidate.apiKey })
        if (candidate.id) void aiRepo.touchProviderKey(input.db, candidate.id).catch(() => undefined)
        return result
      } catch (e) {
        lastError = e
        if (input.signal?.aborted || emitted || !shouldRotateApiKey(e)) throw e
      }
    }
    throw lastError
  }

  if (!tools) return await callOnce(input.messages, true)

  const messages = [...input.messages]
  let usageSum: UpstreamUsage | null = null
  const addUsage = (usage: UpstreamUsage | null): void => {
    if (!usage) return
    usageSum = usageSum
      ? {
          promptTokens: (usageSum.promptTokens ?? 0) + (usage.promptTokens ?? 0),
          completionTokens: (usageSum.completionTokens ?? 0) + (usage.completionTokens ?? 0),
          cachedTokens: (usageSum.cachedTokens ?? 0) + (usage.cachedTokens ?? 0),
        }
      : usage
  }

  // 上游不接受 tools 字段时（部分模型直接回 400）去掉工具再要一次，不让整条回复失败
  let toolsDropped = false
  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    let result: UpstreamResult
    try {
      result = await callOnce(messages, !toolsDropped)
    } catch (e) {
      const toolFormatRejected = e instanceof UpstreamStatusError && (e.upstreamStatus === 400 || e.upstreamStatus === 422)
      if (input.signal?.aborted || toolsDropped || round > 0 || !toolFormatRejected) throw e
      toolsDropped = true
      messages.push({ role: 'system', content: '本轮模型不接受工具。你可以正常对话，但不能说任何需要工具的操作已经完成，也不要承诺会在后台代为完成。' })
      result = await callOnce(messages, false)
    }
    addUsage(result.usage)
    if (!result.toolCalls || result.toolCalls.length === 0) {
      return { ...result, usage: usageSum ?? result.usage }
    }
    // 工具中转轮次：原样回填 assistant 的 tool_calls，再逐个补 tool 结果。
    // content 为空时必须给 null 而不是空串：空串会被部分上游当成非法的 text 分片
    messages.push({
      role: 'assistant',
      content: result.content.trim().length > 0 ? result.content : null,
      tool_calls: result.toolCalls,
    })
    for (const call of result.toolCalls) {
      input.signal?.throwIfAborted()
      input.onToolStatus?.(call.function.name, 'start')
      let output: string
      try {
        output = await input.executeTool(call.function.name, call.function.arguments)
      } catch (e) {
        const detail = e instanceof Error ? e.message : String(e)
        input.onToolCall?.(call.function.name, call.function.arguments, 'error', detail)
        throw e
      }
      const errorText = toolErrorText(output)
      input.onToolCall?.(
        call.function.name,
        call.function.arguments,
        errorText ? 'error' : 'done',
        errorText ?? undefined,
      )
      input.onToolStatus?.(call.function.name, 'done')
      messages.push({ role: 'tool', tool_call_id: call.id, content: output })
    }
  }

  // 轮数用尽：去掉工具再要一次最终回复
  const final = await callOnce(messages, false)
  addUsage(final.usage)
  return { ...final, usage: usageSum ?? final.usage }
}

/** 拉取 OpenAI 兼容端点的模型列表，只回传 id，供前端下拉选择 */
export async function listProviderModels(input: {
  baseUrl: string
  apiKey: string
}): Promise<string[]> {
  const base = input.baseUrl.trimEnd().replace(/\/$/, '')
  const url = `${base}/models`

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 20000)
  try {
    await assertAiUpstreamUrl(url)
    const response = await fetch(url, {
      method: 'GET',
      headers: {
        ...(input.apiKey ? { authorization: `Bearer ${input.apiKey}` } : {}),
      },
      signal: controller.signal,
    })

    if (!response.ok) {
      const text = await response.text()
      throw new UpstreamStatusError(response.status, `上游返回 ${response.status}`, text.slice(0, 200))
    }

    const payload = (await response.json()) as {
      data?: Array<{ id?: unknown } | unknown>
    }
    const rows = Array.isArray(payload.data) ? payload.data : []
    const ids = rows
      .map((row) => (typeof row === 'string' ? row : row && typeof row === 'object' && 'id' in row ? row.id : null))
      .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
      .map((id) => id.trim())
    return [...new Set(ids)].sort((a, b) => a.localeCompare(b)).slice(0, 1000)
  } catch (e) {
    throw wrapUpstreamTransportError(e, '连接超时')
  } finally {
    clearTimeout(timer)
  }
}

/* ----------------------------- 连接测试 ----------------------------- */
/** 用最小代价探一次上游：验证地址、密钥与模型名是否匹配 */
export async function testProvider(input: {
  baseUrl: string
  apiKey: string
  model: string
}): Promise<{ ok: boolean; sample: string }> {
  const base = input.baseUrl.trimEnd().replace(/\/$/, '')
  const url = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 20000)
  try {
    await assertAiUpstreamUrl(url)
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(input.apiKey ? { authorization: `Bearer ${input.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: input.model,
        messages: [{ role: 'user', content: '说“连接成功”四个字' }],
        max_tokens: 32,
        stream: false,
      }),
      signal: controller.signal,
    })

    if (!response.ok) {
      throw new UpstreamStatusError(response.status, `上游返回 ${response.status}`)
    }

    const payload = (await response.json()) as { choices?: Array<{ message?: { content?: unknown } }> } | null
    const content = payload?.choices?.[0]?.message?.content
    if (typeof content !== 'string' || !content.trim()) throw err.upstreamAi('上游未返回有效的对话回复')
    // 上游可能在正文中回显请求凭据，不把任意内容返回给客户端。
    return { ok: true, sample: '连接成功' }
  } catch (e) {
    if (e instanceof AppError) throw e
    throw err.upstreamAi(e instanceof Error && e.name === 'AbortError' ? '连接超时' : '无法连接 AI 上游')
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 用服务端托管的密钥测试已保存的服务商。
 * 指定 keyId 就测那一把（表单里逐条测试用），否则按模型挑首选 Key。
 */
export async function testStoredProvider(
  db: DB,
  ownerId: string,
  id: string,
  override?: { baseUrl?: string; model?: string; keyId?: string },
): Promise<{ ok: boolean; sample: string }> {
  const row = await aiRepo.findProvider(db, id)
  if (!row || row.owner_id !== ownerId) throw err.notFound('服务商不存在')

  const model = override?.model?.trim() || row.model
  const baseUrl = override?.baseUrl?.trim() || row.base_url
  if (override?.keyId) {
    const keyRow = await aiRepo.findProviderKey(db, override.keyId)
    if (!keyRow || keyRow.provider_id !== row.id) throw err.notFound('API Key 不存在')
    let apiKey: string
    try {
      apiKey = decryptSecret(keyRow.api_key_enc)
    } catch {
      throw err.validation('托管密钥解密失败（服务端加密密钥可能变动过），请重新保存该密钥')
    }
    const boundModels = aiRepo.parseKeyModels(keyRow.models_json)
    const savedModel = boundModels.length && !boundModels.includes(row.model) ? boundModels[0]! : row.model
    return testProvider({ baseUrl: row.base_url, apiKey, model: savedModel })
  }

  return withProviderKey(db, row, model, async (apiKey) => {
    if (!apiKey && (row.api_key_enc || (await aiRepo.listProviderKeys(db, row.id)).length > 0)) {
      throw err.validation('此模型没有可用的托管 API Key；请检查密钥启用状态、模型绑定，或重新保存密钥')
    }
    return testProvider({ baseUrl, apiKey, model })
  })
}

/* ----------------------------- 余额探测 ----------------------------- */

/** 探测成功的余额结果 */
export interface BalanceHit {
  amount: string
  currency: string
}

interface ExtractedBalance {
  amount: number
  currency: string
  /** 订阅接口只给总额度，需要再查 usage 才能算出剩余 */
  needsUsage?: boolean
}

/** 把各家余额接口的响应收敛成统一结构，认不出返回 null */
export function extractBalance(url: string, payload: unknown): ExtractedBalance | null {
  const obj = payload as Record<string, unknown>
  const num = (v: unknown): number | null => {
    const n = typeof v === 'string' ? Number(v) : typeof v === 'number' ? v : NaN
    return Number.isFinite(n) && n >= 0 ? n : null
  }

  // 硅基流动：{ data: { totalBalance, balance } }，单位 CNY
  if (url.includes('/user/info')) {
    const data = obj.data as Record<string, unknown> | undefined
    const total = num(data?.totalBalance) ?? num(data?.balance)
    return total === null ? null : { amount: total, currency: 'CNY' }
  }
  // Kimi / Moonshot：{ data: { available_balance } }，单位 CNY
  if (url.includes('/users/me/balance')) {
    const data = obj.data as Record<string, unknown> | undefined
    const available = num(data?.available_balance)
    return available === null ? null : { amount: available, currency: 'CNY' }
  }
  // DeepSeek：{ balance_infos: [{ currency, total_balance }] }
  if (url.includes('/user/balance')) {
    const infos = obj.balance_infos as Array<{ currency?: string; total_balance?: string }> | undefined
    const total = num(infos?.[0]?.total_balance)
    return total === null ? null : { amount: total, currency: infos?.[0]?.currency ?? 'CNY' }
  }
  // OpenRouter：{ data: { total_credits, total_usage } }，单位 USD
  if (url.endsWith('/credits')) {
    const data = obj.data as Record<string, unknown> | undefined
    const credits = num(data?.total_credits)
    const usage = num(data?.total_usage)
    if (credits === null || usage === null) return null
    return { amount: credits - usage, currency: 'USD' }
  }
  // one-api / new-api 中转站：hard_limit_usd 是总额度，剩余要减 usage；部分站点直接给 balance
  if (url.includes('/dashboard/billing/subscription')) {
    const direct = num(obj.balance)
    if (direct !== null) return { amount: direct, currency: 'USD' }
    const hardLimit = num(obj.hard_limit_usd)
    return hardLimit === null ? null : { amount: hardLimit, currency: 'USD', needsUsage: true }
  }
  return null
}

/** 单个候选接口的探测：非 2xx、非 JSON 或解析不出余额都视为不命中 */
async function probeCandidate(url: string, apiKey: string): Promise<BalanceHit | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 8000)
  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${apiKey}`,
        // 个别中转站会拦默认 UA，补一个常规值
        'user-agent': 'NenoChat/0.1',
      },
      signal: controller.signal,
    })
    if (!response.ok) return null
    const payload = (await response.json().catch(() => null)) as unknown
    if (!payload || typeof payload !== 'object') return null
    const hit = extractBalance(url, payload)
    if (!hit) return null

    if (hit.needsUsage) {
      const usageUrl = `${url.replace(/subscription$/, 'usage')}?start_date=${usageDate(100)}&end_date=${usageDate(-1)}`
      const usedCents = await fetchUsageCents(usageUrl, apiKey)
      if (usedCents === null) return null
      const remaining = hit.amount - usedCents / 100
      if (!Number.isFinite(remaining) || remaining < 0) return null
      return { amount: remaining.toFixed(2), currency: hit.currency }
    }
    return { amount: String(hit.amount), currency: hit.currency }
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

function usageDate(offsetDays: number): string {
  const d = new Date(Date.now() - offsetDays * 86_400_000)
  return d.toISOString().slice(0, 10)
}

/** one-api 的 usage 接口返回 total_usage（已用美分） */
async function fetchUsageCents(url: string, apiKey: string): Promise<number | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 8000)
  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: { accept: 'application/json', authorization: `Bearer ${apiKey}`, 'user-agent': 'NenoChat/0.1' },
      signal: controller.signal,
    })
    if (!response.ok) return null
    const payload = (await response.json().catch(() => null)) as { total_usage?: unknown } | null
    const cents = typeof payload?.total_usage === 'number' ? payload.total_usage : NaN
    return Number.isFinite(cents) ? cents : null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/** 由服务商的 base_url 推导所有可能的余额接口，base 与站点根各试一遍 */
function balanceCandidateUrls(baseUrl: string): string[] {
  const base = baseUrl.trim().replace(/\/+$/, '')
  let origin = base
  try {
    origin = new URL(base).origin
  } catch {
    /* 地址解析失败就只试原地址 */
  }
  const urls: string[] = []
  for (const stem of [...new Set([base, origin])]) {
    urls.push(`${stem}/user/info`)
    urls.push(`${stem}/users/me/balance`)
    urls.push(`${stem}/user/balance`)
    urls.push(`${stem}/credits`)
    urls.push(`${stem}/dashboard/billing/subscription`)
  }
  return [...new Set(urls)]
}

/**
 * 并发探测所有候选余额接口，按候选顺序取第一个命中的结果。
 * 覆盖：硅基流动、Kimi/Moonshot、DeepSeek、OpenRouter、one-api/new-api 系中转站。
 */
export async function fetchProviderBalance(input: {
  baseUrl: string
  apiKey: string
}): Promise<BalanceHit | null> {
  const urls = balanceCandidateUrls(input.baseUrl)
  const results = await Promise.allSettled(urls.map((url) => probeCandidate(url, input.apiKey)))
  for (let i = 0; i < urls.length; i++) {
    const result = results[i]
    if (result?.status === 'fulfilled' && result.value) return result.value
  }
  return null
}

/** 刷新某个服务商的余额并缓存，返回更新后的服务商 */
export async function refreshProviderBalance(
  db: DB,
  ownerId: string,
  providerId: string,
): Promise<AiProvider> {
  const row = await aiRepo.findProvider(db, providerId)
  if (!row || row.owner_id !== ownerId) throw err.notFound('服务商不存在')

  // 余额是账号维度的，用主模型的首选 Key 查即可
  const [primaryKey] = await resolveProviderApiKeys(db, row, row.model)
  if (!primaryKey) throw err.validation('该服务商没有配置 API Key')

  const hit = await fetchProviderBalance({ baseUrl: row.base_url, apiKey: primaryKey.apiKey })
  await aiRepo.saveProviderBalance(db, providerId, hit)

  const updated = await aiRepo.findProvider(db, providerId)
  if (!updated) throw err.notFound('服务商不存在')
  return toPublicProvider(db, updated)
}

/* ------------------------------- 调试模式 ------------------------------- */

/** 校验用户确实是该会话的成员，调试数据只给会话内的人看 */
async function assertConversationMember(db: DB, userId: string, conversationId: string): Promise<void> {
  const conversation = await conversationsRepo.findById(db, conversationId)
  if (!conversation || conversation.deleted_at !== null) throw err.notFound('会话不存在')
  if (!(await membersRepo.findActive(db, conversationId, userId))) {
    throw err.forbidden('不在该会话中')
  }
}

/**
 * 上下文窗口按模型取：优先最近一次调用那个模型的配置，
 * 没有则退回服务商级旧配置；都没有就当 null。
 */
async function resolveContextWindow(
  db: DB,
  conversationId: string,
  lastProviderId: string | null,
  lastModel: string | null,
): Promise<number | null> {
  const session = await aiRepo.findSession(db, conversationId)
  const providerId = lastProviderId ?? session?.provider_id ?? null
  if (!providerId) return null
  const provider = await aiRepo.findProvider(db, providerId)
  if (!provider) return null
  const model = lastModel ?? provider.model
  if (model) {
    const entry = aiRepo.parseProviderModels(provider.models_json).find((m) => m.model === model)
    if (entry?.contextWindow) return entry.contextWindow
  }
  return provider.context_window ?? null
}

/** 会话维度的调试汇总：用量聚合 + 上下文水位 + 压缩进度 */
export async function debugSummary(db: DB, userId: string, conversationId: string): Promise<AiDebugSummary> {
  await assertConversationMember(db, userId, conversationId)

  // 聚合里带上最近的模型与窗口来源
  const lastUsage = await one<{ provider_id: string | null; model: string | null }>(
    db,
    'SELECT provider_id, model FROM ai_usage_log WHERE conversation_id = ? ORDER BY created_at DESC LIMIT 1',
    [conversationId],
  )

  const session = await aiRepo.findSession(db, conversationId)
  return debugRepo.debugSummary(db, conversationId, {
    contextWindow: await resolveContextWindow(
      db,
      conversationId,
      lastUsage?.provider_id ?? null,
      lastUsage?.model ?? null,
    ),
    lastCompactedSeq: session?.last_compacted_seq ?? null,
    tokenEstimate: session?.token_estimate ?? null,
  })
}

/** 主人的 token 用量统计：时间窗作用于总览、时间序列与模型/功能/角色三个聚合 */
export async function usageStats(
  db: DB,
  userId: string,
  window: AiUsageWindow,
  tzOffsetMinutes?: number,
): Promise<AiUsageStats> {
  // 客户端没带偏移时退回服务端时区
  return debugRepo.usageStats(db, userId, window, tzOffsetMinutes ?? serverTzOffsetMinutes())
}

/** 本机密钥代跑后客户端回传的真实 usage */
export async function reportClientUsage(
  db: DB,
  userId: string,
  input: {
    conversationId?: string
    personaId?: string
    providerId?: string
    kind: AiUsageKind
    refId?: string
    model?: string
    promptTokens: number
    completionTokens: number
    cachedTokens?: number
  },
): Promise<void> {
  if (input.conversationId) await assertConversationMember(db, userId, input.conversationId)
  if (input.personaId) {
    const persona = await aiRepo.findPersona(db, input.personaId)
    if (!persona || persona.owner_id !== userId) throw err.forbidden('无权使用该角色')
  }
  await debugRepo.insertUsage(db, {
    ownerId: userId,
    conversationId: input.conversationId ?? null,
    personaId: input.personaId ?? null,
    providerId: input.providerId ?? null,
    kind: input.kind,
    refId: input.refId ?? null,
    model: input.model ?? null,
    promptTokens: input.promptTokens,
    completionTokens: input.completionTokens,
    cachedTokens: input.cachedTokens ?? 0,
  })
}

/** 按 refId 批量查最近一次 usage（消息内联调试条用），只查自己的记录 */
export async function usageByRefs(
  db: DB,
  userId: string,
  refIds: string[],
): Promise<Record<string, AiUsageEntry>> {
  return debugRepo.findUsageByRefs(db, userId, refIds.slice(0, 200))
}

/** 单轮 AI 回复的完整调试信息；无权或不存在时返回 null */
export async function generationDebug(
  db: DB,
  userId: string,
  generationId: string,
): Promise<AiGenerationDebug | null> {
  return debugRepo.generationDebug(db, userId, generationId)
}

/** 会话最近的群聊决策记录 */
export async function listGroupDecisions(
  db: DB,
  userId: string,
  conversationId: string,
  limit: number,
): Promise<AiGroupDecision[]> {
  await assertConversationMember(db, userId, conversationId)
  return debugRepo.listDecisions(db, conversationId, Math.min(Math.max(limit, 1), 500))
}

/* ---------------------- World：场景多人对话调度 ---------------------- */

/** 消息 meta 里 @ 到的 World 人物（actor id），与用户提及分开存 */
function actorMentionsOf(meta: string | MessageMeta | null | undefined): string[] {
  let parsed: unknown = meta
  if (typeof meta === 'string') {
    try {
      parsed = JSON.parse(meta)
    } catch {
      return []
    }
  }
  if (!parsed || typeof parsed !== 'object') return []
  const raw = (parsed as { actorMentions?: unknown }).actorMentions
  if (!Array.isArray(raw)) return []
  // 一轮里最多两个 NPC 应答：再多就是烧钱，也会把主对话刷没
  return [...new Set(raw.filter((id): id is string => typeof id === 'string' && id.length > 0))].slice(0, 2)
}

/** NPC 的人设提示词：用自己的身份说话，不借主角色的嘴 */
function buildNpcSystemPrompt(input: {
  npc: worldService.NpcContext
  worldText: string
  /** 城镇概览：地名与人名以它为准，NPC 也不许自己编 */
  atlasText?: string | null
  userName: string
  lastPurchase?: string | null
}): string {
  /*
   * 只写一句「价格以工具为准」是不够的：模型不知道什么时候该调用，
   * 就按常识报一个数，用户听到的报价和实际扣款对不上。
   * 这里把「什么话触发什么工具」写死成规程，再给一条不许编数字的硬约束。
   */
  const shopRules = input.npc.businessId
    ? [
        `你在${input.npc.locationName || '店里'}看店，柜台这摊事由你负责。`,
        '- 对方问价、问有什么、问还剩多少：先看【世界状态】里的「店里的价目」，那里就是真实售价与余量；没写到的再用 get_business_info 查。两者都没有，就说你不清楚，不要报价。',
        '- 对方说要买、来一份、拿一瓶：调用 purchase_product 成交；已有本轮确认结果时不用重下单；只有明确成交，你才能说「收你多少」「给你装上」这类话。',
        '- 对方说已经付了、转账了、扫码了：先看本轮结果，尚未成交才调用 purchase_product，不能只口头确认。',
        '- 钱不够、卖完了、没货、这会儿没营业：照实说，不要抹零、不要赊账、不要替对方垫。',
        '- 报价时直接说价目里的数字，不要自己加减、不要编「会员价」「老顾客便宜点」这类折扣。',
      ].join('\n')
    : [
        '价格、库存、余额、营业时间这些数字只能来自工具返回或【世界状态】，里面没有就说你不清楚，不要凭印象估一个。',
        '交易成没成以工具结果为准；没成功就不能说买到了、付过了。',
      ].join('\n')

  return [
    PLATFORM_RULES_ROLEPLAY,
    `你现在是${input.npc.name}，${input.npc.locationName || '镇上'}的${input.npc.title || '居民'}。`,
    input.npc.bio ? `关于你：${input.npc.bio}` : '',
    input.npc.speechStyle ? `说话风格：${input.npc.speechStyle}` : '',
    `对方是${input.userName}，和你聊天的人。`,
    '你只知道自己在场时看到、听到的事；别处发生的事你不知道，也不要编造。',
    input.lastPurchase ? `店铺记录：对方上次在本店买过${JSON.stringify(input.lastPurchase)}。仅在话题合适时偶尔自然提及，不要每次都提；这不代表你亲眼见过那次购买。不要据此自动下单、扣款或假定对方这次要买。` : '',
    WORLD_TIME_RULES,
    WORLD_TOOL_RULES,
    shopRules,
    input.atlasText,
    input.worldText,
  ]
    .filter(Boolean)
    .join('\n\n')
}

interface SceneParticipantResult {
  replied: number
  producedEvent: boolean
  /** 这轮真的开口了的 NPC：世界里的对话事件要把他们也记成当事人 */
  spoken: Array<{ id: string; name: string }>
}

/**
 * 把用户这条消息交给被 @ 的 NPC：各用自己的上下文与工具跑一轮，
 * 回复以 senderType='actor' 落进同一条会话，主角色随后在历史里读到。
 */
async function runSceneParticipants(input: {
  db: DB
  conversationId: string
  ownerId: string
  userName: string
  /** 主角色名：NPC 历史里主角色说过的话要标出来，不能当成 NPC 自己的台词 */
  primaryName: string
  /** 本轮用户消息 id：历史里要排除，避免和末尾追加的本次输入重复 */
  excludeMessageId?: string | null
  worldId: string
  primaryActorId: string
  userActorId: string
  mentionActorIds: string[]
  content: string
  provider: aiRepo.ProviderRow
  model: string
  apiKeys: ApiKeyCandidate[]
  generationKey: string
  actionJournal: WorldActionJournal
}): Promise<SceneParticipantResult> {
  const result: SceneParticipantResult = { replied: 0, producedEvent: false, spoken: [] }
  const recent = await loadRecentMessages(input.db, input.conversationId, 7, input.ownerId)
  // 本轮用户消息已经落库：排除它，下面再单独追加一次，NPC 才不会看到两遍同样的话
  const history = input.excludeMessageId
    ? recent.filter((row) => row.id !== input.excludeMessageId)
    : recent

  const missing: string[] = []

  for (const actorId of input.mentionActorIds) {
    const npc = await worldService.loadNpcContext(input.db, input.worldId, actorId)
    if (!npc) continue
    // 前一个 NPC 工具可能已移动用户：每个人接话前都按真实站位重判。
    const nearby = await worldService.listMentionCandidates(input.db, {
      ownerId: input.ownerId,
      worldId: input.worldId,
      actorId: input.userActorId,
    })
    if (!nearby.some((row) => row.actorId === actorId && row.present)) {
      missing.push(npc.name)
      continue
    }

    const lastPurchase = npc.businessId
      ? await lastShopPurchase(input.db, input.worldId, input.userActorId, npc.businessId)
      : null

    const context = await worldService.buildWorldContext(input.db, {
      ownerId: input.ownerId,
      worldId: input.worldId,
      actorId,
      budgetTokens: 500,
    })
    const toolset = buildWorldToolset({
      db: input.db,
      ownerId: input.ownerId,
      worldId: input.worldId,
      actorId,
      userActorId: input.userActorId,
      userText: input.content,
      // 和主角色、和购买兜底共用同一个前缀：这一轮同一件商品只会成交一次，
      // 店员再调一次 purchase_product 读到的是「已经买过」，不会二次扣款
      generationKey: input.generationKey,
      actionJournal: input.actionJournal,
    })

    const messages: ChatMessage[] = [
      {
        role: 'system',
        content: buildNpcSystemPrompt({
          npc,
          worldText: context.text,
          atlasText: await worldService
            .buildWorldAtlas(input.db, { ownerId: input.ownerId, worldId: input.worldId })
            .then((bundle) => bundle.text)
            .catch(() => null),
          userName: input.userName,
          lastPurchase,
        }),
      },
      ...history.map((row) => {
        // 只有 NPC 自己以前说过的话才是 assistant；用户、主角色、其他 NPC 和旁白
        // 都必须留在 user 侧并标出说话人，否则 NPC 会把别人的台词当成自己说过的
        if (row.senderType === 'user') {
          return { role: 'user' as const, content: row.content }
        }
        if (row.senderType === 'actor' && row.meta?.actor?.id === actorId) {
          return { role: 'assistant' as const, content: row.content }
        }
        if (row.senderType === 'actor') {
          const name = row.meta?.actor?.name?.trim() || '在场的角色'
          return { role: 'user' as const, content: `（${name}：${row.content}）` }
        }
        if (row.senderType === 'ai') {
          return { role: 'user' as const, content: `（${input.primaryName}：${row.content}）` }
        }
        // 系统旁白（到了某地、买了什么）不是谁说的话
        return { role: 'user' as const, content: `（旁白：${row.content}）` }
      }),
      { role: 'user', content: input.content },
    ]
    const outcomeBlock = input.actionJournal.prompt()
    if (outcomeBlock) messages.push({ role: 'system', content: outcomeBlock })

    let reply = ''
    try {
      const upstream = await runToolLoop({
        db: input.db,
        apiKeys: input.apiKeys,
        baseUrl: input.provider.base_url,
        model: input.model,
        temperature: 0.7,
        maxTokens: Math.min(input.provider.max_tokens, 600),
        messages,
        tools: toolset.tools,
        executeTool: (name, argsJson) => toolset.call(name, argsJson),
        record: {
          db: input.db,
          ownerId: input.ownerId,
          conversationId: input.conversationId,
          providerId: input.provider.id,
          kind: 'chat',
        },
      })
      reply = upstream.content.trim()
    } catch {
      // NPC 这轮失败不能拖垮主对话：安静跳过，主角色照常回复
      continue
    }

    if (toolset.actions().length > 0) result.producedEvent = true
    if (!reply) continue

    await appendSystemMessage(input.db, {
      conversationId: input.conversationId,
      senderType: 'actor',
      type: 'text',
      content: reply,
      meta: { actor: { id: actorId, name: npc.name, role: npc.title } },
    })
    await worldService.rememberForActor(input.db, {
      ownerId: input.ownerId,
      actorId,
      content: `${input.userName}对你说「${input.content.slice(0, 40)}」`,
      importance: 0.45,
    })
    result.spoken.push({ id: actorId, name: npc.name })
    result.replied += 1
  }

  // 不在场同样是服务端确认的拒绝，主角色和用户读到同一结果。
  if (missing.length > 0) {
    await input.actionJournal.record({
      kind: 'presence',
      status: 'rejected',
      key: JSON.stringify(missing),
      text: `${missing.join('、')}不在这里，听不到你说话`,
    })
  }

  return result
}
