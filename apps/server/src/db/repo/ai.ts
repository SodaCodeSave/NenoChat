import type {
  AiContextLimits,
  AiContextTier,
  AiGlobalSettings,
  AiPersona,
  AiProvider,
  AiProviderModel,
  AiSession,
  PersonaRelationship,
  PersonaPromptFormat,
  PersonaSystemPromptMode,
  ProactiveConfig,
  ProactiveMode,
  RelationshipStage,
  ReplyStyle,
} from '@nenochat/shared'
import {
  AI_CONTEXT_LIMITS,
  AI_CONTEXT_TIERS,
  ChatMode,
  DEFAULT_AI_CONTEXT_LIMITS,
  GROUP_AI_DEFAULTS,
  MOMENT_AI_DEFAULTS,
  PROACTIVE_DEFAULTS,
  RELATIONSHIP_STAGE_LABELS,
  SEGMENT_REPLY_DEFAULTS,
  ulid,
} from '@nenochat/shared'
import { all, one, run, type Executor } from '../index'
import { now } from '../../util/clock'

/* ------------------------------- 服务商 ------------------------------- */

export interface ProviderRow {
  id: string
  owner_id: string
  name: string
  base_url: string
  api_key_enc: string | null
  key_location: string
  icon_url: string | null
  model: string
  vision_model: string | null
  context_window: number | null
  models_json: string | null
  temperature: number
  max_tokens: number
  extra_headers: string | null
  is_default: number
  balance: string | null
  balance_currency: string | null
  balance_checked_at: number | null
  created_at: number
  updated_at: number
  deleted_at: number | null
}

/** models_json 解析失败或不是数组时按空列表处理，坏数据不影响服务商正常使用 */
export function parseProviderModels(raw: string | null): AiProviderModel[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter(
        (item): item is AiProviderModel =>
          typeof item === 'object' &&
          item !== null &&
          typeof (item as AiProviderModel).model === 'string' &&
          (item as AiProviderModel).model.length > 0,
      )
      // 旧数据没有 priceCached / contextWindow 字段，规范成 null，避免透传 undefined
      .map((item) => ({ ...item, priceCached: item.priceCached ?? null, contextWindow: item.contextWindow ?? null }))
  } catch {
    return []
  }
}

export function mapProvider(row: ProviderRow, apiKeyMasked: string | null = null): AiProvider {
  return {
    id: row.id,
    ownerId: row.owner_id,
    name: row.name,
    baseUrl: row.base_url,
    apiKeyMasked,
    iconUrl: row.icon_url,
    model: row.model,
    visionModel: row.vision_model,
    contextWindow: row.context_window,
    models: parseProviderModels(row.models_json),
    temperature: row.temperature,
    maxTokens: row.max_tokens,
    isDefault: row.is_default === 1,
    balance: row.balance,
    balanceCurrency: row.balance_currency,
    balanceCheckedAt: row.balance_checked_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export async function listProviders(db: Executor, ownerId: string): Promise<ProviderRow[]> {
  return all<ProviderRow>(
    db,
    'SELECT * FROM ai_providers WHERE owner_id = ? AND deleted_at IS NULL ORDER BY created_at',
    [ownerId],
  )
}

export async function findProvider(db: Executor, id: string): Promise<ProviderRow | undefined> {
  return one<ProviderRow>(db, 'SELECT * FROM ai_providers WHERE id = ? AND deleted_at IS NULL', [id])
}

export interface CreateProviderInput {
  ownerId: string
  name: string
  baseUrl: string
  apiKeyEnc: string | null
  iconUrl?: string | null
  model: string
  visionModel?: string | null
  contextWindow?: number | null
  models?: AiProviderModel[] | null
  temperature?: number
  maxTokens?: number
  isDefault?: boolean
}

export async function createProvider(db: Executor, input: CreateProviderInput): Promise<ProviderRow> {
  const ts = now()
  const id = ulid()
  // RETURNING 一次拿到落库后的完整行，省去额外的回读查询
  const row = await one<ProviderRow>(
    db,
    `INSERT INTO ai_providers
       (id, owner_id, name, base_url, api_key_enc, key_location, icon_url, model, vision_model, context_window,
        models_json, temperature, max_tokens, extra_headers, is_default, created_at, updated_at, deleted_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, NULL)
     RETURNING *`,
    [
      id,
      input.ownerId,
      input.name,
      input.baseUrl,
      input.apiKeyEnc,
      'server',
      input.iconUrl ?? null,
      input.model,
      input.visionModel ?? null,
      input.contextWindow ?? null,
      input.models?.length ? JSON.stringify(input.models) : null,
      input.temperature ?? 0.8,
      input.maxTokens ?? 2048,
      input.isDefault ? 1 : 0,
      ts,
      ts,
    ],
  )
  if (!row) throw new Error('创建服务商后回读失败')
  return row
}

export async function updateProvider(
  db: Executor,
  id: string,
  patch: Partial<CreateProviderInput> & { apiKeyEnc?: string | null; name?: string; baseUrl?: string; model?: string },
): Promise<ProviderRow> {
  const current = await findProvider(db, id)
  if (!current) throw new Error('服务商不存在')

  const row = await one<ProviderRow>(
    db,
    `UPDATE ai_providers
     SET name = ?, base_url = ?, api_key_enc = ?, key_location = ?, icon_url = ?, model = ?, vision_model = ?,
         context_window = ?, models_json = ?, temperature = ?, max_tokens = ?, is_default = ?, updated_at = ?
     WHERE id = ?
     RETURNING *`,
    [
      patch.name ?? current.name,
      patch.baseUrl ?? current.base_url,
      patch.apiKeyEnc === undefined ? current.api_key_enc : patch.apiKeyEnc,
      'server',
      patch.iconUrl === undefined ? current.icon_url : patch.iconUrl || null,
      patch.model ?? current.model,
      patch.visionModel === undefined ? current.vision_model : patch.visionModel || null,
      patch.contextWindow === undefined ? current.context_window : patch.contextWindow,
      // undefined = 不改动；数组（含空数组）= 整体替换，空数组即清空列表
      patch.models === undefined ? current.models_json : patch.models?.length ? JSON.stringify(patch.models) : null,
      patch.temperature ?? current.temperature,
      patch.maxTokens ?? current.max_tokens,
      patch.isDefault === undefined ? current.is_default : patch.isDefault ? 1 : 0,
      now(),
      id,
    ],
  )
  if (!row) throw new Error('更新服务商后回读失败')
  return row
}

export async function softDeleteProvider(db: Executor, id: string): Promise<void> {
  await run(db, 'UPDATE ai_providers SET deleted_at = ?, updated_at = ? WHERE id = ?', [now(), now(), id])
}

/** 只写余额缓存，不碰 updated_at，避免触发同步 */
export async function saveProviderBalance(
  db: Executor,
  id: string,
  balance: { amount: string; currency: string } | null,
): Promise<void> {
  await run(
    db,
    'UPDATE ai_providers SET balance = ?, balance_currency = ?, balance_checked_at = ? WHERE id = ?',
    [balance?.amount ?? null, balance?.currency ?? null, now(), id],
  )
}

/* ----------------------------- 服务商 API Key ----------------------------- */

export interface ProviderKeyRow {
  id: string
  provider_id: string
  owner_id: string
  label: string
  api_key_enc: string
  models_json: string | null
  priority: number
  enabled: number
  last_used_at: number | null
  created_at: number
  updated_at: number
  deleted_at: number | null
}

/** 绑定模型只存字符串数组，坏了就按空列表（兜底全部模型）处理 */
export function parseKeyModels(raw: string | null): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter((item): item is string => typeof item === 'string' && item.length > 0)
  } catch {
    return []
  }
}

export async function listProviderKeys(db: Executor, providerId: string): Promise<ProviderKeyRow[]> {
  return all<ProviderKeyRow>(
    db,
    'SELECT * FROM ai_provider_keys WHERE provider_id = ? AND deleted_at IS NULL ORDER BY priority, created_at',
    [providerId],
  )
}

export async function findProviderKey(db: Executor, id: string): Promise<ProviderKeyRow | undefined> {
  return one<ProviderKeyRow>(db, 'SELECT * FROM ai_provider_keys WHERE id = ? AND deleted_at IS NULL', [id])
}

export interface CreateProviderKeyInput {
  providerId: string
  ownerId: string
  label: string
  apiKeyEnc: string
  models: string[]
  priority: number
  enabled: boolean
}

export async function createProviderKey(
  db: Executor,
  input: CreateProviderKeyInput,
): Promise<ProviderKeyRow> {
  const ts = now()
  const row = await one<ProviderKeyRow>(
    db,
    `INSERT INTO ai_provider_keys
       (id, provider_id, owner_id, label, api_key_enc, models_json, priority, enabled, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     RETURNING *`,
    [
      ulid(),
      input.providerId,
      input.ownerId,
      input.label,
      input.apiKeyEnc,
      input.models.length > 0 ? JSON.stringify(input.models) : null,
      input.priority,
      input.enabled ? 1 : 0,
      ts,
      ts,
    ],
  )
  if (!row) throw new Error('创建 API Key 后回读失败')
  return row
}

export interface UpdateProviderKeyInput {
  label?: string
  apiKeyEnc?: string | null
  models?: string[]
  priority?: number
  enabled?: boolean
}

export async function updateProviderKey(
  db: Executor,
  id: string,
  patch: UpdateProviderKeyInput,
): Promise<void> {
  const current = await findProviderKey(db, id)
  if (!current) throw new Error('API Key 不存在')
  await run(
    db,
    `UPDATE ai_provider_keys
     SET label = ?, api_key_enc = ?, models_json = ?, priority = ?, enabled = ?, updated_at = ?
     WHERE id = ?`,
    [
      patch.label ?? current.label,
      patch.apiKeyEnc === undefined ? current.api_key_enc : patch.apiKeyEnc,
      patch.models === undefined
        ? current.models_json
        : patch.models.length > 0
          ? JSON.stringify(patch.models)
          : null,
      patch.priority ?? current.priority,
      patch.enabled === undefined ? current.enabled : patch.enabled ? 1 : 0,
      now(),
      id,
    ],
  )
}

export async function softDeleteProviderKey(db: Executor, id: string): Promise<void> {
  await run(db, 'UPDATE ai_provider_keys SET deleted_at = ?, updated_at = ? WHERE id = ?', [
    now(),
    now(),
    id,
  ])
}

/** 记一次成功使用，同优先级的 Key 靠它轮转 */
export async function touchProviderKey(db: Executor, id: string): Promise<void> {
  await run(db, 'UPDATE ai_provider_keys SET last_used_at = ? WHERE id = ?', [now(), id])
}

/* ----------------------------- 图片描述缓存 ----------------------------- */

/** 同一张图（sha256 相同）只识图一次，命中直接返回缓存的描述 */
export async function findImageDescription(db: Executor, sha256: string): Promise<string | null> {
  const row = await one<{ description: string }>(
    db,
    'SELECT description FROM ai_image_descriptions WHERE sha256 = ?',
    [sha256],
  )
  return row?.description ?? null
}

export async function saveImageDescription(
  db: Executor,
  sha256: string,
  description: string,
  model: string | null,
): Promise<void> {
  const ts = now()
  await run(
    db,
    `INSERT INTO ai_image_descriptions (sha256, description, model, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(sha256) DO UPDATE SET description = excluded.description, updated_at = excluded.updated_at`,
    [sha256, description, model, ts, ts],
  )
}

export async function defaultProvider(db: Executor, ownerId: string): Promise<ProviderRow | undefined> {
  return one<ProviderRow>(
    db,
    `SELECT * FROM ai_providers WHERE owner_id = ? AND deleted_at IS NULL
     ORDER BY is_default DESC, created_at LIMIT 1`,
    [ownerId],
  )
}

/** 管理面板配置的服务器供应商统一挂在这个影子账号名下（0039 迁移种入） */
export const SYSTEM_AI_OWNER_ID = 'system-ai'

/** 共享开关存 server_settings（JSON 编码）；键没出现或解析失败一律视为关 */
export async function isSharedModeEnabled(db: Executor): Promise<boolean> {
  const row = await one<{ value: string }>(db, 'SELECT value FROM server_settings WHERE key = ?', [
    'ai_shared_mode',
  ])
  if (!row) return false
  try {
    return JSON.parse(row.value) === true
  } catch {
    return false
  }
}

/** 共享模式开启时返回服务器供应商列表，否则空数组（识图等按条件扫描的场景用） */
export async function listSharedProvidersIfEnabled(db: Executor): Promise<ProviderRow[]> {
  if (!(await isSharedModeEnabled(db))) return []
  return listProviders(db, SYSTEM_AI_OWNER_ID)
}

/**
 * 生成时的供应商解析。
 * 共享模式开启 = 自定义供应商整体禁用：无视角色/会话/客户端指定，一律服务器供应商；
 * 关闭时只认用户自己的。
 */
export async function defaultProviderWithShared(
  db: Executor,
  ownerId: string,
): Promise<ProviderRow | undefined> {
  if (await isSharedModeEnabled(db)) {
    return defaultProvider(db, SYSTEM_AI_OWNER_ID)
  }
  return defaultProvider(db, ownerId)
}

/* -------------------------------- 人设 -------------------------------- */

export interface PersonaRow {
  id: string
  owner_id: string
  /** 影子账号 id，角色进群/加好友时用它 */
  user_id: string | null
  name: string
  avatar_url: string | null
  system_prompt: string
  /** 角色设定：简介 / 性格 / 场景，各自独立存储 */
  description: string
  personality: string
  scenario: string
  /** 外貌特征：只供生图工具按需注入 */
  appearance: string
  /** 参考图附件地址：生图时作为图生图的输入图 */
  reference_image_url: string
  /** 只给人看，不注入模型 */
  creator_notes: string
  /** 角色标签 JSON 数组，元数据 */
  tags: string
  /** append = 追加在全局提示词之后；replace = 替换全局提示词（SillyTavern V2 语义） */
  system_prompt_mode: string
  /** 角色设定格式：legacy / structured；NULL = 未设置，读取时按内容判断 */
  prompt_format: string | null
  /** NenoChat 扩展字段 */
  speech_style: string
  behavior_rules: string
  example_messages: string
  post_history_instructions: string
  /** 备用开场白 JSON 数组；greeting 是首次对话内容 */
  alternate_greetings: string
  /** 导入来源标记（如 sillytavern_v2） */
  card_spec: string | null
  /** 导入时的原始角色卡 JSON，导出时还原未建模字段 */
  card_raw: string | null
  greeting: string | null
  interests: string
  card: string | null
  card_url: string | null
  card_filename: string | null
  in_contacts: number
  provider_id: string | null
  model_override: string | null
  temperature: number | null
  reply_style: string
  /** 角色级表情包白名单 JSON 数组；NULL = 跟随全局授权 */
  sticker_pack_ids: string | null
  /** 与用户的关系阶段；描述为空表示还没建立关系 */
  relationship_stage: string
  relationship_description: string
  /** 新会话的默认对话模式：daily / roleplay */
  default_chat_mode: string
  proactive_enabled: number
  proactive_config: string | null
  proactive_mode: string
  last_proactive_at: number | null
  /** 1 = 系统内置角色，不可编辑与删除 */
  is_system: number
  /** 1 = 通用助手容器，关闭扮演后所有 AI 对话都落在它上面 */
  is_assistant: number
  created_at: number
  updated_at: number
  deleted_at: number | null
}

/** interests 列存 JSON 数组字符串，解析失败一律当空数组（历史数据兼容） */
function parseInterests(raw: string | null): string[] {
  return parseStringList(raw)
}

/**
 * 通用的 JSON 字符串数组列解析：兴趣、角色标签、备用开场白都用它。
 * 历史数据里可能是空串或坏 JSON，一律当空数组，不让一条脏数据把整个角色读崩。
 */
function parseStringList(raw: string | null): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter((item): item is string => typeof item === 'string' && item.length > 0)
  } catch {
    return []
  }
}

function parseProactive(row: PersonaRow): ProactiveConfig {
  if (row.proactive_config) {
    try {
      const parsed = JSON.parse(row.proactive_config) as Partial<ProactiveConfig>
      return {
        enabled: parsed.enabled ?? row.proactive_enabled === 1,
        triggerMode: parsed.triggerMode,
        minIdleHours: parsed.minIdleHours ?? PROACTIVE_DEFAULTS.minIdleHours,
        maxPerDay: parsed.maxPerDay ?? PROACTIVE_DEFAULTS.maxPerDay,
        chanceUnit: parsed.chanceUnit,
        chanceProbability: parsed.chanceProbability,
        chanceCooldownMinutes: parsed.chanceCooldownMinutes,
        windowStart: parsed.windowStart,
        windowEnd: parsed.windowEnd,
      }
    } catch {
      /* 落到默认值 */
    }
  }
  return {
    enabled: row.proactive_enabled === 1,
    minIdleHours: PROACTIVE_DEFAULTS.minIdleHours,
    maxPerDay: PROACTIVE_DEFAULTS.maxPerDay,
  }
}

/**
 * sticker_pack_ids 列存 JSON 数组字符串；解析失败或空数组一律当「跟随全局」（null）。
 * 只有显式存了至少一个分组 id 才算白名单模式。
 */
export function parseStickerPackIds(raw: string | null): string[] | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return null
    const ids = parsed.filter((item): item is string => typeof item === 'string' && item.length > 0)
    return ids.length > 0 ? ids : null
  } catch {
    return null
  }
}

/** relationship_stage 列的容错解析：没存过的旧值一律回退陌生 */
function parseRelationshipStage(raw: string): RelationshipStage {
  return (raw in RELATIONSHIP_STAGE_LABELS ? raw : 'stranger') as RelationshipStage
}

/** 描述为空表示还没建立关系，统一映射成 null */
function parseRelationship(row: PersonaRow): PersonaRelationship | null {
  const description = row.relationship_description?.trim() ?? ''
  if (!description) return null
  return { stage: parseRelationshipStage(row.relationship_stage), description }
}

export function mapPersona(row: PersonaRow): AiPersona {
  return {
    id: row.id,
    ownerId: row.owner_id,
    userId: row.user_id,
    name: row.name,
    avatarUrl: row.avatar_url,
    systemPrompt: row.system_prompt,
    description: row.description || null,
    personality: row.personality || null,
    scenario: row.scenario || null,
    appearance: row.appearance || null,
    referenceImageUrl: row.reference_image_url || null,
    creatorNotes: row.creator_notes || null,
    tags: parseStringList(row.tags),
    systemPromptMode: row.system_prompt_mode === 'replace' ? 'replace' : 'append',
    promptFormat:
      row.prompt_format === 'legacy' || row.prompt_format === 'structured'
        ? row.prompt_format
        : null,
    speechStyle: row.speech_style || null,
    behaviorRules: row.behavior_rules || null,
    exampleMessages: row.example_messages || null,
    postHistoryInstructions: row.post_history_instructions || null,
    alternateGreetings: parseStringList(row.alternate_greetings),
    cardSpec: row.card_spec,
    cardRaw: row.card_raw,
    greeting: row.greeting,
    interests: parseInterests(row.interests),
    card: row.card,
    cardUrl: row.card_url,
    cardFilename: row.card_filename,
    inContacts: row.in_contacts === 1,
    providerId: row.provider_id,
    modelOverride: row.model_override,
    temperature: row.temperature,
    replyStyle: row.reply_style as ReplyStyle,
    stickerPackIds: parseStickerPackIds(row.sticker_pack_ids),
    relationship: parseRelationship(row),
    proactive: parseProactive(row),
    proactiveMode: row.proactive_mode === 'custom' ? 'custom' : 'global',
    defaultChatMode: toChatMode(row.default_chat_mode),
    lastProactiveAt: row.last_proactive_at,
    isSystem: row.is_system === 1,
    isAssistant: row.is_assistant === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

/** 备用开场白的解析：格式坏了当没有，不影响首条开场白 */
export function alternateGreetingsOf(row: PersonaRow): string[] {
  return parseStringList(row.alternate_greetings)
}

export async function listPersonas(db: Executor, ownerId: string): Promise<PersonaRow[]> {
  return all<PersonaRow>(
    db,
    'SELECT * FROM ai_personas WHERE owner_id = ? AND deleted_at IS NULL ORDER BY created_at',
    [ownerId],
  )
}

export async function findPersona(db: Executor, id: string): Promise<PersonaRow | undefined> {
  return one<PersonaRow>(db, 'SELECT * FROM ai_personas WHERE id = ? AND deleted_at IS NULL', [id])
}

export interface CreatePersonaInput {
  ownerId: string
  name: string
  systemPrompt: string
  avatarUrl?: string | null
  interests?: string[]
  /** 角色设定三件套 */
  description?: string | null
  personality?: string | null
  scenario?: string | null
  /** 外貌特征：只供生图工具按需注入 */
  appearance?: string | null
  /** 参考图附件地址：生图时作为图生图的输入图 */
  referenceImageUrl?: string | null
  /** 元数据：只给人看，不注入模型 */
  creatorNotes?: string | null
  tags?: string[]
  /** 角色提示词的注入方式 */
  systemPromptMode?: PersonaSystemPromptMode
  /** 角色设定的格式；null = 未设置，按内容自动判断 */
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
  stickerPackIds?: string[] | null
  /** 初始关系；不传或 null 表示还没建立关系 */
  relationship?: PersonaRelationship | null
  proactive?: Partial<ProactiveConfig>
  proactiveMode?: ProactiveMode
  /** 新会话的默认对话模式；不传按 daily */
  defaultChatMode?: ChatMode
}

/** 空串与 null 在库里统一存空串：列全是 NOT NULL DEFAULT ''，读的时候再转回 null */
function textOrEmpty(value: string | null | undefined): string {
  return (value ?? '').trim()
}

function jsonList(values: string[] | undefined): string {
  return JSON.stringify((values ?? []).filter((item) => item.trim().length > 0))
}

export async function createPersona(db: Executor, input: CreatePersonaInput): Promise<PersonaRow> {
  const ts = now()
  const id = ulid()
  const proactive: ProactiveConfig = {
    enabled: input.proactive?.enabled ?? false,
    triggerMode: input.proactive?.triggerMode,
    minIdleHours: input.proactive?.minIdleHours ?? PROACTIVE_DEFAULTS.minIdleHours,
    maxPerDay: input.proactive?.maxPerDay ?? PROACTIVE_DEFAULTS.maxPerDay,
    chanceUnit: input.proactive?.chanceUnit,
    chanceProbability: input.proactive?.chanceProbability,
    chanceCooldownMinutes: input.proactive?.chanceCooldownMinutes,
    windowStart: input.proactive?.windowStart,
    windowEnd: input.proactive?.windowEnd,
  }
  // 显式开了主动消息却没说是哪种模式，按「没打算跟随全局」处理
  const mode: ProactiveMode = input.proactiveMode ?? (proactive.enabled ? 'custom' : 'global')
  const relationship = input.relationship?.description.trim()
    ? {
        stage: parseRelationshipStage(input.relationship.stage),
        description: input.relationship.description.trim(),
      }
    : null

  const row = await one<PersonaRow>(
    db,
    `INSERT INTO ai_personas
       (id, owner_id, name, avatar_url, system_prompt, greeting, interests, card, card_url,
        card_filename, in_contacts, provider_id, model_override, temperature, reply_style,
        sticker_pack_ids, relationship_stage, relationship_description,
        proactive_enabled, proactive_config, proactive_mode,
        description, personality, scenario, appearance, reference_image_url,
        creator_notes, tags, system_prompt_mode,
        prompt_format, speech_style, behavior_rules, example_messages, post_history_instructions,
        alternate_greetings, card_spec, card_raw,
        last_proactive_at, default_chat_mode, created_at, updated_at, deleted_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
             ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, NULL)
     RETURNING *`,
    [
      id,
      input.ownerId,
      input.name,
      input.avatarUrl ?? null,
      input.systemPrompt,
      input.greeting ?? null,
      JSON.stringify(input.interests ?? []),
      input.card ?? null,
      input.cardUrl ?? null,
      input.cardFilename ?? null,
      input.inContacts === false ? 0 : 1,
      input.providerId ?? null,
      input.modelOverride ?? null,
      input.temperature ?? null,
      input.replyStyle ?? 'chatty',
      input.stickerPackIds?.length ? JSON.stringify(input.stickerPackIds) : null,
      relationship?.stage ?? 'stranger',
      relationship?.description ?? '',
      proactive.enabled ? 1 : 0,
      JSON.stringify(proactive),
      mode,
      textOrEmpty(input.description),
      textOrEmpty(input.personality),
      textOrEmpty(input.scenario),
      textOrEmpty(input.appearance),
      textOrEmpty(input.referenceImageUrl),
      textOrEmpty(input.creatorNotes),
      jsonList(input.tags),
      input.systemPromptMode === 'replace' ? 'replace' : 'append',
      input.promptFormat ?? null,
      textOrEmpty(input.speechStyle),
      textOrEmpty(input.behaviorRules),
      textOrEmpty(input.exampleMessages),
      textOrEmpty(input.postHistoryInstructions),
      jsonList(input.alternateGreetings),
      input.cardSpec ?? null,
      input.cardRaw ?? null,
      input.defaultChatMode === 'roleplay' ? 'roleplay' : 'daily',
      ts,
      ts,
    ],
  )
  if (!row) throw new Error('创建角色后回读失败')
  return row
}

export interface UpdatePersonaInput {
  name?: string
  systemPrompt?: string
  avatarUrl?: string | null
  interests?: string[]
  description?: string | null
  personality?: string | null
  scenario?: string | null
  appearance?: string | null
  referenceImageUrl?: string | null
  creatorNotes?: string | null
  tags?: string[]
  systemPromptMode?: PersonaSystemPromptMode
  /** 角色设定的格式；null = 未设置，按内容自动判断 */
  promptFormat?: PersonaPromptFormat | null
  speechStyle?: string | null
  behaviorRules?: string | null
  exampleMessages?: string | null
  postHistoryInstructions?: string | null
  alternateGreetings?: string[]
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
  stickerPackIds?: string[] | null
  /** undefined = 不改；null = 清掉关系；对象 = 整体覆盖阶段与描述 */
  relationship?: PersonaRelationship | null
  proactive?: Partial<ProactiveConfig>
  proactiveMode?: ProactiveMode
  /** 新会话的默认对话模式；只影响之后新建的会话 */
  defaultChatMode?: ChatMode
}

export async function updatePersona(db: Executor, id: string, patch: UpdatePersonaInput): Promise<PersonaRow> {
  const current = await findPersona(db, id)
  if (!current) throw new Error('角色不存在')

  const nextProactive: ProactiveConfig = {
    ...parseProactive(current),
    ...patch.proactive,
  }
  // 单独打开主动消息的角色自动切成自定义模式，避免「勾了却没生效」
  const nextMode: ProactiveMode =
    patch.proactiveMode ??
    (patch.proactive?.enabled === true
      ? 'custom'
      : current.proactive_mode === 'custom'
        ? 'custom'
        : 'global')
  const nextRelationship = patch.relationship?.description.trim()
    ? {
        stage: parseRelationshipStage(patch.relationship.stage),
        description: patch.relationship.description.trim(),
      }
    : null

  const row = await one<PersonaRow>(
    db,
    `UPDATE ai_personas
     SET name = ?, avatar_url = ?, system_prompt = ?, greeting = ?, interests = ?, card = ?,
         card_url = ?, card_filename = ?, in_contacts = ?, provider_id = ?,
         model_override = ?, temperature = ?, reply_style = ?, sticker_pack_ids = ?,
         relationship_stage = ?, relationship_description = ?,
         proactive_enabled = ?, proactive_config = ?, proactive_mode = ?,
         description = ?, personality = ?, scenario = ?, appearance = ?,
         reference_image_url = ?, creator_notes = ?, tags = ?,
         system_prompt_mode = ?, speech_style = ?, behavior_rules = ?, example_messages = ?,
         post_history_instructions = ?, alternate_greetings = ?, card_spec = ?, card_raw = ?,
         prompt_format = ?, default_chat_mode = ?, updated_at = ?
     WHERE id = ?
     RETURNING *`,
    [
      patch.name ?? current.name,
      patch.avatarUrl === undefined ? current.avatar_url : patch.avatarUrl,
      patch.systemPrompt ?? current.system_prompt,
      patch.greeting === undefined ? current.greeting : patch.greeting,
      patch.interests === undefined ? current.interests : JSON.stringify(patch.interests),
      patch.card === undefined ? current.card : patch.card,
      patch.cardUrl === undefined ? current.card_url : patch.cardUrl,
      patch.cardFilename === undefined ? current.card_filename : patch.cardFilename,
      patch.inContacts === undefined ? current.in_contacts : patch.inContacts ? 1 : 0,
      patch.providerId === undefined ? current.provider_id : patch.providerId,
      patch.modelOverride === undefined ? current.model_override : patch.modelOverride,
      patch.temperature === undefined ? current.temperature : patch.temperature,
      patch.replyStyle ?? current.reply_style,
      // 空数组与 undefined 语义不同：undefined = 不改，[] / null = 清空白名单回到跟随全局
      patch.stickerPackIds === undefined
        ? current.sticker_pack_ids
        : patch.stickerPackIds?.length
          ? JSON.stringify(patch.stickerPackIds)
          : null,
      // undefined = 不改，null 或空描述 = 清掉关系回到「还没建立」
      patch.relationship === undefined ? current.relationship_stage : (nextRelationship?.stage ?? 'stranger'),
      patch.relationship === undefined ? current.relationship_description : (nextRelationship?.description ?? ''),
      nextProactive.enabled ? 1 : 0,
      JSON.stringify(nextProactive),
      nextMode,
      // 结构化字段：undefined = 不改，null / '' = 清空
      patch.description === undefined ? current.description : textOrEmpty(patch.description),
      patch.personality === undefined ? current.personality : textOrEmpty(patch.personality),
      patch.scenario === undefined ? current.scenario : textOrEmpty(patch.scenario),
      patch.appearance === undefined ? current.appearance : textOrEmpty(patch.appearance),
      patch.referenceImageUrl === undefined
        ? current.reference_image_url
        : textOrEmpty(patch.referenceImageUrl),
      patch.creatorNotes === undefined ? current.creator_notes : textOrEmpty(patch.creatorNotes),
      patch.tags === undefined ? current.tags : jsonList(patch.tags),
      patch.systemPromptMode === undefined
        ? current.system_prompt_mode
        : patch.systemPromptMode === 'replace'
          ? 'replace'
          : 'append',
      patch.speechStyle === undefined ? current.speech_style : textOrEmpty(patch.speechStyle),
      patch.behaviorRules === undefined ? current.behavior_rules : textOrEmpty(patch.behaviorRules),
      patch.exampleMessages === undefined ? current.example_messages : textOrEmpty(patch.exampleMessages),
      patch.postHistoryInstructions === undefined
        ? current.post_history_instructions
        : textOrEmpty(patch.postHistoryInstructions),
      patch.alternateGreetings === undefined
        ? current.alternate_greetings
        : jsonList(patch.alternateGreetings),
      patch.cardSpec === undefined ? current.card_spec : patch.cardSpec,
      patch.cardRaw === undefined ? current.card_raw : patch.cardRaw,
      // undefined = 不改，null = 回到「按内容自动判断」
      patch.promptFormat === undefined ? current.prompt_format : patch.promptFormat,
      patch.defaultChatMode ?? current.default_chat_mode,
      now(),
      id,
    ],
  )
  if (!row) throw new Error('更新角色后回读失败')
  return row
}

export async function softDeletePersona(db: Executor, id: string): Promise<void> {
  await run(db, 'UPDATE ai_personas SET deleted_at = ?, updated_at = ? WHERE id = ?', [now(), now(), id])
}

/** 建角色时先插 persona 再补影子账号，两边 id 一一对应 */
export async function setPersonaUserId(db: Executor, id: string, userId: string): Promise<void> {
  await run(db, 'UPDATE ai_personas SET user_id = ?, updated_at = ? WHERE id = ?', [userId, now(), id])
}

/** 按影子账号反查角色：群成员里哪些是 AI 靠它判断 */
export async function findPersonaByUserId(db: Executor, userId: string): Promise<PersonaRow | undefined> {
  return one<PersonaRow>(db, 'SELECT * FROM ai_personas WHERE user_id = ? AND deleted_at IS NULL', [userId])
}

/* ---------------------------- 自动互动全局设置 ---------------------------- */

export interface GlobalSettingsRow {
  user_id: string
  proactive_enabled: number
  proactive_config: string
  moments_enabled: number
  moments_posts_per_day: number
  moments_comments_per_day: number
  moments_likes_per_day: number
  group_enabled: number
  group_replies_per_day: number
  group_replies_per_message: number
  group_reply_probability: number | null
  group_reply_cooldown_minutes: number | null
  group_autonomy_per_day: number
  segment_enabled: number
  segment_pattern: string
  stream_enabled: number
  relationship_enabled: number
  debug_mode: number
  galgame_enabled: number
  default_model_provider_id: string | null
  default_model: string | null
  vision_model_provider_id: string | null
  vision_model: string | null
  memory_model_provider_id: string | null
  memory_model: string | null
  embedding_model_provider_id: string | null
  embedding_model: string | null
  moments_model_provider_id: string | null
  moments_model: string | null
  advanced_mode: number
  context_limits: string
  updated_at: number
}

export async function findGlobalSettings(db: Executor, userId: string): Promise<GlobalSettingsRow | undefined> {
  return one<GlobalSettingsRow>(db, 'SELECT * FROM ai_global_settings WHERE user_id = ?', [userId])
}

/**
 * 解析上下文设置：库里存的是用户改过的字段，缺的按默认补齐；
 * 脏数据（非数字、越界、坏 JSON）一律回退默认值，不让一条坏记录把回复打挂。
 */
function parseContextLimits(raw: string | null | undefined): AiContextLimits {
  const fallback = DEFAULT_AI_CONTEXT_LIMITS
  if (!raw) return { ...fallback }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { ...fallback }
  }
  if (!parsed || typeof parsed !== 'object') return { ...fallback }
  const source = parsed as Record<string, unknown>
  const pick = (value: unknown, base: number, min: number, max: number): number =>
    typeof value === 'number' && Number.isFinite(value)
      ? Math.min(max, Math.max(min, Math.round(value)))
      : base
  return {
    // 档位只认枚举里的值，库里的脏数据一律回落到均衡档
    tier: AI_CONTEXT_TIERS.includes(source.tier as AiContextTier)
      ? (source.tier as AiContextTier)
      : 'balanced',
    historyMessages: pick(source.historyMessages, fallback.historyMessages, 2, 200),
    historyTokens: pick(source.historyTokens, fallback.historyTokens, 200, 64000),
    personaTokens: pick(source.personaTokens, fallback.personaTokens, 200, 64000),
    memoryTokens: pick(source.memoryTokens, fallback.memoryTokens, 0, 16000),
    connectorTokens: pick(source.connectorTokens, fallback.connectorTokens, 0, 32000),
  }
}

/**
 * 读设置：没有记录时返回默认值而不是 undefined，
 * 调用方（调度器、设置页）都不需要再写一套兜底。
 */
export async function readGlobalSettings(db: Executor, userId: string): Promise<AiGlobalSettings> {
  const row = await findGlobalSettings(db, userId)
  const fallback: AiGlobalSettings = {
    proactiveEnabled: false,
    minIdleHours: PROACTIVE_DEFAULTS.minIdleHours,
    maxPerDay: PROACTIVE_DEFAULTS.maxPerDay,
    triggerMode: PROACTIVE_DEFAULTS.triggerMode,
    chanceUnit: PROACTIVE_DEFAULTS.chanceUnit,
    chanceProbability: PROACTIVE_DEFAULTS.chanceProbability,
    chanceCooldownMinutes: PROACTIVE_DEFAULTS.chanceCooldownMinutes,
    windowStart: null,
    windowEnd: null,
    momentsEnabled: false,
    momentsPostsPerDay: MOMENT_AI_DEFAULTS.postsPerDay,
    momentsCommentsPerDay: MOMENT_AI_DEFAULTS.commentsPerDay,
    momentsLikesPerDay: MOMENT_AI_DEFAULTS.likesPerDay,
    groupEnabled: true,
    groupRepliesPerDay: GROUP_AI_DEFAULTS.repliesPerDay,
    groupRepliesPerMessage: GROUP_AI_DEFAULTS.repliesPerMessage,
    groupReplyProbability: null,
    groupReplyCooldownMinutes: null,
    groupAutonomyPerDay: GROUP_AI_DEFAULTS.autonomyPerDay,
    segmentEnabled: SEGMENT_REPLY_DEFAULTS.enabled,
    segmentPattern: SEGMENT_REPLY_DEFAULTS.pattern,
    streamEnabled: false,
    relationshipEnabled: true,
    debugMode: false,
    galgameEnabled: false,
    defaultModelProviderId: null,
    defaultModel: null,
    visionModelProviderId: null,
    visionModel: null,
    memoryModelProviderId: null,
    memoryModel: null,
    embeddingModelProviderId: null,
    embeddingModel: null,
    momentsModelProviderId: null,
    momentsModel: null,
    advancedMode: false,
    contextLimits: { ...DEFAULT_AI_CONTEXT_LIMITS },
    updatedAt: 0,
  }
  if (!row) return fallback

  let proactive: Partial<ProactiveConfig> = {}
  try {
    proactive = JSON.parse(row.proactive_config) as Partial<ProactiveConfig>
  } catch {
    proactive = {}
  }

  return {
    proactiveEnabled: row.proactive_enabled === 1,
    minIdleHours: proactive.minIdleHours ?? fallback.minIdleHours,
    maxPerDay: proactive.maxPerDay ?? fallback.maxPerDay,
    triggerMode: proactive.triggerMode ?? fallback.triggerMode,
    chanceUnit: proactive.chanceUnit ?? fallback.chanceUnit,
    chanceProbability: proactive.chanceProbability ?? fallback.chanceProbability,
    chanceCooldownMinutes: proactive.chanceCooldownMinutes ?? fallback.chanceCooldownMinutes,
    windowStart: proactive.windowStart ?? null,
    windowEnd: proactive.windowEnd ?? null,
    momentsEnabled: row.moments_enabled === 1,
    momentsPostsPerDay: row.moments_posts_per_day,
    momentsCommentsPerDay: row.moments_comments_per_day,
    momentsLikesPerDay: row.moments_likes_per_day,
    groupEnabled: row.group_enabled === 1,
    groupRepliesPerDay: row.group_replies_per_day,
    groupRepliesPerMessage: row.group_replies_per_message ?? GROUP_AI_DEFAULTS.repliesPerMessage,
    groupReplyProbability: row.group_reply_probability ?? null,
    groupReplyCooldownMinutes: row.group_reply_cooldown_minutes ?? null,
    groupAutonomyPerDay: row.group_autonomy_per_day,
    segmentEnabled: row.segment_enabled === 1,
    segmentPattern: row.segment_pattern || fallback.segmentPattern,
    streamEnabled: row.stream_enabled === 1,
    relationshipEnabled: row.relationship_enabled === 1,
    debugMode: row.debug_mode === 1,
    galgameEnabled: row.galgame_enabled === 1,
    defaultModelProviderId: row.default_model_provider_id ?? null,
    defaultModel: row.default_model ?? null,
    visionModelProviderId: row.vision_model_provider_id ?? null,
    visionModel: row.vision_model ?? null,
    memoryModelProviderId: row.memory_model_provider_id ?? null,
    memoryModel: row.memory_model ?? null,
    embeddingModelProviderId: row.embedding_model_provider_id ?? null,
    embeddingModel: row.embedding_model ?? null,
    momentsModelProviderId: row.moments_model_provider_id ?? null,
    momentsModel: row.moments_model ?? null,
    advancedMode: row.advanced_mode === 1,
    contextLimits: parseContextLimits(row.context_limits),
    updatedAt: row.updated_at,
  }
}

/** 设置补丁：上下文设置允许只传部分字段，由写入侧和现有值合并 */
export type GlobalSettingsPatch = Partial<Omit<AiGlobalSettings, 'updatedAt' | 'contextLimits'>> & {
  contextLimits?: Partial<AiContextLimits>
}

export async function writeGlobalSettings(
  db: Executor,
  userId: string,
  patch: GlobalSettingsPatch,
): Promise<AiGlobalSettings> {
  const current = await readGlobalSettings(db, userId)
  // 上下文设置按字段合并；换档位时从新档位的预设起步，
  // 这样只传 tier 也能得到一整套自洽的值，不会和旧档位的数字混在一起
  const patchLimits = patch.contextLimits
  const limitsBase =
    patchLimits?.tier && patchLimits.tier !== current.contextLimits.tier
      ? { ...AI_CONTEXT_LIMITS[patchLimits.tier] }
      : { ...current.contextLimits }
  const next: AiGlobalSettings = {
    ...current,
    ...patch,
    contextLimits: { ...limitsBase, ...(patchLimits ?? {}) },
  }
  const ts = now()

  await run(
    db,
    `INSERT INTO ai_global_settings
       (user_id, proactive_enabled, proactive_config, moments_enabled, moments_posts_per_day,
        moments_comments_per_day, moments_likes_per_day, group_enabled, group_replies_per_day,
        group_replies_per_message, group_reply_probability, group_reply_cooldown_minutes,
        group_autonomy_per_day, segment_enabled, segment_pattern, stream_enabled,
        relationship_enabled, debug_mode, galgame_enabled, default_model_provider_id, default_model,
        vision_model_provider_id, vision_model, memory_model_provider_id, memory_model,
        moments_model_provider_id, moments_model, embedding_model_provider_id, embedding_model,
        advanced_mode, context_limits, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       proactive_enabled = excluded.proactive_enabled,
       proactive_config = excluded.proactive_config,
       moments_enabled = excluded.moments_enabled,
       moments_posts_per_day = excluded.moments_posts_per_day,
       moments_comments_per_day = excluded.moments_comments_per_day,
       moments_likes_per_day = excluded.moments_likes_per_day,
       group_enabled = excluded.group_enabled,
       group_replies_per_day = excluded.group_replies_per_day,
       group_replies_per_message = excluded.group_replies_per_message,
       group_reply_probability = excluded.group_reply_probability,
       group_reply_cooldown_minutes = excluded.group_reply_cooldown_minutes,
       group_autonomy_per_day = excluded.group_autonomy_per_day,
       segment_enabled = excluded.segment_enabled,
       segment_pattern = excluded.segment_pattern,
       stream_enabled = excluded.stream_enabled,
       relationship_enabled = excluded.relationship_enabled,
       debug_mode = excluded.debug_mode,
       galgame_enabled = excluded.galgame_enabled,
       default_model_provider_id = excluded.default_model_provider_id,
       default_model = excluded.default_model,
       vision_model_provider_id = excluded.vision_model_provider_id,
       vision_model = excluded.vision_model,
       memory_model_provider_id = excluded.memory_model_provider_id,
       memory_model = excluded.memory_model,
       moments_model_provider_id = excluded.moments_model_provider_id,
       moments_model = excluded.moments_model,
       embedding_model_provider_id = excluded.embedding_model_provider_id,
       embedding_model = excluded.embedding_model,
       advanced_mode = excluded.advanced_mode,
       context_limits = excluded.context_limits,
       updated_at = excluded.updated_at`,
    [
      userId,
      next.proactiveEnabled ? 1 : 0,
      JSON.stringify({
        minIdleHours: next.minIdleHours,
        maxPerDay: next.maxPerDay,
        triggerMode: next.triggerMode,
        chanceUnit: next.chanceUnit,
        chanceProbability: next.chanceProbability,
        chanceCooldownMinutes: next.chanceCooldownMinutes,
        windowStart: next.windowStart ?? undefined,
        windowEnd: next.windowEnd ?? undefined,
      }),
      next.momentsEnabled ? 1 : 0,
      next.momentsPostsPerDay,
      next.momentsCommentsPerDay,
      next.momentsLikesPerDay,
      next.groupEnabled ? 1 : 0,
      next.groupRepliesPerDay,
      next.groupRepliesPerMessage,
      next.groupReplyProbability ?? null,
      next.groupReplyCooldownMinutes ?? null,
      next.groupAutonomyPerDay,
      next.segmentEnabled ? 1 : 0,
      next.segmentPattern,
      next.streamEnabled ? 1 : 0,
      next.relationshipEnabled ? 1 : 0,
      next.debugMode ? 1 : 0,
      next.galgameEnabled ? 1 : 0,
      next.defaultModelProviderId ?? null,
      next.defaultModel ?? null,
      next.visionModelProviderId ?? null,
      next.visionModel ?? null,
      next.memoryModelProviderId ?? null,
      next.memoryModel ?? null,
      next.momentsModelProviderId ?? null,
      next.momentsModel ?? null,
      next.embeddingModelProviderId ?? null,
      next.embeddingModel ?? null,
      next.advancedMode ? 1 : 0,
      JSON.stringify(next.contextLimits),
      ts,
    ],
  )

  return { ...next, updatedAt: ts }
}

/** 打开了动态互动的用户，供调度器逐个扫描 */
export async function listUsersWithMomentsEnabled(db: Executor): Promise<string[]> {
  const rows = await all<{ user_id: string }>(
    db,
    'SELECT user_id FROM ai_global_settings WHERE moments_enabled = 1',
  )
  return rows.map((row) => row.user_id)
}

/* ------------------------------ 会话扩展 ------------------------------ */

/** 库里的模式字符串归一成枚举：非 roleplay 一律按 daily，脏数据不影响默认行为 */
export function toChatMode(raw: string | null | undefined): ChatMode {
  return raw === 'roleplay' ? ChatMode.Roleplay : ChatMode.Daily
}

export interface SessionRow {
  conversation_id: string
  persona_id: string
  provider_id: string
  memory_enabled: number
  /** daily / roleplay，决定这一轮怎么拼提示词 */
  chat_mode: string
  current_scene?: string | null
  /** 接入的 World；为空表示这条会话不接世界，行为与普通会话一致 */
  world_id: string | null
  /** 这条会话在世界里的角色 Actor */
  actor_id: string | null
  last_compacted_seq: number
  messages_since_compact: number
  token_estimate: number
  created_at: number
  updated_at: number
}

export async function findSession(db: Executor, conversationId: string): Promise<SessionRow | undefined> {
  return one<SessionRow>(db, 'SELECT * FROM ai_sessions WHERE conversation_id = ?', [conversationId])
}

export function mapSession(row: SessionRow): AiSession {
  return {
    conversationId: row.conversation_id,
    personaId: row.persona_id,
    providerId: row.provider_id,
    memoryEnabled: row.memory_enabled === 1,
    chatMode: toChatMode(row.chat_mode),
    lastCompactedSeq: row.last_compacted_seq,
    messagesSinceCompact: row.messages_since_compact,
    tokenEstimate: row.token_estimate,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export async function createSession(
  db: Executor,
  input: { conversationId: string; personaId: string; providerId: string; chatMode?: ChatMode },
): Promise<SessionRow> {
  const ts = now()
  const row = await one<SessionRow>(
    db,
    `INSERT INTO ai_sessions
       (conversation_id, persona_id, provider_id, memory_enabled, chat_mode, last_compacted_seq,
        messages_since_compact, token_estimate, created_at, updated_at)
     VALUES (?, ?, ?, 1, ?, 0, 0, 0, ?, ?)
     RETURNING *`,
    [
      input.conversationId,
      input.personaId,
      input.providerId,
      toChatMode(input.chatMode),
      ts,
      ts,
    ],
  )
  if (!row) throw new Error('创建 AI 会话扩展失败')
  return row
}

export async function updateSessionScene(
  db: Executor,
  conversationId: string,
  currentScene: string | null,
): Promise<void> {
  await run(db, 'UPDATE ai_sessions SET current_scene = ? WHERE conversation_id = ?', [
    currentScene,
    conversationId,
  ])
}

/** 切换会话的对话模式；会话行不存在时什么也不做，由调用方先确保它存在 */
export async function setSessionChatMode(
  db: Executor,
  conversationId: string,
  chatMode: ChatMode,
): Promise<void> {
  await run(db, 'UPDATE ai_sessions SET chat_mode = ?, updated_at = ? WHERE conversation_id = ?', [
    toChatMode(chatMode),
    now(),
    conversationId,
  ])
}

/**
 * 批量读模式：客户端打开应用时一次拿全，不必为每个 AI 会话单独请求。
 * 只返回当前用户名下的 AI 会话，删掉的会话不参与。
 */
export async function listSessionModes(
  db: Executor,
  ownerId: string,
): Promise<Array<{ conversationId: string; chatMode: ChatMode; isAssistant: boolean }>> {
  const rows = await all<{ conversation_id: string; chat_mode: string; is_assistant: number | null }>(
    db,
    `SELECT s.conversation_id, s.chat_mode, p.is_assistant
       FROM ai_sessions s
       JOIN conversations c ON c.id = s.conversation_id
       LEFT JOIN ai_personas p ON p.id = COALESCE(s.persona_id, c.ai_persona_id)
      WHERE c.ai_owner_user_id = ? AND c.deleted_at IS NULL
      ORDER BY c.created_at`,
    [ownerId],
  )
  return rows.map((row) => ({
    conversationId: row.conversation_id,
    chatMode: toChatMode(row.chat_mode),
    isAssistant: row.is_assistant === 1,
  }))
}

export async function bumpSessionProgress(db: Executor, conversationId: string, messageCount: number, tokens: number): Promise<void> {
  await run(
    db,
    `UPDATE ai_sessions
     SET messages_since_compact = messages_since_compact + ?,
         token_estimate = token_estimate + ?,
         updated_at = ?
     WHERE conversation_id = ?`,
    [messageCount, tokens, now(), conversationId],
  )
}

export async function markCompacted(db: Executor, conversationId: string, upToSeq: number): Promise<void> {
  await run(
    db,
    `UPDATE ai_sessions
     SET last_compacted_seq = ?, messages_since_compact = 0, updated_at = ?
     WHERE conversation_id = ?`,
    [upToSeq, now(), conversationId],
  )
}

/* ------------------------------ 生成记录 ------------------------------ */

export async function createGeneration(
  db: Executor,
  input: {
    conversationId: string
    userId: string
    userMessageId: string | null
    providerId: string
    personaId: string
    runLocation: 'local' | 'server'
    model: string
    /** 幂等键：同一会话里同一个 nonce 只允许一条生成记录 */
    clientNonce?: string | null
    memoryItemIds?: string[]
  },
): Promise<string> {
  const id = ulid()
  await run(
    db,
    `INSERT INTO ai_generations
       (id, conversation_id, user_id, user_message_id, provider_id, persona_id, run_location,
        model, status, error, prompt_tokens, completion_tokens, message_ids, started_at, finished_at,
        client_nonce, memory_item_ids)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'streaming', NULL, NULL, NULL, NULL, ?, NULL, ?, ?)`,
    [
      id,
      input.conversationId,
      input.userId,
      input.userMessageId,
      input.providerId,
      input.personaId,
      input.runLocation,
      input.model,
      now(),
      input.clientNonce ?? null,
      input.memoryItemIds === undefined ? null : JSON.stringify(input.memoryItemIds),
    ],
  )
  return id
}

export async function findGenerationMemoryItemIds(
  db: Executor,
  generationId: string,
  conversationId: string,
  userId: string,
): Promise<string[] | null> {
  const row = await one<{ memory_item_ids: string[] | null }>(
    db,
    'SELECT memory_item_ids FROM ai_generations WHERE id = ? AND conversation_id = ? AND user_id = ?',
    [generationId, conversationId, userId],
  )
  return row?.memory_item_ids ?? null
}

export interface GenerationByNonceRow {
  id: string
  status: string
  messageIds: string[]
}

/** 按会话 + 幂等键找生成记录：用于识别重复的生成请求 */
export async function findGenerationByNonce(
  db: Executor,
  conversationId: string,
  clientNonce: string,
): Promise<GenerationByNonceRow | undefined> {
  const row = await one<{ id: string; status: string; message_ids: string | null }>(
    db,
    'SELECT id, status, message_ids FROM ai_generations WHERE conversation_id = ? AND client_nonce = ? LIMIT 1',
    [conversationId, clientNonce],
  )
  if (!row) return undefined
  let messageIds: string[] = []
  if (row.message_ids) {
    try {
      const parsed = JSON.parse(row.message_ids) as unknown
      if (Array.isArray(parsed)) messageIds = parsed.filter((id): id is string => typeof id === 'string')
    } catch {
      /* 历史脏数据按「没有分段」处理 */
    }
  }
  return { id: row.id, status: row.status, messageIds }
}

export async function finishGeneration(
  db: Executor,
  id: string,
  patch: {
    status: 'done' | 'error' | 'cancelled'
    error?: string | null
    messageIds?: string[]
    promptTokens?: number | null
    completionTokens?: number | null
  },
): Promise<void> {
  await run(
    db,
    `UPDATE ai_generations
     SET status = ?, error = ?, message_ids = ?, prompt_tokens = ?, completion_tokens = ?, finished_at = ?
     WHERE id = ?`,
    [
      patch.status,
      patch.error ?? null,
      patch.messageIds ? JSON.stringify(patch.messageIds) : null,
      patch.promptTokens ?? null,
      patch.completionTokens ?? null,
      now(),
      id,
    ],
  )
}

/** 流式首次出字打点：重复调用只保留最早一次，非流式链路不调 */
export async function markGenerationFirstToken(db: Executor, id: string): Promise<void> {
  await run(
    db,
    'UPDATE ai_generations SET first_token_at = COALESCE(first_token_at, ?) WHERE id = ?',
    [now(), id],
  )
}

/** 延迟投递途中把已送达的分段先写进 message_ids：终态还没到，进程挂了也不丢进度 */
export async function trackGenerationMessages(db: Executor, id: string, messageIds: string[]): Promise<void> {
  await run(db, 'UPDATE ai_generations SET message_ids = ? WHERE id = ?', [
    JSON.stringify(messageIds),
    id,
  ])
}
