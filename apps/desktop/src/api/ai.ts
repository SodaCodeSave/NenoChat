import {
  API_PREFIX,
  type AiDebugSummary,
  type AiGenerationDebug,
  type AiGlobalSettings,
  type AiGroupDecision,
  type AiMemoryItem,
  type AiTurnMemory,
  type AiPersona,
  type AiProvider,
  type AiProviderModel,
  type AiSchedule,
  type AiScheduleItem,
  type AiUsageEntry,
  type AiUsageStats,
  type AiUsageWindow,
  type ChatMode,
  type Conversation,
  type PersonaRelationship,
} from '@nenochat/shared'
import { http } from './http'

const p = (path: string): string => `${API_PREFIX}${path}`

/** 记忆面板数据：长期画像 + 近期摘要 + 已沉淀的记忆条目 */
export interface MemoryPanelResponse {
  profile: string | null
  summaries: Array<{ id: string; summary: string; kind: string; toSeq: number; createdAt: number }>
  items: AiMemoryItem[]
  vectorEnabled: boolean
}

/** 一把 API Key 的编辑草稿：apiKey 留空表示沿用服务端已存密文 */
export interface ProviderKeyInput {
  id?: string
  label?: string
  apiKey?: string
  /** 绑定的模型；空数组表示兜底全部模型 */
  models?: string[]
  priority?: number
  enabled?: boolean
}

export interface ProviderInput {
  name: string
  baseUrl: string
  model: string
  /** 服务商图标：上传或按端点抓取后的附件地址；null 表示清除 */
  iconUrl?: string | null
  apiKey?: string
  temperature?: number
  maxTokens?: number
  isDefault?: boolean
  /** 识图模型：把聊天图片转成文字描述，留空则发图时直接传给主模型 */
  visionModel?: string | null
  /** 模型上下文窗口（token 数），调试模式算水位用 */
  contextWindow?: number | null
  /** 供应商下的 AI 列表：每个模型的开关、价格与上下文窗口 */
  models?: AiProviderModel[] | null
  /** 供应商下的 API Key 列表；传数组即整体替换 */
  keys?: ProviderKeyInput[] | null
}

export interface PersonaInput {
  name: string
  systemPrompt: string
  avatarUrl?: string | null
  interests?: string[]
  /** 角色设定：简介 / 性格 / 场景，独立存储、独立注入 */
  description?: string | null
  personality?: string | null
  scenario?: string | null
  /** 外貌特征：只供生图工具按需注入，不参与日常聊天提示词 */
  appearance?: string | null
  /** 参考图附件地址：生图时作为图生图的输入图，与外貌设定共用同一开关 */
  referenceImageUrl?: string | null
  /** 元数据，不注入模型 */
  creatorNotes?: string | null
  tags?: string[]
  /** append = 追加在全局提示词之后；replace = 替换全局提示词 */
  systemPromptMode?: 'append' | 'replace'
  /** 角色设定格式：legacy 旧版角色卡 / structured 结构化设定；null 按内容判断 */
  promptFormat?: 'legacy' | 'structured' | null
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
  replyStyle?: 'chatty' | 'concise' | 'narrative'
  greeting?: string | null
  /** 该角色可用的表情包分组白名单；null = 跟随全局授权 */
  stickerPackIds?: string[] | null
  /** 与用户的关系；null = 清掉 */
  relationship?: PersonaRelationship | null
  /** 新会话的默认对话模式；只影响之后新建的会话 */
  defaultChatMode?: ChatMode
  proactiveMode?: 'global' | 'custom'
  proactive?: {
    enabled: boolean
    triggerMode?: 'idle' | 'chance'
    minIdleHours: number
    maxPerDay: number
    chanceUnit?: 'minute' | 'hour'
    chanceProbability?: number
    chanceCooldownMinutes?: number
    windowStart?: string
    windowEnd?: string
  }
}

/** 提示词预览：与真实请求同一套组装逻辑，展示最终发给模型的上下文 */
export interface PromptPreview {
  messages: Array<{ role: 'system' | 'user' | 'assistant' | 'tool'; content: string }>
  parts: Array<{ label: string; source: string; tokens: number }>
  systemPromptMode: 'none' | 'append' | 'replace' | 'placeholder'
}

/** AI 迁移的结果：结构化字段草稿 + 模型对无法归位内容的说明 */
export interface PersonaUpgradeResult {
  draft: {
    systemPrompt: string
    description: string
    personality: string
    scenario: string
    speechStyle: string
    behaviorRules: string
    postHistoryInstructions: string
    exampleMessages: string
    promptFormat: 'structured'
  }
  notes: string
  /** 这次调用实际用的模型 */
  model: string
}

export const aiApi = {
  providers: () => http.get<{ providers: AiProvider[] }>(p('/ai/providers')),
  createProvider: (body: ProviderInput) => http.post<{ provider: AiProvider }>(p('/ai/providers'), body),
  updateProvider: (id: string, body: Partial<ProviderInput>) =>
    http.patch<{ provider: AiProvider }>(p(`/ai/providers/${id}`), body),
  deleteProvider: (id: string) => http.delete<{ ok: boolean }>(p(`/ai/providers/${id}`)),
  testProvider: (body: { baseUrl: string; apiKey: string; model: string }) =>
    http.post<{ ok: boolean; sample: string }>(p('/ai/providers/test'), body),
  /** 编辑已有服务商时用托管密钥测试，表单密钥留空也能验证真实配置 */
  testProviderStored: (id: string, body: { baseUrl?: string; model?: string; keyId?: string }) =>
    http.post<{ ok: boolean; sample: string }>(p(`/ai/providers/${id}/test`), body),
  /** 保存前用表单参数预览模型列表 */
  previewModels: (body: { baseUrl: string; apiKey: string }) =>
    http.post<{ models: string[] }>(p('/ai/providers/models'), body),
  /** 按端点抓取站点图标，返回落库后的相对附件地址 */
  fetchProviderFavicon: (baseUrl: string) =>
    http.post<{ url: string }>(p('/ai/providers/favicon'), { baseUrl }),
  /** 读取已保存服务商的模型列表 */
  providerModels: (id: string) =>
    http.get<{ models: string[] }>(p(`/ai/providers/${id}/models`)),
  /** 探测服务商余额 */
  providerBalance: (id: string) =>
    http.post<{ provider: AiProvider }>(p(`/ai/providers/${id}/balance`), {}),
  /** 用某一把 Key 拉模型列表，并把这把 Key 的绑定更新成拉到的模型 */
  syncKeyModels: (id: string, keyId: string) =>
    http.post<{ models: string[]; provider: AiProvider }>(
      p(`/ai/providers/${id}/keys/${keyId}/models`),
      {},
    ),

  /** 服务器统一供 AI 的个人视图：余额、可用模型与单价、充值链接、设置页推广横幅（enabled=false 时后两项无意义） */
  balance: () =>
    http.get<{
      enabled: boolean
      balance: number
      rechargeUrl: string | null
      models: AiProviderModel[]
      /** 推广横幅配置；null = 后台未开启（默认） */
      ad: {
        title: string
        text: string
        link: string
        iconUrl: string
      } | null
    }>(p('/ai/balance')),

  /** 旧服务端会忽略参数并返回完整余额数据；enabled 仍可靠，但没有默认模型名。 */
  sharedChatModel: () =>
    http.get<{ enabled: boolean; defaultProviderModel?: string | null }>(p('/ai/balance?modelOnly=1')),

  previewProactive: (id: string) => http.post<{ reason: string; segments: string[]; idleHours: number; trigger?: string }>(p(`/ai/personas/${id}/proactive-preview`), {}),
  personas: () => http.get<{ personas: AiPersona[] }>(p('/ai/personas')),
  createPersona: (body: PersonaInput) => http.post<{ persona: AiPersona }>(p('/ai/personas'), body),
  updatePersona: (id: string, body: Partial<PersonaInput>) =>
    http.patch<{ persona: AiPersona }>(p(`/ai/personas/${id}`), body),
  deletePersona: (id: string) => http.delete<{ ok: boolean }>(p(`/ai/personas/${id}`)),

  /** 预览最终上下文；persona 传编辑器里的草稿，未保存也能看 */
  previewPrompt: (body: {
    personaId?: string
    persona?: Partial<PersonaInput>
    chatMode?: ChatMode
  }) => http.post<PromptPreview>(p('/ai/prompt/preview'), body),

  /** 用 AI 把旧版角色内容拆成结构化字段；只回填表单，不落库 */
  upgradePrompt: (body: { personaId?: string; persona?: Partial<PersonaInput> }) =>
    http.post<PersonaUpgradeResult>(p('/ai/prompt/upgrade'), body),

  /** 读取某天日程；不传 date 取今天 */
  schedule: (personaId: string, date?: string) =>
    http.get<{ schedule: AiSchedule | null }>(p(`/ai/personas/${personaId}/schedule`), {
      query: date ? { date } : undefined,
    }),
  /** 确保当天有日程 */
  ensureSchedule: (personaId: string, date?: string) =>
    http.post<{ schedule: AiSchedule | null }>(
      p(`/ai/personas/${personaId}/schedule/ensure`),
      date ? { date } : {},
    ),
  /** 强制重新生成当天日程 */
  regenerateSchedule: (personaId: string, date?: string) =>
    http.post<{ schedule: AiSchedule | null }>(
      p(`/ai/personas/${personaId}/schedule/generate`),
      date ? { date } : {},
    ),
  saveSchedule: (
    personaId: string,
    body: { dayKey: string; items: AiScheduleItem[]; source?: 'ai' | 'manual' },
  ) => http.post<{ schedule: AiSchedule }>(p(`/ai/personas/${personaId}/schedule`), body),

  settings: () => http.get<{ settings: AiGlobalSettings }>(p('/ai/settings')),
  updateSettings: (body: Partial<Omit<AiGlobalSettings, 'updatedAt'>>) =>
    http.patch<{ settings: AiGlobalSettings }>(p('/ai/settings'), body),

  /** 关闭扮演后可以不带 personaId：落在通用助手名下；fresh 表示要一条新对话 */
  openConversation: (body: {
    personaId?: string
    providerId?: string
    title?: string
    fresh?: boolean
  }) =>
    http.post<{ conversation: Conversation }>(p('/ai/conversations'), body),

  /** 批量读各 AI 会话的对话模式：启动时一次拿全，切换后本地更新 */
  sessions: () =>
    http.get<{ sessions: Array<{ conversationId: string; chatMode: ChatMode }> }>(p('/ai/sessions')),
  /** 切换某个会话的对话模式；只影响这一个会话 */
  currentScene: (conversationId: string) =>
    http.get<{ currentScene: string | null; editable: boolean }>(
      p(`/ai/conversations/${conversationId}/current-scene`),
    ),
  setCurrentScene: (conversationId: string, currentScene: string | null) =>
    http.patch<{ currentScene: string | null; editable: boolean }>(
      p(`/ai/conversations/${conversationId}/current-scene`),
      { currentScene },
    ),
  setChatMode: (conversationId: string, chatMode: ChatMode) =>
    http.patch<{ conversationId: string; chatMode: ChatMode; sessions?: Array<{ conversationId: string; chatMode: ChatMode }> }>(
      p(`/ai/conversations/${conversationId}/mode`),
      { chatMode },
    ),

  /** 清空当前账号的全部 AI 记忆，聊天记录保留 */
  deleteAllMemories: () => http.delete<{ ok: boolean }>(p('/ai/memory')),
  /** 只清空这个会话的聊天记录，会话保留 */
  deleteConversationMessages: (conversationId: string) =>
    http.delete<{ ok: boolean }>(p(`/ai/conversations/${conversationId}/messages`)),
  /** 只清空这个会话作用域的 AI 记忆 */
  deleteConversationMemories: (conversationId: string) =>
    http.delete<{ ok: boolean }>(p(`/ai/conversations/${conversationId}/memory`)),
  memory: (conversationId: string) =>
    http.get<MemoryPanelResponse>(p(`/ai/conversations/${conversationId}/memory`)),
  turnMemory: (conversationId: string, messageId: string) =>
    http.get<AiTurnMemory>(
      p(`/ai/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}/memory`),
    ),
  deleteFact: (conversationId: string, factId: string) =>
    http.delete<{ ok: boolean }>(p(`/ai/conversations/${conversationId}/memory/facts/${factId}`)),
  deleteMemoryItem: (conversationId: string, itemId: string) =>
    http.delete<{ ok: boolean }>(p(`/ai/conversations/${conversationId}/memory/items/${itemId}`)),
  updateMemoryItem: (
    conversationId: string,
    itemId: string,
    patch: { content?: string; kind?: string; importance?: number },
  ) =>
    http.patch<{ ok: boolean }>(p(`/ai/conversations/${conversationId}/memory/items/${itemId}`), patch),
  startGeneration: (body: {
    conversationId: string
    content: string
    clientNonce: string
    providerId: string
    tzOffset?: number
    mode?: 'reply' | 'regenerate' | 'continue'
    regenerateMessageId?: string
  }) => http.post<{ generation: { generationId: string; segments: number } }>(p('/ai/generations'), body),
  retryGeneration: (body: {
    conversationId: string
    content: string
    clientNonce: string
    providerId: string
    tzOffset?: number
    retryUserMessageId: string
  }) => http.post<{ generation: { generationId: string; segments: number } }>(p('/ai/generations/retry'), body),
  checkSceneNote: (conversationId: string) =>
    http.get<{ supported: true }>(p(`/ai/generations/scene-note?conversationId=${encodeURIComponent(conversationId)}`)),
  startSceneNote: (body: {
    conversationId: string
    content: string
    clientNonce: string
    providerId: string
    tzOffset?: number
    retryUserMessageId: string
    sceneNote: string
  }) => http.post<{ generation: { generationId: string; segments: number } }>(p('/ai/generations/scene-note'), body),
  /** 回查这一轮生成是否已经在服务端开跑：请求回执丢了时靠它判断 */
  findGeneration: (conversationId: string, clientNonce: string) =>
    http.get<{ generation: { id: string; status: string; messageIds: string[] } | null }>(
      p(
        `/ai/generations/lookup?conversationId=${encodeURIComponent(conversationId)}&clientNonce=${encodeURIComponent(clientNonce)}`,
      ),
    ),
  cancelGeneration: (conversationId: string, clientNonce: string) =>
    http.post<{ ok: boolean }>(p('/ai/generations/cancel'), { conversationId, clientNonce }),

  /** 快捷回复候选：exclude 是本轮已经丢弃的候选，服务端补足时避开 */
  replySuggestions: (body: { conversationId: string; exclude?: string[] }) =>
    http.post<{ suggestions: string[] }>(p('/ai/reply-suggestions'), body),

  /* ------------------------------ 调试模式 ------------------------------ */

  /** 会话用量汇总：缓存命中率、token 消耗、上下文水位 */
  debugSummary: (conversationId: string) =>
    http.get<{ summary: AiDebugSummary }>(
      p(`/ai/debug/summary?conversationId=${encodeURIComponent(conversationId)}`),
    ),

  /** 会话最近的群聊决策记录 */
  debugDecisions: (conversationId: string, limit = 200) =>
    http.get<{ decisions: AiGroupDecision[] }>(
      p(
        `/ai/debug/decisions?conversationId=${encodeURIComponent(conversationId)}&limit=${limit}`,
      ),
    ),

  /** 按 refId 批量查最近一次 usage（消息内联调试条） */
  usageByRefs: (refIds: string[]) =>
    http.post<{ usage: Record<string, AiUsageEntry> }>(p('/ai/debug/usage-batch'), { refIds }),

  /** 单轮 AI 回复的完整调试信息 */
  debugGeneration: (generationId: string) =>
    http.get<{ debug: AiGenerationDebug | null }>(
      p(`/ai/debug/generation?generationId=${encodeURIComponent(generationId)}`),
    ),

  /** 主人的 token 用量统计：24h/7d/30d 窗口作用于总览、时间序列与模型/功能/角色聚合 */
  usageStats: (window: AiUsageWindow, tzOffset?: number) =>
    http.get<{ stats: AiUsageStats }>(
      p(
        `/ai/usage/stats?window=${window}${
          tzOffset !== undefined ? `&tzOffset=${tzOffset}` : ''
        }`,
      ),
    ),

  writeMemory: (
    conversationId: string,
    body: {
      summary?: { fromSeq: number; toSeq: number; text: string; model?: string | null }
      facts?: Array<{ subject: string; key: string; value: string; confidence?: number }>
    },
  ) => http.post<{ ok: boolean }>(p(`/ai/conversations/${conversationId}/memory`), body),
}
