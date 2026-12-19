import type {
  ChatMode,
  ContactRelation,
  ConversationType,
  RunLocation,
  LocalStatus,
  MemoryFactSubject,
  MemoryKind,
  MemoryScope,
  MessageType,
  NotificationLevel,
  PostVisibility,
  ReceiptState,
  RelationshipStage,
  ReplyStyle,
  Role,
  SenderType,
  ThemeMode,
} from './enums'
import type { AiContextLimits } from './constants'
import type { NenoAction } from './ai/agent-actions'

/** 对外可见的用户资料 */
export interface PublicUser {
  id: string
  username: string
  displayName: string
  avatarUrl?: string | null
  bio?: string | null
  /** 动态空间头图，未设置时前端渲染渐变占位 */
  bannerUrl?: string | null
}

export interface User extends PublicUser {
  status: 'active' | 'disabled'
  isAdmin: boolean
  lastSeenAt?: number | null
  createdAt: number
  updatedAt: number
}

export interface Device {
  id: string
  userId: string
  name: string
  platform: string
  appVersion?: string | null
  createdAt: number
  lastActiveAt?: number | null
}

/**
 * 侧边栏最后一条消息的轻量摘要：随会话列表一并下发，客户端不必为每个会话
 * 拉一页消息才能渲染预览。只带展示所需字段，正文截断、meta 不下发。
 */
export interface LastMessageSummary {
  senderId: string | null
  type: MessageType
  content: string
  /** 附件消息仅取首个文件名供「[文件] xx」预览用 */
  attachmentName: string | null
  deleted: boolean
}

export interface Conversation {
  id: string
  type: ConversationType
  name?: string | null
  avatarUrl?: string | null
  ownerId?: string | null
  announcement?: string | null
  announcementUpdatedAt?: number | null
  announcementUpdatedBy?: string | null
  aiPersonaId?: string | null
  aiOwnerUserId?: string | null
  lastMessageId?: string | null
  lastMessageAt?: number | null
  messageCount: number
  dmKey?: string | null
  createdAt: number
  updatedAt: number
  deletedAt?: number | null
  /** 最后一条消息摘要，仅会话列表接口与客户端内存态携带，实体同步增量不带 */
  lastMessageSummary?: LastMessageSummary | null
}

/** 从一条完整消息提取列表摘要；服务端下发与客户端 WS 增量更新共用 */
export function lastMessageSummaryOf(
  message: Pick<Message, 'senderId' | 'type' | 'content' | 'meta' | 'deletedAt'>,
): LastMessageSummary {
  return {
    senderId: message.senderId ?? null,
    type: message.type,
    content: message.content.slice(0, 200),
    attachmentName: message.meta?.attachments?.[0]?.filename ?? null,
    deleted: message.deletedAt != null,
  }
}

export interface Member {
  conversationId: string
  userId: string
  role: Role
  nickname?: string | null
  allow: number
  deny: number
  muteUntil?: number | null
  pinnedAt?: number | null
  notificationLevel?: NotificationLevel | null
  joinedAt: number
  leftAt?: number | null
  updatedAt: number
}

/** 消息附件引用（存于 message.meta.attachments） */
export interface AttachmentRef {
  id: string
  kind: 'image' | 'file' | 'sticker' | 'voice' | 'avatar'
  filename: string
  mime: string
  size: number
  width?: number | null
  height?: number | null
  /** 音频时长（秒），仅语音附件携带 */
  duration?: number | null
  url: string
  thumbUrl?: string | null
  /** 识图模型生成的图片描述，仅图片附件且被识图后才有 */
  description?: string | null
}

/** 一次回复里连接器做过的动作，供聊天界面展示资料来源 */
export interface ConnectorActionMeta {
  kind: 'web_search' | 'fetch' | 'bilibili' | 'weather'
  /** 简要细节：抓取的网页数、视频标题等 */
  detail?: string
}

/** 历史图片与文件目录，不包含消息正文或其它元信息。 */
export interface ConversationAttachmentGroup {
  messageId: string
  createdAt: number
  attachments: Array<Pick<AttachmentRef, 'id' | 'kind' | 'filename' | 'mime' | 'size' | 'url' | 'thumbUrl'>>
}

export interface ConversationAttachmentPage {
  groups: ConversationAttachmentGroup[]
  nextBefore: number | null
}

/** AI 相关元信息，仅 AI 会话的消息携带 */
export interface AiMessageMeta {
  generationId: string
  index: number
  model?: string
  personaId?: string
  /** 该分条在原始回复中的总条数，用于折叠渲染 */
  totalSegments?: number
  /** 被用户中止时标记 */
  cancelled?: boolean
  /** 由服务端定时任务（或客户端代跑）主动发起的消息 */
  proactive?: boolean
  /** 本次回复用到的连接器动作（B 站 / 网页抓取 / 联网搜索 / 天气） */
  connector?: ConnectorActionMeta[]
}

/** 一轮 AI 回复里的单次工具调用（调试模式展开详情用） */
export interface AiGenerationToolCall {
  name: string
  /** 截断后的参数摘要，生图调用即提示词 */
  args: string | null
  status: 'done' | 'error'
  /** 工具返回的原文，失败时为完整错误信息 */
  detail: string | null
  createdAt: number
}

/** 一轮 AI 回复的完整调试信息：一个 generationId 对应一条，不按分条重复 */
export interface AiGenerationDebug {
  generationId: string
  conversationId: string
  status: string
  error: string | null
  model: string | null
  providerName: string | null
  personaName: string | null
  startedAt: number
  finishedAt: number | null
  /** 整轮耗时（含工具调用），毫秒 */
  elapsedMs: number | null
  /** 从开始到第一个字输出的延迟，毫秒；非流式或无字输出为 null */
  firstTokenMs: number | null
  calls: number
  promptTokens: number
  completionTokens: number
  cachedTokens: number
  hitRate: number | null
  toolCalls: AiGenerationToolCall[]
  /** 本轮生成的图片提示词，按落库顺序 */
  imagePrompts: string[]
}

/** 引用回复的快照：发送时定稿，跨分页、离线与重启后仍能还原引用块 */
export interface ReplyPreview {
  id: string
  senderId?: string | null
  senderType?: SenderType
  senderName: string
  /** 被引消息的摘要；原消息撤回后为提示文本 */
  preview: string
  type?: MessageType
}

export interface ImMessageSource {
  adapter: 'onebot11' | 'qq' | 'weixin'
  connectionId: string
  kind: 'private' | 'group'
  targetId: string
  senderId: string
  senderName?: string | null
  externalId: string
  direction: 'inbound' | 'outbound'
  status: 'pending' | 'sent' | 'failed' | 'unknown' | 'expired'
  reason?: string | null
  deliveryId?: string | null
}

export interface MessageMeta {
  /** 服务端 World 失败回执的白名单建议，不接受客户端输入。 */
  worldActionSuggestion?: { kind: 'open_shops'; worldId: string }
  /** Trusted transport metadata attached only by the IM bridge. */
  im?: ImMessageSource
  mentions?: string[]
  /** @ 到的 World 人物（actor id）；同名 NPC 靠 id 而不是名字区分 */
  worldTime?: { worldId: string; timestamp: number; tz: string; dayKey: string; hhmm: string; jump: number; boundary?: 'jump' | 'day' }
  actorMentions?: string[]
  /** 这条消息由哪个 World 人物发出（senderType='actor' 时必填） */
  actor?: { id: string; name: string; role?: string }
  mentionAll?: boolean
  attachments?: AttachmentRef[]
  stickerId?: string
  emoji?: string
  clientNonce?: string
  ai?: AiMessageMeta
  /** 被回复消息的快照，由服务端落库时写入 */
  replyTo?: ReplyPreview
  /** 转发来源会话名，由服务端转发时写入，UI 据此显示「转发」标记 */
  forwardedFrom?: string
  /** 动态分享卡片：正文改为卡片展示，点击可回到原动态 */
  momentCard?: MomentCard
  /** Neno 助手给出的可执行指令，客户端渲染成确认卡片 */
  actions?: NenoAction[]
}

export interface Message {
  id: string
  conversationId: string
  senderId?: string | null
  senderType: SenderType
  type: MessageType
  content: string
  meta?: MessageMeta | null
  replyToId?: string | null
  seq: number
  clientNonce?: string | null
  aiGenerationId?: string | null
  aiIndex?: number | null
  pinnedAt?: number | null
  editedAt?: number | null
  deletedAt?: number | null
  deletedBy?: string | null
  /** 重生成分组：同一个槽位的多条候选回复共用一个 key（首条回复自己的 id） */
  branchKey?: string | null
  /** 被重生成替换掉的旧回复：有值即不进聊天记录与提示词 */
  replacedAt?: number | null
  createdAt: number
  updatedAt: number
  updatedByDevice?: string | null
  /** 仅客户端：本地发送状态 */
  localStatus?: LocalStatus
  localError?: string | null
}

export interface ReadCursor {
  conversationId: string
  userId: string
  lastReadSeq: number
  lastReadMessageId?: string | null
  lastReadAt?: number | null
  updatedAt: number
}

export interface Receipt {
  messageId: string
  userId: string
  state: ReceiptState
  updatedAt: number
}

export interface Attachment {
  id: string
  ownerId: string
  conversationId?: string | null
  messageId?: string | null
  kind: 'image' | 'file' | 'sticker' | 'avatar' | 'background'
  filename: string
  mime: string
  size: number
  width?: number | null
  height?: number | null
  sha256: string
  url: string
  thumbUrl?: string | null
  createdAt: number
}

export interface Contact {
  ownerId: string
  contactUserId: string
  alias?: string | null
  relation: ContactRelation
  requestMessage?: string | null
  createdAt: number
  updatedAt: number
  /** 展开的对方资料，读路径直接可用 */
  user?: PublicUser
}

/** 点赞人署名：普通点赞取用户资料，AI 点赞取角色资料 */
export interface PostLiker {
  id: string
  name: string
  avatarUrl?: string | null
  personaId?: string | null
}

/** 动态分享到聊天时携带的卡片快照 */
export interface MomentCard {
  postId: string
  authorName: string
  authorAvatarUrl?: string | null
  excerpt: string
  coverUrl?: string | null
}

export interface Post {
  id: string
  /** 归属用户：角色发的动态也记在主人名下，删除权限以此为准 */
  authorId: string
  /** 实际署名的 AI 角色，普通用户动态为空 */
  personaId?: string | null
  content: string
  visibility: PostVisibility
  likeCount: number
  commentCount: number
  createdAt: number
  updatedAt: number
  deletedAt?: number | null
  author?: PublicUser
  attachments?: AttachmentRef[]
  likedByMe?: boolean
  /** 点赞人名单，按点赞时间正序 */
  likers: PostLiker[]
}

export interface PostComment {
  id: string
  postId: string
  /** 归属用户：角色发的评论也记在主人名下 */
  authorId: string
  /** 实际署名的 AI 角色，普通用户评论为空 */
  personaId?: string | null
  content: string
  replyToCommentId?: string | null
  createdAt: number
  updatedAt: number
  deletedAt?: number | null
  author?: PublicUser
}

export interface StickerPack {
  id: string
  ownerId?: string | null
  name: string
  kind: 'emoji' | 'image'
  position: number
  createdAt: number
  updatedAt: number
}

export interface Sticker {
  id: string
  packId: string
  kind: 'unicode' | 'image' | 'gif'
  value?: string | null
  attachmentId?: string | null
  url?: string | null
  keywords: string[]
  position: number
  createdAt: number
  updatedAt: number
}

/** 供应商下的单个 AI（模型）配置：开关与价格；价格用于共享模式的余额计费 */
export interface AiProviderModel {
  model: string
  /** 关闭后该模型不可被角色或会话选用 */
  enabled: boolean
  /** 输入价格（元 / 百万 token）；null 表示未配置 */
  priceInput: number | null
  /** 输出价格（元 / 百万 token）；null 表示未配置 */
  priceOutput: number | null
  /** 缓存命中价格（元 / 百万 token）；null 表示缓存部分按输入价计 */
  priceCached: number | null
  /** 该模型的上下文窗口（token 数），调试模式算水位用；null 表示未配置 */
  contextWindow?: number | null
}

/** 服务商下的一把 API Key：可绑定若干模型，绑定为空表示兜底全部模型 */
export interface AiProviderKey {
  id: string
  /** 便于区分的名字，如「主力」「备用」 */
  label: string
  /** 服务端只返回掩码，明文只留服务端 */
  apiKeyMasked: string | null
  /** 绑定的模型名；空数组表示任何没被显式绑定的模型都能用它 */
  models: string[]
  /** 数字越小越先用；同优先级按最久未使用轮转 */
  priority: number
  enabled: boolean
  /** 最近一次成功使用的时间，同优先级轮转依据 */
  lastUsedAt: number | null
}

export interface AiProvider {
  id: string
  ownerId: string
  name: string
  baseUrl: string
  /** 服务端只返回掩码，明文只留服务端 */
  apiKeyMasked?: string | null
  /** 服务商图标：上传图片或按端点抓取的站点图标，相对附件地址 */
  iconUrl?: string | null
  model: string
  /** 识图模型名：把聊天图片转成文字描述，让不支持多模态的主模型也能看懂图片 */
  visionModel?: string | null
  /** 旧版按服务商配置的上下文窗口；新配置按模型放在 models[].contextWindow，这里只作兜底 */
  contextWindow?: number | null
  /** 供应商下的 AI 列表：每个模型的开关与价格 */
  models?: AiProviderModel[]
  /** 供应商下的 API Key 列表：每把 Key 各自绑定模型，调用时按模型自动挑选 */
  apiKeys?: AiProviderKey[]
  temperature: number
  maxTokens: number
  isDefault: boolean
  /** 最近一次探测到的余额（如 "110.00"），null 表示未探测到 */
  balance?: string | null
  balanceCurrency?: string | null
  balanceCheckedAt?: number | null
  createdAt: number
  updatedAt: number
}

/** 主动消息的触发方式：idle = 空闲几小时后；chance = 按固定间隔掷概率找话题 */
export type ProactiveTriggerMode = 'idle' | 'chance'

export interface ProactiveConfig {
  enabled: boolean
  /** 触发方式，缺省按 idle 处理（兼容旧配置） */
  triggerMode?: ProactiveTriggerMode
  minIdleHours: number
  /** 每天最多几条；-1 表示无上限，0 表示不发 */
  maxPerDay: number
  /** chance 模式：掷骰间隔单位（每分钟 / 每小时） */
  chanceUnit?: 'minute' | 'hour'
  /** chance 模式：每次掷骰的触发概率（0-1） */
  chanceProbability?: number
  /** chance 模式：两次主动消息之间的最小冷却（分钟） */
  chanceCooldownMinutes?: number
  windowStart?: string
  windowEnd?: string
}

/** 主动消息与动态互动的配置来源：跟随全局，或每个角色单独一份 */
export type ProactiveMode = 'global' | 'custom'

/**
 * 主动消息的候选话题：来自订阅源的一件事，只作为开口的切口。
 * 只进提示词，绝不出现在消息正文里——AI 要用自己的话把它讲出来。
 */
export interface ProactiveTopic {
  id: string
  title: string
  summary: string
  /** 上游发布时间 */
  publishedAt?: number | null
}

/** 角色与用户的关系：阶段 + 一段描述，AI 总结记忆时更新，用户也可手动改 */
export interface PersonaRelationship {
  stage: RelationshipStage
  /** 描述现在的关系与相处状态，一两句话 */
  description: string
}

/**
 * 角色专属 System Prompt 与全局 System Prompt 的关系。
 * - append：NenoChat 原生语义，全局提示词在前、角色提示词追加在后（旧角色的默认值）
 * - replace：SillyTavern V2 语义，角色提示词替换全局提示词；
 *   文案里出现 {{original}} 时，无论哪种模式都把全局提示词插到占位符的位置
 */
export type PersonaSystemPromptMode = 'append' | 'replace'

/**
 * 角色设定的编辑与注入格式。
 * - structured：简介 / 性格 / 场景 三段独立设定（SillyTavern V2 导入后就是这个形态）
 * - legacy：旧版「角色卡」自由文本，一段话全塞进去
 * 未设置（null / undefined）表示按内容自动判断：有结构化设定就用结构化，否则用角色卡。
 * 两份内容都存在时，这个字段决定谁参与注入，另一份只保留数据。
 */
export type PersonaPromptFormat = 'legacy' | 'structured'

export interface AiPersona {
  id: string
  ownerId: string
  /** 角色在 users 表里的影子账号 id；进群、加好友都用它当成员标识 */
  userId?: string | null
  name: string
  avatarUrl?: string | null
  /** 角色专属系统提示词（NenoChat 原生字段；旧数据里是「人设」长文本，不做拆分） */
  systemPrompt: string
  /**
   * 角色设定：是谁 / 什么样 / 在什么情境里，三者独立存储、独立注入。
   * 与 systemPrompt 分开，是因为设定描述角色本身，提示词规定怎么演绎角色。
   */
  description?: string | null
  personality?: string | null
  scenario?: string | null
  /** 外貌特征：只供生图工具按需注入，不参与日常聊天提示词 */
  appearance?: string | null
  /** 参考图附件地址：生图时作为图生图的输入图，与外貌设定共用同一开关 */
  referenceImageUrl?: string | null
  /** 创作者备注：只给人看，不注入模型 */
  creatorNotes?: string | null
  /** 角色标签：元数据，不注入模型 */
  tags?: string[]
  /** 角色提示词的注入方式，缺省 append（见 PersonaSystemPromptMode） */
  systemPromptMode?: PersonaSystemPromptMode
  /** 角色设定的格式；null / 未设置按内容自动判断 */
  promptFormat?: PersonaPromptFormat | null
  /** 说话风格：NenoChat 扩展字段，不映射回 SillyTavern 原生字段 */
  speechStyle?: string | null
  /** 行为规则：NenoChat 扩展字段，不映射回 SillyTavern 原生字段 */
  behaviorRules?: string | null
  /** 示例对话原文（SillyTavern mes_example），只替换占位符，不改写内容 */
  exampleMessages?: string | null
  /** 历史后指令（SillyTavern post_history_instructions），在聊天历史之后注入 */
  postHistoryInstructions?: string | null
  /** 备用开场白；greeting 是首次对话内容（first_mes） */
  alternateGreetings?: string[]
  /** 导入来源标记，如 sillytavern_v2；手工创建的角色为 null */
  cardSpec?: string | null
  /** 导入时的原始角色卡 JSON，导出时用来保留未建模的字段 */
  cardRaw?: string | null
  greeting?: string | null
  /** 兴趣标签，注入提示词用，也用于通讯录列表摘要 */
  interests: string[]
  /** 角色卡正文：旧版自由文本设定；有结构化设定时不再参与注入 */
  card?: string | null
  /** 角色卡原文件地址（相对路径，客户端拼 baseUrl） */
  cardUrl?: string | null
  cardFilename?: string | null
  /** 是否出现在通讯录的「AI 角色」分组 */
  inContacts: boolean
  providerId?: string | null
  modelOverride?: string | null
  temperature?: number | null
  replyStyle: ReplyStyle
  /** 该角色可用的表情包分组白名单；null / 空 = 跟随全局（各分组「允许 AI 使用」开关） */
  stickerPackIds?: string[] | null
  /** 角色自己的主动消息配置，仅在 proactiveMode='custom' 时生效 */
  proactive: ProactiveConfig
  proactiveMode: ProactiveMode
  /** 与用户的关系；未设置（描述为空）时为 null */
  relationship?: PersonaRelationship | null
  /**
   * 新会话的默认对话模式；缺省 daily。
   * 只在新会话创建时复制进 ai_sessions，之后会话自己的模式才是真相。
   */
  defaultChatMode?: ChatMode
  lastProactiveAt?: number | null
  /** 系统内置角色（Neno 助手）：不出现在人格列表、不可编辑与删除 */
  isSystem?: boolean
  /**
   * 通用助手容器：关闭扮演后所有 AI 对话统一落在它这一条会话上。
   * 不进通讯录、不参与角色列表，只承载提示词与记忆。
   */
  isAssistant?: boolean
  createdAt: number
  updatedAt: number
}

/** 角色日程里的一个时间段，时间统一用角色本地时区的 HH:MM */
export interface AiScheduleItem {
  start: string
  end: string
  activity: string
}

/** 日程来源：AI 生成 / 用户手动调整 */
export type AiScheduleSource = 'ai' | 'manual'

/** 角色某一天的日程 */
export interface AiSchedule {
  personaId: string
  /** YYYY-MM-DD，按角色所在时区算出的本地日 */
  dayKey: string
  items: AiScheduleItem[]
  source: AiScheduleSource
  updatedAt: number
}

/**
 * 用户的 AI 自动互动总闸。
 * 主动私聊与动态互动共用同一条记录，避免「关了一个另一个还在发」。
 */
export interface AiGlobalSettings {
  proactiveEnabled: boolean
  minIdleHours: number
  /** 每天最多几条；-1 表示无上限，0 表示不发 */
  maxPerDay: number
  triggerMode?: ProactiveTriggerMode
  chanceUnit?: 'minute' | 'hour'
  chanceProbability?: number
  chanceCooldownMinutes?: number
  windowStart?: string | null
  windowEnd?: string | null
  /** 动态互动总开关：自动发动态、自动评论、随机点赞都由它控制 */
  momentsEnabled: boolean
  /** 每个角色每天最多发几条动态；-1 表示无上限，0 表示不发 */
  momentsPostsPerDay: number
  /** 每个角色每天最多留几条评论；-1 表示无上限，0 表示不评论 */
  momentsCommentsPerDay: number
  /** 每个角色每天最多点几个赞；-1 表示无上限，0 表示不点赞 */
  momentsLikesPerDay: number
  /** 群聊自动互动总开关：关掉后角色不再插话，也不再主动开口 */
  groupEnabled: boolean
  /** 每个角色在每个群里每天最多插话几条；-1 表示无上限，0 表示不插话 */
  groupRepliesPerDay: number
  /** 一条群消息最多几个角色排队接话（1-5）；后接话的角色能看到前面角色的发言 */
  groupRepliesPerMessage: number
  /** 固定接话概率（0-100）；不配置时走体力与话题相关度的公式 */
  groupReplyProbability?: number | null
  /** 两次插话最少隔几分钟；不配置用默认 45 秒，0 表示不限制（被点名始终必回） */
  groupReplyCooldownMinutes?: number | null
  /** 每个角色在每个群里每天最多主动开几次话题；-1 表示无上限，0 表示不主动开口 */
  groupAutonomyPerDay: number
  /** 是否把 AI 回复拆成多条消息发送 */
  segmentEnabled: boolean
  /** 分段用的分隔符正则，默认命中句号、感叹号、问号和换行 */
  segmentPattern: string
  /** AI 回复逐字流式输出；关掉时只要开了分段，仍然按流式增量出段落 */
  streamEnabled: boolean
  /** 关系系统总闸：开着时 AI 总结记忆会更新关系，关系也会注入提示词 */
  relationshipEnabled: boolean
  /** 全局默认主模型：角色没指定服务商与模型时，聊天回复用它兜底 */
  defaultModelProviderId: string | null
  defaultModel: string | null
  /** 全局识图模型：把聊天图片转成文字描述；不设置时回落到服务商上的识图模型 */
  visionModelProviderId: string | null
  visionModel: string | null
  /** 记忆压缩专用的模型；不设置时跟随角色与主模型链 */
  memoryModelProviderId: string | null
  memoryModel: string | null
  /** 记忆向量模型（OpenAI 兼容 /embeddings）；不设置时记忆检索退回关键词打分 */
  embeddingModelProviderId: string | null
  embeddingModel: string | null
  /** 动态生成专用的模型；不设置时跟随角色配置 */
  momentsModelProviderId: string | null
  momentsModel: string | null
  /** 默认模型设置的展示模式：基础只显示主模型与识图模型，高级额外显示记忆与动态 */
  advancedMode: boolean
  /** 调试模式：显示 token 消耗、缓存命中率、群聊成员决策过程等信息 */
  debugMode: boolean
  /** GalGame 模式：每轮 AI 回复后自动生成可选快捷回复，显示在输入框上方 */
  galgameEnabled: boolean
  /** 上下文窗口设置：历史条数、各块 token 预算，决定单轮输入多大 */
  contextLimits: AiContextLimits
  updatedAt: number
}

/** 一次上游 AI 调用的用途分类 */
export type AiUsageKind =
  | 'chat'
  | 'group_reply'
  | 'group_autonomy'
  | 'proactive'
  | 'moment'
  | 'schedule'
  | 'summary'
  | 'vision'
  | 'title'
  | 'persona_upgrade'
  | 'suggestion'
  | 'world'
  | 'client_report'

/** 一次上游 AI 调用的真实 token 用量 */
export interface AiUsageEntry {
  id: string
  ownerId: string
  conversationId: string | null
  personaId: string | null
  providerId: string | null
  kind: AiUsageKind
  /** 关联对象：私聊 generationId / 群聊 logId 等 */
  refId: string | null
  model: string | null
  promptTokens: number
  completionTokens: number
  cachedTokens: number
  createdAt: number
}

/** 用量统计的时间窗 */
export type AiUsageWindow = '24h' | '7d' | '30d'

/** 一个时间窗内的用量汇总 */
export interface AiUsageTotals {
  calls: number
  promptTokens: number
  completionTokens: number
  cachedTokens: number
  /** 按服务商配置的模型单价估算的费用（元），未配置价格的 token 按 0 计 */
  cost: number
}

/** 柱状图的一个时间桶（bucketStart 为桶起点，已含客户端时区偏移） */
export interface AiUsageBucket extends AiUsageTotals {
  bucketStart: number
}

/** 按模型聚合的用量 */
export interface AiUsageModelStat extends AiUsageTotals {
  /** 上游未回传模型名时为 null */
  model: string | null
}

/** 按功能场景聚合的用量 */
export interface AiUsageKindStat extends AiUsageTotals {
  kind: AiUsageKind
}

/** 按 AI 角色聚合的用量 */
export interface AiUsagePersonaStat extends AiUsageTotals {
  personaId: string
  personaName: string
}

/** 主人的 token 用量统计（窗口作用于全部字段） */
export interface AiUsageStats {
  window: AiUsageWindow
  /** 窗口起点（毫秒），已按桶对齐 */
  from: number
  to: number
  /** 桶宽度：24h 每小时一桶，7d/30d 每天一桶 */
  bucketMs: number
  totals: AiUsageTotals
  /** 非空桶按时间升序；前端按 from + bucketMs 补零 */
  series: AiUsageBucket[]
  byModel: AiUsageModelStat[]
  byKind: AiUsageKindStat[]
  /** 只含关联了角色的记录，未关联角色的调用仍计入 totals/byModel/byKind */
  byPersona: AiUsagePersonaStat[]
}

/** 群聊成员的一次决策记录：规则层判定或模型层产出 */
export interface AiGroupDecision {
  id: string
  conversationId: string
  personaId: string
  /** 展示用的角色名，记录快照避免角色改名后历史失真 */
  personaName: string
  triggerMessageId: string | null
  kind: 'reply' | 'autonomy'
  /** 规则层是否放行 */
  fired: boolean
  /** rules = 规则层判定；model = 模型产出（含 SKIP） */
  stage: 'rules' | 'model'
  reason: string | null
  energy: number | null
  mood: string | null
  logId: string | null
  usage: { promptTokens: number; completionTokens: number; cachedTokens: number } | null
  createdAt: number
}

/** 会话维度的调试汇总：用量统计 + 上下文水位 */
export interface AiDebugSummary {
  calls: number
  promptTokens: number
  completionTokens: number
  cachedTokens: number
  /** 缓存命中率 = cachedTokens / promptTokens；没有数据时为 null */
  hitRate: number | null
  lastPromptTokens: number | null
  lastModel: string | null
  lastUsageAt: number | null
  contextWindow: number | null
  /** 最近一次 prompt_tokens 占上下文窗口的比例（0-1），缺窗口配置时为 null */
  contextLevel: number | null
  /** 私聊：已压缩摘要覆盖到的消息 seq */
  lastCompactedSeq: number | null
  /** 私聊：session 记录的粗略 token 估算 */
  tokenEstimate: number | null
}

/** 角色在某个群里的心情与体力，决定它愿不愿意接话 */
export interface AiGroupMood {
  conversationId: string
  personaId: string
  /** 0-100，聊天会消耗，休息会恢复 */
  energy: number
  mood: string
  lastReplyAt?: number | null
  lastAutonomyAt?: number | null
  updatedAt: number
}

export interface AiSession {
  conversationId: string
  personaId: string
  providerId: string
  memoryEnabled: boolean
  /** 会话自己的对话模式：决定这一轮怎么拼提示词 */
  chatMode: ChatMode
  lastCompactedSeq: number
  messagesSinceCompact: number
  tokenEstimate: number
  createdAt: number
  updatedAt: number
}

export interface AiMemorySummary {
  id: string
  conversationId: string
  fromSeq: number
  toSeq: number
  summary: string
  tokenEstimate: number
  model?: string | null
  /** rolling = 覆盖一段近期对话；profile = 滚动重写的长期画像 */
  kind: 'rolling' | 'profile'
  supersededBy?: string | null
  createdAt: number
}

/** 一条长期记忆：自包含的一句话，带作用域、重要度与有效区间 */
export interface AiMemoryItem {
  id: string
  ownerId: string
  scope: MemoryScope
  scopeId: string
  personaId?: string | null
  kind: MemoryKind
  content: string
  importance: number
  confidence: number
  validFrom: number
  /** 非空表示已被更新的事实取代，只作历史保留 */
  validTo?: number | null
  lastUsedAt?: number | null
  useCount: number
  status: 'active' | 'rejected'
  sourceMessageId?: string | null
  createdAt: number
  updatedAt: number
}

export type AiTurnMemory =
  | { status: 'unrecorded' }
  | { status: 'unused' }
  | { status: 'used'; items: AiMemoryItem[]; hasUnavailableItems: boolean }

export interface AiMemoryFact {
  id: string
  conversationId: string
  subject: MemoryFactSubject
  key: string
  value: string
  confidence: number
  sourceMessageId?: string | null
  status: 'active' | 'superseded' | 'rejected'
  supersededBy?: string | null
  createdAt: number
  updatedAt: number
}

export interface AiGeneration {
  id: string
  conversationId: string
  userId: string
  userMessageId?: string | null
  providerId: string
  personaId: string
  runLocation: RunLocation
  model?: string | null
  status: 'pending' | 'streaming' | 'done' | 'error' | 'cancelled'
  error?: string | null
  promptTokens?: number | null
  completionTokens?: number | null
  messageIds: string[]
  startedAt: number
  finishedAt?: number | null
}

export interface UserSettings {
  theme: ThemeMode
  accent: string
  fontScale: number
  density: 'cozy' | 'compact'
  sendKey: 'enter' | 'ctrl+enter'
  locale: string
  reduceMotion: boolean
  /** 自定义聊天背景图的 /files/... 相对 URL；未设置为 null */
  chatBgUrl: string | null
  /** 客户端从背景图提取的主色（#rrggbb），存库让各设备共用一份、启动即时生效 */
  chatBgAccent: string | null
  /** 角色扮演总开关：关掉后客户端只做 Agent 对话，扮演规则、角色、表情包与 NenoWorld 入口一起隐藏 */
  roleplayEnabled: boolean
  /** NenoWorld（Beta）总开关：关掉后聊天不再注入世界状态，导航与页面入口也会隐藏 */
  nenoWorldEnabled: boolean
  /** 启动落点：page:<键> 进一级页面、ai:<会话id> 进该 AI 私聊；null 沿用上次会话 */
  startupTarget: string | null
  /** AI 按作息自主走动；关掉后只在排班与用户带领下移动 */
  worldRoutinesEnabled: boolean
  /** 整班结算：离开工作地点只暂停计时、窗口走完按整班发薪；关掉则离开即按在岗分钟封账 */
  worldFullShiftWage: boolean
  /** 事件表按保留期自动清理；关掉后永久保留 */
  worldEventCleanup: boolean
  /** 规则驱动的 NPC 顾客；关掉后店里只有真人成交 */
  worldNpcCustomers: boolean
  /** 情报传播：对话落成可被听见的事件，并在相遇时转述 */
  worldGossip: boolean
  /** AI 的需求模拟：会饿会困，会自己买饭吃、回家睡 */
  worldNeedsEnabled: boolean
}

export interface NotificationSettings {
  desktopEnabled: boolean
  soundEnabled: boolean
  showPreview: boolean
  dmLevel: NotificationLevel
  groupLevel: NotificationLevel
  dndEnabled: boolean
  dndStart: string
  dndEnd: string
  timezone: string
}

/** GET /server/info 的响应 */
export interface ServerInfo {
  name: string
  version: string
  minClientVersion: string
  /** 镜像构建时间戳（ISO 8601）；镜像未重建时保持旧值，用于识别"新版本号 + 旧代码"的假部署 */
  buildStamp?: string | null
  registration: { open: boolean; inviteRequired: boolean }
  limits: { maxUploadMb: number; maxGroupMembers: number }
  features: { ai: boolean; proactive: boolean; moments: boolean; agent: boolean; externalConnectors: boolean }
}

/** 服务器实例（仅客户端本地保存） */
export interface ServerInstance {
  id: string
  name: string
  baseUrl: string
  wsUrl: string
  serverName?: string | null
  iconUrl?: string | null
  lastUserId?: string | null
  lastConnectedAt?: number | null
  addedAt: number
}

/* ------------------------------ 连接器 ------------------------------ */

/** 内置连接器类型：B 站视频 / 天气 / MiMo 语音（合成 + 识别）/ RSS 订阅。网页搜索已独立成设置区 */
export type BuiltinConnectorType = 'bilibili' | 'heweather' | 'mimo' | 'rsshub'

/** 网络搜索服务商：DeepSeek / Tavily / SearXNG */
export type WebSearchProvider = 'deepseek' | 'tavily' | 'searxng'

/** 网络搜索配置：凭据单独加密，其余随配置明文存 */
export interface WebSearchConfig {
  provider: WebSearchProvider
  mode: 'tool' | 'keyword'
  baseUrl: string | null
  count: number
  keywords: string[]
  keywordAlways: boolean
}

/** 单条网络搜索设置：每个用户一份，只启用一家服务商 */
export interface WebSearchSetting {
  ownerId: string
  provider: WebSearchProvider
  enabled: boolean
  config: WebSearchConfig
  secretMasked: { apiKey?: string | null }
  lastTestAt?: number | null
  lastTestOk?: boolean | null
  lastTestMessage?: string | null
  createdAt: number
  updatedAt: number
}

/**
 * 连接器类型标识：内置类型 + 外部插件 id。
 * 用 `string & {}` 保留字面量补全，同时允许运行时注册的任意插件 id。
 */
export type ConnectorType = BuiltinConnectorType | (string & {})

/**
 * 连接器调用方式：
 * - tool：注册成标准 function calling 工具，由模型自己决定何时调用；
 * - keyword：服务端按关键词、链接命中后自动抓取并注入提示词。
 */
export type ConnectorMode = 'tool' | 'keyword'

/** 非敏感配置，随连接器一起下发给客户端 */
export interface ConnectorConfig {
  /** 外部连接器自定义配置项，字段由清单的 config 声明 */
  [key: string]: unknown
  /** 调用方式，缺省按工具模式处理 */
  mode?: ConnectorMode
  /** DeepSeek 搜索端点，留空使用官方地址 */
  baseUrl?: string | null
  /** 搜索返回条数 */
  count?: number | null
  /** B 站降级时取多少条热评 */
  maxComments?: number | null
  location?: string | null
  latitude?: number | null
  longitude?: number | null
  weatherAlways?: boolean
  weatherOnUserMessage?: boolean
  weatherOnMention?: boolean
  /** 关键词模式触发词，留空表示每次都注入 */
  keywords?: string[]
  /** 关键词非空时也强制每次注入 */
  keywordAlways?: boolean
  /** MiMo TTS 预置音色 ID，如 mimo_default / 冰糖 / Mia */
  ttsVoice?: string | null
  /** MiMo TTS 风格指令（自然语言），传给 user 消息控制语气 */
  ttsInstruction?: string | null
  /** AI 回复按概率转成语音，0-1；0 表示不启用 */
  voiceProbability?: number | null
  /** 允许 AI 用 [[voice]] 标记主动发语音（工具模式） */
  voiceTool?: boolean
  /** 开放语音识别：关闭后输入框不显示麦克风，语音消息也不再转写 */
  asrEnabled?: boolean
  /** MiMo ASR 识别语种，auto 为自动判断 */
  asrLanguage?: 'auto' | 'zh' | 'en'
}

/** 敏感配置只回掩码，明文永远不上客户端 */
export interface ConnectorSecretMask {
  apiKey?: string | null
  cookie?: string | null
  /** 外部连接器自定义凭据键，值一律为掩码 */
  [key: string]: string | null | undefined
}

export interface Connector {
  id: string
  ownerId: string
  type: ConnectorType
  name: string
  enabled: boolean
  config: ConnectorConfig
  secretMasked: ConnectorSecretMask
  lastTestAt?: number | null
  lastTestOk?: boolean | null
  lastTestMessage?: string | null
  createdAt: number
  updatedAt: number
}

/** 网页搜索的结果条目，三家搜索服务商共用 */
export interface ConnectorSearchResult {
  title: string
  url: string
  snippet: string
  summary: string
  siteName?: string | null
  siteIcon?: string | null
  date?: string | null
  score?: number | null
}

/** RSS 订阅源：只给某个角色供给主动消息的话题素材，内容不对用户展示 */
export interface RssFeed {
  id: string
  ownerId: string
  /** 素材归属角色 */
  personaId: string
  name: string
  /** 完整 feed 地址，或以 / 开头的 RSSHub 路由 */
  url: string
  enabled: boolean
  intervalMinutes: number
  /** 关键词过滤，逗号分隔；空数组表示不过滤 */
  keywords: string[]
  /** 首次拉取时间；之前的条目只当基线，不参与话题挑选 */
  seededAt?: number | null
  lastPollAt?: number | null
  lastPollOk?: boolean | null
  lastPollMessage?: string | null
  /** 池中尚未使用且仍在保鲜期内的条目数 */
  pendingCount: number
  createdAt: number
  updatedAt: number
}

export interface BilibiliVideoInfo {
  bvid: string
  aid: number
  title: string
  description: string
  author: string
  authorAvatar?: string | null
  cover: string
  duration: number
  pubDate: number
  url: string
  /** 当前抓取的 P 序号（从 1 开始） */
  page: number
  /** 当前 P 的 cid，字幕必须按它取 */
  cid: number
  /** 当前分 P 的标题，单 P 视频为 null */
  partTitle?: string | null
}

export interface BilibiliComment {
  author: string
  content: string
  like: number
}

/** 抓取到的 B 站视频材料：总结与卡片共用；transcript 为空表示无字幕 */
export interface BilibiliVideoMaterial {
  video: BilibiliVideoInfo
  /** 总结缓存隔离键：单 P 为 bvid，多 P 为 bvid_c{cid} */
  cacheKey: string
  transcript: string
  comments: BilibiliComment[]
  /** 已缓存的 AI 总结，未生成时为 null */
  summary: string | null
  summaryModel?: string | null
  summaryUpdatedAt?: number | null
}

/** DeepSeek fetch 抓到的网页正文 */
export interface FetchedPage {
  url: string
  title: string
  content: string
}

/** 聊天链接卡片：B 站视频卡片或通用网页卡片 */
export interface LinkPreview {
  url: string
  kind: 'bilibili' | 'website'
  title: string | null
  description: string | null
  image: string | null
  siteName: string | null
  /** B 站卡片额外字段 */
  author?: string | null
  videoId?: string | null
  /** B 站卡片是否有缓存的总结 */
  hasSummary?: boolean
  fetchedAt: number
}

/* -------------------------- MCP 服务器与技能 -------------------------- */

/** MCP 服务器非敏感配置，随实体一起下发 */
export interface McpServerConfig {
  /** 工具调用超时（毫秒），空则用服务端默认值 */
  timeoutMs?: number | null
}

/** 敏感配置（自定义请求头，常放鉴权 token）只回掩码，明文永远不上客户端 */
export interface McpServerSecretMask {
  headers?: Record<string, string> | null
}

export interface McpServer {
  id: string
  ownerId: string
  name: string
  /** MCP 端点地址（Streamable HTTP，兼容旧 SSE） */
  url: string
  enabled: boolean
  config: McpServerConfig
  secretMasked: McpServerSecretMask
  lastTestAt?: number | null
  lastTestOk?: boolean | null
  /** 测试成功时展示发现的工具数，失败时展示原因 */
  lastTestMessage?: string | null
  createdAt: number
  updatedAt: number
}

/** 技能提示词包：目录进系统提示词，AI 需要时用 read_skill 工具取全文 */
export interface Skill {
  id: string
  ownerId: string
  name: string
  description: string
  /** Markdown 正文 */
  content: string
  enabled: boolean
  createdAt: number
  updatedAt: number
}
