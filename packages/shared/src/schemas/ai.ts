import { z } from 'zod'
import { AI_CONTEXT_TIERS } from '../constants'
import { ChatMode, MemoryFactSubject, MemoryKind, MemoryScope, ReplyStyle } from '../enums'

/** 会话对话模式：日常闲聊 / 场景扮演 */
export const ChatModeSchema = z.enum([ChatMode.Daily, ChatMode.Roleplay] as const)

/** 供应商下的单个 AI：模型名 + 开关 + 计费价格（元 / 百万 token） */
export const ProviderModelSchema = z.object({
  model: z.string().trim().min(1).max(128),
  enabled: z.boolean().default(true),
  priceInput: z.number().min(0).max(100000).nullable().default(null),
  priceOutput: z.number().min(0).max(100000).nullable().default(null),
  priceCached: z.number().min(0).max(100000).nullable().default(null),
  /** 模型上下文窗口（token 数）；null 表示未配置 */
  contextWindow: z.number().int().min(256).max(10_000_000).nullable().default(null),
})

/** 服务商下的一把 API Key：绑定模型与优先级；留空绑定表示兜底全部模型 */
export const ProviderKeySchema = z.object({
  /** 已有 Key 的 id；新 Key 不传 */
  id: z.string().trim().max(64).optional(),
  label: z.string().trim().max(32).optional(),
  /** 留空表示不改动已有密钥；新 Key 必须给明文 */
  apiKey: z.string().max(512).optional(),
  /** 绑定的模型名；空数组就是兜底 */
  models: z.array(z.string().trim().min(1).max(128)).max(200).optional(),
  priority: z.number().int().min(0).max(99).optional(),
  enabled: z.boolean().optional(),
})

export const ProviderSchema = z.object({
  name: z.string().trim().min(1).max(64),
  baseUrl: z.string().trim().min(8).max(512),
  model: z.string().trim().min(1).max(128),
  /** 留空表示不改动密钥；空串表示清空密钥 */
  apiKey: z.string().max(512).optional(),
  /** 服务商图标地址；null 表示清除图标 */
  iconUrl: z.string().max(512).nullable().optional(),
  temperature: z.number().min(0).max(2).optional(),
  maxTokens: z.number().int().min(64).max(32000).optional(),
  isDefault: z.boolean().optional(),
  /** 识图模型：留空表示未配置，发图时直接把图传给主模型 */
  visionModel: z.string().trim().max(128).nullable().optional(),
  /** 旧版按服务商配置的上下文窗口；新配置按模型放在 models[].contextWindow，这里只作兜底 */
  contextWindow: z.number().int().min(256).max(10_000_000).nullable().optional(),
  /** 供应商下的 AI 列表；不传表示不改动 */
  models: z.array(ProviderModelSchema).max(200).optional(),
  /** 供应商下的 API Key 列表；不传表示不改动，传数组则整体替换 */
  keys: z.array(ProviderKeySchema).max(20).optional(),
})

/** 服务商局部更新：字段全部可选 */
export const ProviderPatchSchema = ProviderSchema.partial()

/** 服务商模型列表：入参允许带临时密钥，用于保存前预览 */
export const ProviderModelsSchema = z.object({
  baseUrl: z.string().trim().min(8).max(512),
  apiKey: z.string().max(512).default(''),
})

/** 按服务商端点抓取站点图标 */
export const ProviderFaviconSchema = z.object({
  baseUrl: z.string().trim().min(8).max(512),
})

export const TestProviderSchema = z.object({
  baseUrl: z.string().trim().min(8).max(512),
  apiKey: z.string().max(512).default(''),
  model: z.string().trim().min(1).max(128),
})

/** 用托管密钥测试已保存服务商：地址与模型可从表单覆盖，密钥永远走服务端托管 */
export const ProviderStoredTestSchema = z.object({
  baseUrl: z.string().trim().min(8).max(512).optional(),
  model: z.string().trim().min(1).max(128).optional(),
  /** 指定测哪一把 Key；不传按模型挑首选 */
  keyId: z.string().trim().max(64).optional(),
})

export const PersonaSchema = z.object({
  name: z.string().trim().min(1).max(64),
  /** 允许为空：空表示这个角色没有专属系统提示词，运行时用全局提示词 */
  systemPrompt: z.string().trim().max(8000),
  avatarUrl: z.string().max(512).nullable().optional(),
  interests: z.array(z.string().trim().min(1).max(24)).max(20).optional(),
  /** 角色设定：简介 / 性格 / 场景，彼此独立存储，运行时各自成段注入 */
  description: z.string().max(12000).nullable().optional(),
  personality: z.string().max(12000).nullable().optional(),
  scenario: z.string().max(12000).nullable().optional(),
  /** 外貌特征：只供生图工具按需注入，不参与日常聊天提示词 */
  appearance: z.string().max(12000).nullable().optional(),
  /** 参考图附件地址：生图时作为图生图的输入图，与外貌设定共用同一开关 */
  referenceImageUrl: z.string().max(512).nullable().optional(),
  /** 创作者备注：只给人看，不注入模型 */
  creatorNotes: z.string().max(8000).nullable().optional(),
  /** 角色标签：元数据，不注入模型 */
  tags: z.array(z.string().trim().min(1).max(32)).max(50).optional(),
  /** append = 追加在全局提示词之后（默认）；replace = 替换全局提示词（SillyTavern V2 语义） */
  systemPromptMode: z.enum(['append', 'replace']).optional(),
  /** 角色设定的格式：结构化字段 / 旧版角色卡；null 表示按内容自动判断 */
  promptFormat: z.enum(['legacy', 'structured']).nullable().optional(),
  /** NenoChat 扩展字段，不映射回 SillyTavern 原生字段 */
  speechStyle: z.string().max(4000).nullable().optional(),
  behaviorRules: z.string().max(8000).nullable().optional(),
  /** 示例对话原文，只替换占位符，不改写内容 */
  exampleMessages: z.string().max(12000).nullable().optional(),
  /** 历史后指令：在聊天历史之后注入 */
  postHistoryInstructions: z.string().max(8000).nullable().optional(),
  /** 备用开场白；greeting 是首次对话内容 */
  alternateGreetings: z.array(z.string().max(4000)).max(20).optional(),
  /** 导入来源标记与原始卡 JSON，导出时用来还原未建模字段 */
  cardSpec: z.string().max(32).nullable().optional(),
  cardRaw: z.string().max(200000).nullable().optional(),
  card: z.string().max(8000).nullable().optional(),
  cardUrl: z.string().max(512).nullable().optional(),
  cardFilename: z.string().max(128).nullable().optional(),
  inContacts: z.boolean().optional(),
  providerId: z.string().min(1).nullable().optional(),
  modelOverride: z.string().max(128).nullable().optional(),
  temperature: z.number().min(0).max(2).nullable().optional(),
  replyStyle: z.enum([ReplyStyle.Chatty, ReplyStyle.Concise, ReplyStyle.Narrative]).optional(),
  greeting: z.string().max(2000).nullable().optional(),
  /** 该角色可用的表情包分组；null = 跟随全局授权，数组 = 白名单 */
  stickerPackIds: z.array(z.string().min(1).max(64)).max(100).nullable().optional(),
  /** 主动消息跟随全局还是单独配置；不传时按是否显式启用推断 */
  proactiveMode: z.enum(['global', 'custom']).optional(),
  /** 新会话的默认对话模式；只影响之后新建的会话 */
  defaultChatMode: ChatModeSchema.optional(),
  /** 与用户的关系；null 表示清掉 */
  relationship: z
    .object({
      stage: z.enum(['stranger', 'acquaintance', 'friend', 'close_friend', 'partner']),
      description: z.string().trim().max(500),
    })
    .nullable()
    .optional(),
  proactive: z
    .object({
      enabled: z.boolean(),
      triggerMode: z.enum(['idle', 'chance']).optional(),
      minIdleHours: z.number().min(0).max(720),
      maxPerDay: z.number().int().min(-1).max(998),
      chanceUnit: z.enum(['minute', 'hour']).optional(),
      chanceProbability: z.number().min(0).max(1).optional(),
      chanceCooldownMinutes: z.number().int().min(0).max(1440).optional(),
      windowStart: z.string().regex(/^\d{2}:\d{2}$/).optional(),
      windowEnd: z.string().regex(/^\d{2}:\d{2}$/).optional(),
    })
    .optional(),
})

export const PersonaPatchSchema = PersonaSchema.partial()

/**
 * Prompt 预览：可以用已保存的角色，也可以带一份未保存的草稿。
 * 草稿优先于 personaId，方便在编辑器里边改边看。
 */
export const PromptPreviewSchema = z.object({
  personaId: z.string().min(1).optional(),
  persona: PersonaPatchSchema.optional(),
  /** 预览用的对方称呼；不传取当前用户昵称 */
  userName: z.string().trim().max(32).optional(),
  /** 预览用的示例输入；不传用一句占位文案 */
  userInput: z.string().max(2000).optional(),
  /** 按哪种模式预览；不传按日常，方便对照两种模式的差异 */
  chatMode: ChatModeSchema.optional(),
})

/**
 * 用 AI 把旧版角色内容拆成结构化字段。
 * 只回填表单，不写库：保存前用户还能逐项核对。
 */
export const PersonaPromptUpgradeSchema = z.object({
  personaId: z.string().min(1).optional(),
  persona: PersonaPatchSchema.optional(),
})

const HHMM = /^\d{2}:\d{2}$/
const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/

export const AiScheduleItemSchema = z.object({
  start: z.string().regex(HHMM),
  end: z.string().regex(HHMM),
  activity: z.string().trim().min(1).max(60),
})

/** 保存某一天的日程：AI 生成回写与手动编辑共用 */
export const AiScheduleSaveSchema = z.object({
  dayKey: z.string().regex(DAY_KEY),
  items: z.array(AiScheduleItemSchema).min(1).max(20),
  source: z.enum(['ai', 'manual']).optional(),
})

export const AiScheduleQuerySchema = z.object({
  date: z.string().regex(DAY_KEY).optional(),
})

/** 上下文窗口设置：档位 + 四个预算数值，数值可以在高级模式里单独覆盖 */
export const AiContextLimitsSchema = z.object({
  tier: z.enum(AI_CONTEXT_TIERS),
  historyMessages: z.number().int().min(2).max(200),
  historyTokens: z.number().int().min(200).max(64000),
  personaTokens: z.number().int().min(200).max(64000),
  memoryTokens: z.number().int().min(0).max(16000),
  connectorTokens: z.number().int().min(0).max(32000),
})

/** 全局 AI 自动互动设置：主动私聊 + 动态互动共用一条 */
export const AiGlobalSettingsSchema = z.object({
  proactiveEnabled: z.boolean(),
  minIdleHours: z.number().min(0).max(720),
  /** -1 表示无上限 */
  maxPerDay: z.number().int().min(-1).max(998),
  triggerMode: z.enum(['idle', 'chance']).optional(),
  chanceUnit: z.enum(['minute', 'hour']).optional(),
  chanceProbability: z.number().min(0).max(1).optional(),
  chanceCooldownMinutes: z.number().int().min(0).max(1440).optional(),
  windowStart: z.string().regex(HHMM).nullable().optional(),
  windowEnd: z.string().regex(HHMM).nullable().optional(),
  momentsEnabled: z.boolean(),
  /** -1 表示无上限 */
  momentsPostsPerDay: z.number().int().min(-1).max(10),
  /** -1 表示无上限 */
  momentsCommentsPerDay: z.number().int().min(-1).max(20),
  /** -1 表示无上限 */
  momentsLikesPerDay: z.number().int().min(-1).max(20),
  groupEnabled: z.boolean(),
  groupRepliesPerDay: z.number().int().min(-1).max(50),
  groupRepliesPerMessage: z.number().int().min(1).max(5),
  groupReplyProbability: z.number().int().min(0).max(100).nullable().optional(),
  groupReplyCooldownMinutes: z.number().int().min(0).max(1440).nullable().optional(),
  /** -1 表示无上限 */
  groupAutonomyPerDay: z.number().int().min(-1).max(10),
  segmentEnabled: z.boolean(),
  segmentPattern: z.string().trim().min(1).max(200),
  streamEnabled: z.boolean(),
  relationshipEnabled: z.boolean(),
  debugMode: z.boolean(),
  /** GalGame 模式：AI 回复后自动生成快捷回复候选 */
  galgameEnabled: z.boolean(),
  /** 默认模型槽位都是 服务商 + 模型 的组合，模型或服务商任一为空视为未设置 */
  defaultModelProviderId: z.string().min(1).nullable().optional(),
  defaultModel: z.string().trim().min(1).max(200).nullable().optional(),
  visionModelProviderId: z.string().min(1).nullable().optional(),
  visionModel: z.string().trim().min(1).max(200).nullable().optional(),
  memoryModelProviderId: z.string().min(1).nullable().optional(),
  memoryModel: z.string().trim().min(1).max(200).nullable().optional(),
  /** 向量模型槽位：未配置时记忆检索退回关键词打分 */
  embeddingModelProviderId: z.string().min(1).nullable().optional(),
  embeddingModel: z.string().trim().min(1).max(200).nullable().optional(),
  momentsModelProviderId: z.string().min(1).nullable().optional(),
  momentsModel: z.string().trim().min(1).max(200).nullable().optional(),
  advancedMode: z.boolean().optional(),
  /** 上下文窗口：只传部分字段时服务端按现有值合并 */
  contextLimits: AiContextLimitsSchema.partial().optional(),
})

export const AiGlobalSettingsPatchSchema = AiGlobalSettingsSchema.partial()
export type AiGlobalSettingsInput = z.infer<typeof AiGlobalSettingsSchema>

export const OpenAiConversationSchema = z.object({
  /** 关闭角色扮演后可以不带：服务端收敛到唯一一条通用会话 */
  personaId: z.string().min(1).optional(),
  providerId: z.string().min(1).optional(),
  title: z.string().trim().max(64).optional(),
  /** 新会话用第几条开场白：0 = First Message，1 起为备用开场白 */
  greetingIndex: z.number().int().min(0).max(19).optional(),
  /** 显式要一条新对话：不复用已有会话，用于「新建对话」入口 */
  fresh: z.boolean().optional(),
})

export const ConnectorActionMetaSchema = z.object({
  kind: z.enum(['web_search', 'fetch', 'bilibili']),
  detail: z.string().max(200).optional(),
})

export const AppendAiSegmentSchema = z.object({
  generationId: z.string().min(1),
  index: z.number().int().min(0),
  content: z.string().min(1).max(8000),
  clientNonce: z.string().min(1).max(64).optional(),
  model: z.string().max(128).optional(),
  totalSegments: z.number().int().min(1).max(50).optional(),
  proactive: z.boolean().optional(),
  connector: z.array(ConnectorActionMetaSchema).max(10).optional(),
})

export const StartGenerationSchema = z.object({
  conversationId: z.string().min(1),
  /** 允许为空：只发图片不带文字时，正文由图片描述补位 */
  content: z.string().max(8000),
  clientNonce: z.string().min(1).max(64),
  providerId: z.string().min(1).optional(),
  /** 客户端时区偏移（分钟，东八区 480）：提示词里的时间必须按它渲染 */
  tzOffset: z.coerce.number().int().min(-840).max(840).optional(),
  /**
   * reply：普通一轮，先落用户消息再生成。
   * regenerate：不落用户消息，替换掉 regenerateMessageId 那条回复后重跑。
   * continue：不落用户消息，只让模型接着上一条往下写。
   */
  mode: z.enum(['reply', 'regenerate', 'continue']).default('reply'),
  /** 重生成要替换的那条 AI 回复 id；mode 为 regenerate 时必填 */
  regenerateMessageId: z.string().min(1).optional(),
  /** 仅重试回复：沿用已确认的用户消息，不再次发送 */
  retryUserMessageId: z.string().min(1).optional(),
})

/** 按幂等键回查生成记录：客户端用它确认「回执丢了」还是「没开工」 */
export const GenerationLookupSchema = z.object({
  conversationId: z.string().min(1),
  clientNonce: z.string().min(1).max(64),
})

/** 生成快捷回复：exclude 是本轮已经丢弃的候选，服务端补足时要避开 */
export const ReplySuggestionsSchema = z.object({
  conversationId: z.string().min(1),
  exclude: z.array(z.string().max(64)).max(20).optional(),
})

/** 切换会话对话模式 */
export const ConversationChatModeSchema = z.object({
  chatMode: ChatModeSchema,
})

export const MemoryWriteSchema = z.object({
  summary: z
    .object({
      fromSeq: z.number().int().min(0),
      toSeq: z.number().int().min(0),
      text: z.string().min(1).max(4000),
      model: z.string().max(128).nullable().optional(),
    })
    .optional(),
  /** 记忆条目：作用域由服务端按会话推导，客户端只给内容与类型 */
  items: z
    .array(
      z.object({
        scope: z.enum([MemoryScope.Global, MemoryScope.Persona, MemoryScope.Conversation]).optional(),
        kind: z
          .enum([
            MemoryKind.Profile,
            MemoryKind.Preference,
            MemoryKind.Event,
            MemoryKind.Plan,
            MemoryKind.Relation,
            MemoryKind.World,
          ])
          .optional(),
        content: z.string().trim().min(1).max(1000),
        importance: z.number().min(0).max(1).optional(),
        confidence: z.number().min(0).max(1).optional(),
      }),
    )
    .max(50)
    .optional(),
  /** 旧的扁平事实入参，保留兼容旧客户端 */
  facts: z
    .array(
      z.object({
        subject: z.enum([
          MemoryFactSubject.User,
          MemoryFactSubject.Persona,
          MemoryFactSubject.Relation,
          MemoryFactSubject.World,
        ]),
        key: z.string().min(1).max(64),
        value: z.string().min(1).max(1000),
        confidence: z.number().min(0).max(1).optional(),
      }),
    )
    .max(50)
    .optional(),
})

/** 用户手动改一条记忆：内容、类型、重要度（pin 用 importance=1） */
export const MemoryItemPatchSchema = z.object({
  content: z.string().trim().min(1).max(1000).optional(),
  kind: z
    .enum([
      MemoryKind.Profile,
      MemoryKind.Preference,
      MemoryKind.Event,
      MemoryKind.Plan,
      MemoryKind.Relation,
      MemoryKind.World,
    ])
    .optional(),
  importance: z.number().min(0).max(1).optional(),
})
