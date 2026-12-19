/** REST 前缀 */
export const API_PREFIX = '/api/v1'

/** 服务端默认端口 */
export const DEFAULT_SERVER_PORT = 8787

/** 本地 SQLite 连接串，Tauri 的 preload 与 add_migrations 必须完全一致 */
export const LOCAL_DB_URL = 'sqlite:nenochat.db'

export const ACCESS_TOKEN_TTL_MS = 15 * 60 * 1000
/** refresh token 有效期；0 表示永不过期，只有手动退出登录或管理员撤销设备才失效 */
export const REFRESH_TOKEN_TTL_MS = 0

export const MESSAGE_PAGE_SIZE = 50
export const MESSAGE_PAGE_MAX = 100
export const SYNC_BATCH_SIZE = 500
export const SYNC_CHANGE_LOG_TTL_MS = 30 * 24 * 60 * 60 * 1000

export const WS_HEARTBEAT_MS = 25_000
export const WS_AUTH_TIMEOUT_MS = 5_000
export const TYPING_TTL_MS = 6_000
export const TYPING_THROTTLE_MS = 4_000

export const EDIT_WINDOW_MS = 5 * 60 * 1000
export const MESSAGE_GROUP_WINDOW_MS = 5 * 60 * 1000

export const MAX_UPLOAD_IMAGE_BYTES = 10 * 1024 * 1024
export const MAX_UPLOAD_FILE_BYTES = 50 * 1024 * 1024
/** 导入表情包 zip 的上限；图片本身已压缩，正常整包在这个量级 */
export const MAX_STICKER_PACK_BYTES = 300 * 1024 * 1024
/** 单次导入的表情张数上限，防止一个包塞进成千上万张小图 */
export const MAX_STICKER_PACK_FILES = 300
export const MAX_GROUP_MEMBERS_DEFAULT = 200
export const MAX_POST_IMAGES = 9
export const POST_PAGE_SIZE = 20

/** FTS5 trigram 分词要求查询串至少 3 个字符，短于这个长度回退到 LIKE */
export const SEARCH_FTS_MIN_CHARS = 3
export const SEARCH_DEFAULT_LIMIT = 20

export const PASSWORD_MIN_LENGTH = 8
export const USERNAME_PATTERN = /^[a-zA-Z0-9_]{3,24}$/

/** 上下文档位，按从省到费的顺序排列，滑杆与校验都按这个顺序走 */
export const AI_CONTEXT_TIERS = ['lean', 'balanced', 'full', 'large', 'max'] as const

export type AiContextTier = (typeof AI_CONTEXT_TIERS)[number]

/**
 * 用户可调的上下文限制。档位给一套默认值，四个预算数值可以在高级模式里单独改；
 * 每次请求按它推导各块可用的 token 预算（见 deriveContextBudget）。
 */
export interface AiContextLimits {
  tier: AiContextTier
  /** 历史消息条数上限：进来的最近消息先按条数砍一刀，再按 token 预算砍第二刀 */
  historyMessages: number
  /** 历史消息 token 预算 */
  historyTokens: number
  /** 角色提示词预算：行为指令 + 角色设定 + 示例对话 + 后置指令按比例分配 */
  personaTokens: number
  /** 记忆预算：长期画像 + 近期摘要 + 记忆条目按比例分配 */
  memoryTokens: number
  /** 连接器资料预算：搜索结果 / B 站内容 / 网页正文按比例分配 */
  connectorTokens: number
}

/** 五档预设。均衡档是默认值，完整档对齐改造前的行为，长文与超长留给长对话与长文档 */
export const AI_CONTEXT_LIMITS: Record<AiContextTier, AiContextLimits> = {
  lean: {
    tier: 'lean',
    historyMessages: 12,
    historyTokens: 1200,
    personaTokens: 1200,
    memoryTokens: 300,
    connectorTokens: 700,
  },
  balanced: {
    tier: 'balanced',
    historyMessages: 30,
    historyTokens: 2200,
    personaTokens: 1600,
    memoryTokens: 420,
    connectorTokens: 1000,
  },
  full: {
    tier: 'full',
    historyMessages: 60,
    historyTokens: 3000,
    personaTokens: 2400,
    memoryTokens: 520,
    connectorTokens: 1600,
  },
  large: {
    tier: 'large',
    historyMessages: 80,
    historyTokens: 4200,
    personaTokens: 3000,
    memoryTokens: 700,
    connectorTokens: 2000,
  },
  max: {
    tier: 'max',
    historyMessages: 120,
    historyTokens: 6000,
    personaTokens: 4000,
    memoryTokens: 900,
    connectorTokens: 3000,
  },
}

/** 档位中文名：设置页与助手确认卡片共用同一套叫法 */
export const AI_CONTEXT_TIER_LABELS: Record<AiContextTier, string> = {
  lean: '经济',
  balanced: '均衡',
  full: '完整',
  large: '长文',
  max: '超长',
}

export const DEFAULT_AI_CONTEXT_LIMITS: AiContextLimits = AI_CONTEXT_LIMITS.balanced

/** 各块实际可用的 token 预算，由 AiContextLimits 推导；prompt 组装只认这组数 */
export interface ContextBudget {
  /**
   * 角色段的硬上限：行为指令 + 角色设定两块之和。
   * 两块各自还有更细的子预算（instructions / definition），这一层只是兜底，
   * 防止两个子预算都写满时把后面的记忆、历史挤掉。
   */
  system: number
  /** 行为指令：系统提示词 + 说话风格 + 行为规则 */
  instructions: number
  /** 角色设定：简介 / 性格 / 场景 / 旧版角色卡 + 关系 + 兴趣 */
  definition: number
  /** 示例对话：学语气用，独立成条，不与人设混在一起 */
  example: number
  /** 历史后指令：每次都在历史之后，属于易变区，预算给得保守 */
  postHistory: number
  /** 当天日程：全天安排 + 使用说明，是跨轮稳定块；「此刻在做什么」单独放在请求尾部 */
  schedule: number
  /** 世界状态的常规预算及优先信息上限 */
  worldState: number
  worldStatePriority: number
  /** 城镇概览：地方、店铺、居民，世界内不随时间变，进稳定前缀吃缓存 */
  worldAtlas: number
  /** 长期画像：每若干个压缩批次重写一次，跨会话都注入 */
  profile: number
  /**
   * 常驻记忆 + 相关记忆的**合计**上限，两块共享这一份额度：
   * 常驻块先按权重占用，剩下的才留给按话题召回的相关块。
   */
  memories: number
  /** 近期摘要：只放历史窗口之外的那部分内容 */
  summary: number
  recent: number
  /** 连接器检索到的外部资料（搜索结果 / B 站视频内容） */
  connector: number
  /** 用户消息里链接的网页正文摘要，独立预算，不挤占搜索/B 站资料 */
  connectorFetch: number
  /** 表情包清单：按人设预算的固定比例切分，防止长标签把历史和记忆挤空 */
  stickers: number
}

/**
 * 由用户限制推导预算。子预算按固定比例分配，用户只调四个总量，
 * 不用同时操心「示例对话该给多少」这种细节。
 */
export function deriveContextBudget(limits?: Partial<AiContextLimits> | null): ContextBudget {
  const merged: AiContextLimits = { ...DEFAULT_AI_CONTEXT_LIMITS, ...(limits ?? {}) }
  const persona = Math.max(200, Math.round(merged.personaTokens))
  const memory = Math.max(0, Math.round(merged.memoryTokens))
  const connector = Math.max(0, Math.round(merged.connectorTokens))
  return {
    system: persona,
    instructions: Math.round(persona * 0.62),
    definition: Math.round(persona * 0.38),
    example: Math.round(persona * 0.25),
    postHistory: Math.round(persona * 0.18),
    schedule: 420,
    worldState: 700,
    worldStatePriority: 900,
    worldAtlas: 420,
    // 记忆按总量切分：画像 25% / 摘要 20% / 常驻+相关 55%，三份加起来正好是用户设的总量
    profile: Math.round(memory * 0.25),
    memories: Math.round(memory * 0.55),
    summary: Math.round(memory * 0.2),
    recent: Math.max(200, Math.round(merged.historyTokens)),
    connector,
    connectorFetch: Math.round(connector * 0.75),
    stickers: Math.max(200, Math.round(persona * 0.12)),
  }
}

/** 默认（均衡档）预算；没有用户设置可读的场景（日程生成、广场）直接用这组 */
export const AI_CONTEXT_BUDGET: ContextBudget = deriveContextBudget(DEFAULT_AI_CONTEXT_LIMITS)

/**
 * 历史窗口淘汰的对齐块数：淘汰点向上取整到它的倍数，
 * 两次淘汰之间历史头部字节保持稳定，上游前缀缓存才不会每轮都从头失效。
 * 代价是每次淘汰多丢最多 N-1 条最旧消息。
 */
export const AI_HISTORY_EVICT_ALIGN = 10

/** 触发记忆压缩的阈值 */
export const MEMORY_COMPACT = {
  messagesSinceCompact: 20,
  contextTokens: 6000,
  staleDays: 7,
  minNewMessages: 7,
  batchMessages: 60,
  /** 整理时单条消息进提示词的最大字符数：粘贴的长文截断，别让一条消息占掉整段原文 */
  transcriptCharsPerMessage: 400,
  /** 整理时整段对话进提示词的最大字符数 */
  transcriptChars: 12_000,
  /** 整理时附带的已有记忆条数上限：只给相关的，让模型能判重就够了 */
  existingForConsolidation: 10,
} as const

/** 记忆检索打分参数：相关度 / 时间衰减 / 重要度三路加权 */
export const MEMORY_RETRIEVAL = {
  /** 候选记忆少于此数时全量注入，省掉一次 embedding 调用 */
  inlineAllBelow: 24,
  /** 参与打分的候选上限 */
  candidates: 120,
  /** 最终注入条数上限：常驻 + 相关合计 */
  maxItems: 8,
  /** 单条记忆渲染上限（字符），避免一条长记忆吃掉整个预算 */
  maxCharsPerItem: 160,
  weightRelevance: 0.55,
  weightRecency: 0.25,
  weightImportance: 0.2,
  /** 时间衰减半衰期（天）：越接近这个天数权重越低 */
  recencyHalfLifeDays: 21,
  /** 压缩后每次最多写入的新记忆条数 */
  maxWritePerBatch: 12,
  /** 关键词候选少于此数时不调 embedding：候选本来就少，向量只影响排序，不值一次请求 */
  vectorMinCandidates: 6,
} as const

/** 分层摘要：rolling 保留最近几条提供细节，profile 只留一条提供长期画像 */
export const MEMORY_SUMMARY = {
  /** 同时生效的近期摘要条数 */
  rollingKeep: 2,
  /** 单条滚动摘要的最大字符数，与提示词里的字数要求对齐，避免存下来发不出去 */
  summaryMaxChars: 120,
  /** 长期画像的最大字符数 */
  profileMaxChars: 150,
} as const

/**
 * 内置助手的头像占位值。
 * 客户端见到它就渲染软件 LOGO，不走图片加载，因此不依赖任何上传文件。
 */
export const BRAND_AVATAR_SRC = 'brand:neno'

/** 主动消息默认值 */
export const PROACTIVE_DEFAULTS = {
  minIdleHours: 6,
  maxPerDay: 1,
  /** 触发方式：idle = 空闲几小时后；chance = 按固定间隔掷概率找话题 */
  triggerMode: 'idle',
  /** chance 模式的掷骰间隔单位 */
  chanceUnit: 'hour',
  /** chance 模式每次掷骰的触发概率 */
  chanceProbability: 0.1,
  /** chance 模式两次主动消息之间的最小冷却（分钟） */
  chanceCooldownMinutes: 60,
  /**
   * 生成失败后的退避（分钟）。失败不占当天配额，
   * 没有退避的话扫描会每分钟重试一次，把上游打爆还照样计费。
   */
  failureBackoffMinutes: 30,
  /** 主动消息按分钟扫描，chance 模式的最小间隔就是一分钟 */
  scanIntervalCron: '* * * * *',
} as const

/** RSS 素材池：内容只用来给主动消息提供话题，不进入聊天界面 */
export const RSS_DEFAULTS = {
  /** 单个源的默认拉取间隔（分钟） */
  intervalMinutes: 30,
  /** 最短拉取间隔，避免把上游打爆 */
  minIntervalMinutes: 5,
  /** 单轮扫描最多同时拉几个源 */
  maxFeedsPerScan: 8,
  /** 一条主动消息最多给模型几条候选素材 */
  topicCandidates: 3,
  /** 素材保鲜窗口（小时），超出的不再作为候选 */
  topicFreshHours: 24,
  /** 每个用户最多的订阅源数量 */
  maxFeedsPerOwner: 30,
  /** 单条摘要入库截断长度 */
  summaryMaxChars: 400,
  /** 连续失败达到这个次数后按最长间隔退避 */
  maxFailCount: 5,
  /** 轮询扫描间隔 */
  pollIntervalCron: '*/5 * * * *',
  /** 超出保鲜窗口的条目保留多久后清理 */
  itemRetentionHours: 72,
} as const

/** 动态互动的默认配额与节流参数 */
export const MOMENT_AI_DEFAULTS = {
  /** 每个角色每天最多发几条动态 */
  postsPerDay: 1,
  /** 每个角色每天最多留几条评论 */
  commentsPerDay: 3,
  /** 每个角色每天最多点几个赞（用来表达「看过」） */
  likesPerDay: 3,
  /** 只对这段时间内发布的动态产生兴趣，太旧的不翻出来评论 */
  freshWindowMs: 3 * 24 * 60 * 60 * 1000,
  /** 发动态的活跃时段（本地小时，含头不含尾） */
  activeHourStart: 9,
  activeHourEnd: 23,
  scanIntervalCron: '*/10 * * * *',
} as const

/** 模型输出这个标记表示「这次没什么想说的」，服务端据此跳过不占配额 */
export const AI_SKIP_TOKEN = 'SKIP'

/** 群聊里 AI 成员的默认行为参数 */
export const GROUP_AI_DEFAULTS = {
  /** 每个角色在每个群里每天的插话上限 */
  repliesPerDay: 12,
  /** 一条群消息最多几个角色排队接话 */
  repliesPerMessage: 2,
  /** 每个角色在每个群里每天的主动开口上限 */
  autonomyPerDay: 1,
  /** 两次插话之间的最小间隔，避免跟着每条消息刷屏 */
  replyCooldownMs: 45_000,
  /** 两次主动开口之间的最小间隔 */
  autonomyCooldownMs: 6 * 60 * 60 * 1000,
  /** 群里安静多久之后才考虑主动开口 */
  autonomyIdleMs: 2 * 60 * 60 * 1000,
  /** 初始体力；插话消耗、休息恢复 */
  initialEnergy: 70,
  /** 每小时恢复的体力 */
  energyRecoveryPerHour: 6,
  /** 体力低于这个值就不再主动接话，除非被点名 */
  lowEnergyThreshold: 18,
  scanIntervalCron: '*/10 * * * *',
} as const

/** 客户端单会话在内存中保留的最大消息实体数，超出滚出即回读 SQLite */
export const MESSAGE_MEMORY_WINDOW = 300

/** 自动滚动的底部阈值 */
export const AUTOSCROLL_THRESHOLD_PX = 80
