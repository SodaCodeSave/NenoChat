import {
  AI_HISTORY_EVICT_ALIGN,
  AI_SKIP_TOKEN,
  DEFAULT_AI_CONTEXT_LIMITS,
  deriveContextBudget,
  type AiContextLimits,
  type ContextBudget,
} from '../constants'
import type {
  AiMemoryItem,
  AiMemorySummary,
  AiPersona,
  AiSchedule,
  AttachmentRef,
  Message,
  PersonaRelationship,
  ProactiveTopic,
} from '../entities'
import { ChatMode, MEMORY_KIND_LABELS, RELATIONSHIP_STAGE_LABELS } from '../enums'
import { currentScheduleItem, formatDayKey, formatLocalTime } from './schedule'
import { estimateTokens } from './tokens'
import { renderStickerBlock, type StickerOption } from './sticker-markers'
import { topicMarkerInstruction } from './topic-markers'

/** OpenAI 兼容的多模态 content 分片 */
export type ChatContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  /** 携带 tool_calls 的 assistant 轮次用 null：空串会被部分上游当成空的 text 分片而拒绝 */
  content: string | ChatContentPart[] | null
  /**
   * role='tool' 时对应的调用 id。ChatMessage 会原样 JSON.stringify 进上游请求体，
   * 所以这里用 OpenAI 线上格式（snake_case），与 image_url 同理。
   */
  tool_call_id?: string
  /** role='assistant' 的工具中转轮次携带的待执行调用 */
  tool_calls?: ChatToolCall[]
}

/** OpenAI 兼容的工具定义，直接透传给上游的 tools 字段 */
export interface ChatToolDef {
  type: 'function'
  function: {
    name: string
    description: string
    /** JSON Schema 参数描述 */
    parameters: Record<string, unknown>
  }
}

/** 上游返回的一次工具调用（arguments 是尚未解析的 JSON 字符串） */
export interface ChatToolCall {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

/** 本次输入携带的一张图片：识图后有 description，直传模式有 dataUrl */
export interface TurnImage {
  dataUrl: string
  description?: string | null
}

/** 记忆上下文：稳定块与易变块分开，稳定块才能被上游前缀缓存复用 */
export interface MemoryContext {
  /** 长期画像：身份、长期偏好，跨会话都注入 */
  profile: string | null
  /** 近期摘要，由远到近 */
  summaries: AiMemorySummary[]
  /** 常驻记忆：pin 过或权重高的条目，跨轮字节稳定 */
  core: AiMemoryItem[]
  /** 按当前话题检索出的相关记忆，每轮可能变化，只能进易变区 */
  relevant: AiMemoryItem[]
}

export interface BuildContextInput {
  persona: AiPersona
  /**
   * 记忆上下文。core 是跨轮稳定的「常驻记忆」（画像 + 高权重），放在历史之前；
   * relevant 是本次按话题检索出来的，每轮都可能变，必须放在易变区，
   * 否则上游前缀缓存每轮都会从记忆块开始失效。
   */
  memory?: MemoryContext
  /** 按 seq 升序的最近消息，不含本次输入 */
  recent: Message[]
  userInput: string
  userName: string
  /** 引用回复时带上的原文 */
  quoted?: string | null
  /** 本次输入携带的图片 */
  userImages?: TurnImage[]
  /** 直传模式：没有识图模型时把图片以 image_url 分片交给主模型 */
  includeImages?: boolean
  /** 可选的表情包清单：非空时模型可以在回复里输出 [[sticker:序号]] 标记 */
  stickers?: StickerOption[]
  /** 语音标记说明：关键词模式下才传，属于跨轮稳定的附加块 */
  voiceBlock?: string | null
  /** 伪工具生图标记说明：图像生成关键词模式命中时传入，紧跟语音块 */
  imageBlock?: string | null
  /** 技能目录：名字与描述，属于跨轮稳定的附加块 */
  skillCatalog?: string | null
  /** 角色当天的日程：让回复自然贴合「此刻在做什么」 */
  schedule?: AiSchedule | null
  /** 角色本地时区下当天已过去的分钟数，用于末尾的「此刻活动」一行 */
  scheduleNowMinutes?: number
  /** 连接器检索到的外部资料（网页搜索、B 站视频内容），只给模型看 */
  connectorContext?: string | null
  /** 用户消息里链接的网页正文摘要，独立预算，与 connectorContext 同一注入通道 */
  connectorFetchContext?: string | null
  /**
   * World 状态块（地点 / 活动 / 当班 / 钱包 / 在场的人）。
   * 只有接入了 World 的会话才传；非空时扮演模式改用真实时间渲染【此刻】。
   */
  worldContext?: string | null
  /** 本次互动服务端确认的动作，单独保留，避免被长地图或历史截断。 */
  worldActionOutcomes?: string | null
  /**
   * 城镇概览（地方 / 店铺 / 居民）。
   * 世界内不随时间变，放在世界状态之前吃前缀缓存；缺省表示不注入。
   */
  worldAtlas?: string | null
  /** World 本地时间行，如「2026-12-09 周三 17:30」；用于避免在 roleplay 下推算出错 */
  worldClockLabel?: string | null
  currentScene?: string | null
  /**
   * 对话模式，缺省 daily。
   * roleplay 换用扮演规则与剧情时间基准，并整块跳过记忆、关系与日程：
   * 现实记忆一旦进剧情就是穿帮，日程会硬塞一个「此刻在做某事」的设定。
   */
  chatMode?: ChatMode
  /** 关系系统总闸；缺省视为开启，关闭时不注入关系块 */
  relationshipEnabled?: boolean
  now?: number
  /** 用户时区偏移（分钟，东八区 480）；缺省取当前设备时区 */
  tzOffsetMinutes?: number
  /**
   * 上下文限制（历史条数 + 各块 token 预算）。不传时用默认档位，
   * 传了就把本轮的输入量压到用户设的范围内。
   */
  contextLimits?: Partial<AiContextLimits> | null
}

/** 预览 / 调试用：说明当前请求里每个 system 块来自哪个字段 */
export interface PromptPartNote {
  label: string
  /** 字段来源标识，客户端据此翻译成人话 */
  source: string
  tokens: number
}

/** 一次上下文组装的完整结果：消息数组 + 各块来源 + 系统提示词解析方式 */
export interface PromptComposition {
  messages: ChatMessage[]
  parts: PromptPartNote[]
  systemPromptMode: ResolvedSystemPromptMode
  /** 通过预算裁剪、实际进入请求的 AI 记忆条目 ID。 */
  memoryItemIds: string[]
}

/** 日常对话的平台规则：像真人发消息，不表演动作 */
export const PLATFORM_RULES = [
  '你正在一个即时聊天软件里和人对话，不是写文档。',
  '说话像真人：句子短、口语化、有停顿感。',
  '不要用 Markdown 标题、项目符号、加粗。',
  '内容多的时候自然会分成几条短消息说，而不是一大段。',
  '不知道的事就说不知道，不要编造事实。',
  '不要用括号描写动作，也不要写「（发了一个表情包）」这类文字假装发表情或发图。',
].join('\n')

/**
 * 场景扮演的平台规则。与日常规则互斥：日常规则明令禁止动作描写，
 * 扮演规则要求用星号动作推进场景，两套不能同时注入，
 * 否则模型会在「像真人聊天」和「演一段戏」之间反复摇摆。
 */
export const PLATFORM_RULES_ROLEPLAY = [
  '【场景扮演规则】',
  '身份：你正在以这个角色的身份参与一段即时的情景对话，不是写小说，也不是写剧本。',
  '表达：',
  '- 说话要像这个人在那个场合真的会说的话：句子短、口语化、有停顿感；不用 Markdown 标题、项目符号、加粗。',
  '- 动作、神态与环境用单个星号包裹，与对白写在同一段，例如：*她把杯子往你面前推了推* 喝吧，凉了不好喝。',
  '- 星号只包动作，不要跨行、不要嵌套，也不要用双星号或括号来写动作。',
  '- 对白直接写，不要加「他说」「她说」这类转述。',
  '边界：',
  '- 只写你自己的言行和所见所感，不要替对方说台词、做决定，也不要替对方行动、感受或思考。',
  '- 只扮演你自己这个角色，不要替在场的其他角色或 NPC 说话、行动。',
  '- 每次只推进一小步：回复控制在 1~3 段、约 80~200 字，把回应的空间留给对方，不要一口气把整段剧情写完。',
  '场景：',
  '- 若给出了【当前情景】，动作与对白都必须发生在该情景内；只有用户明确推动时才推进时间或切换地点。',
  '- 没有给出具体情景时，顺着当前对话自然延续，不要自己另起一个新场面。',
  '- 不要跳出角色评价对话、解释设定，也不要提起「扮演」「剧情」「角色设定」这类词。',
  '- 对方用戏外口吻明确要求暂停、重写或调整设定时，简短配合并照做，不要把这句当成剧情里的台词；其余时候不要主动跳出角色。',
].join('\n')

/**
 * 扮演模式的最小输出契约：角色用 replace 接管全局提示词时，星号动作格式与互动边界
 * 不能跟着一起丢，否则角色卡会把「演一段戏」变成自由文本甚至替用户行动。
 * 只在 replace 时单独注入，append / {{original}} 已有完整扮演规则，不重复。
 */
export const ROLEPLAY_OUTPUT_CONTRACT = [
  '【扮演输出契约】',
  '- 动作、神态与环境用单个星号包裹，与对白写在同一段；星号不跨行、不嵌套，不用双星号或括号写动作。',
  '- 只写你自己的言行和所见所感，不替对方说话、行动、做决定，也不替在场的其他角色说话。',
  '- 不跳出角色解释设定，不提「扮演」「剧情」「角色设定」这类词。',
].join('\n')

/**
 * 时间基准。平台级硬约束，跨轮字节固定，单独成条注入：
 * 不写进可被用户编辑的全局提示词，角色用 replace 接管全局提示词时也不会丢。
 */
export const TIME_AWARENESS_RULES = [
  '关于时间和日期：',
  '- 判断「现在」只依据本轮上下文里【此刻】给出的时间与日期；不要用训练数据里的日期，也不要拿历史消息的时间去推算今天。',
  '- 话里出现日期、星期、几点、上午下午、早上晚上、多久、今天明天、季节、假期这类表述时，先读【此刻】再组织句子，发送前核一遍：是不是同一天、时段对不对。',
  '- 早晚不凭语感，按【此刻】的 24 小时制判断：6~8 点清晨，8~11 点上午，11~13 点中午，13~18 点下午，18~20 点傍晚，20 点到次日 1 点是晚上，其余算深夜。',
  '- 对方说的「现在」「刚才」「今天」「明天」「昨晚」都按【此刻】解析；【此刻】的日期已经翻篇时，不要沿用历史里前一天的「今天」。',
  '- 【此刻】缺失、或和对话里明确的时间说法冲突时，直接说你现在拿不到准确时间、让对方确认；不要猜、不要编一个时间，也不要含糊带过。',
  '- 用口语说时间（「快十点了」「刚过中午」），不要念 ISO 字符串，也不要说「根据系统时间」这类话。',
].join('\n')

/**
 * 扮演模式的时间基准。现实时钟不参与剧情：剧情时间以对话里已经出现的说法为准，
 * 用户说「天亮了」就是天亮了；没有提到就保持模糊，不要拿现实日期去推算。
 */
export const TIME_AWARENESS_RULES_ROLEPLAY = [
  '关于时间与场景：',
  '- 剧情里的时间、地点以对话中已经出现的说法为准；对方说「天亮了」「下午了」「第二天」，就按这个推进。',
  '- 不要用现实日期、星期或真实时钟去推算剧情时间，也不要主动报出具体日期。',
  '- 对话里没有提到时间时保持模糊，不要说「现在几点」这类需要精确时钟的话。',
  '- 场景与时间必须连贯：不要在同一段里既说深夜又说正午。',
].join('\n')

/**
 * 接入 World 的扮演会话时间基准：世界时钟、位置、排班、营业都由服务端决定，
 * 不能沿用「剧情时间以对话为准」那套——否则用户一句「天亮了」就会和真实排班打架。
 */
export const WORLD_TIME_RULES = [
  '关于时间与场景：',
  '- 当前时间、星期、地点、在场的人和当班状态，以【世界状态】和【此刻】给出的为准，这是唯一权威。',
  '- 对方口头说的「天亮了」「明天」「已经晚上了」不改变世界时间；若和【世界状态】冲突，按【世界状态】来，并用自然的话把时间说对。',
  '- 涉及营业时间、排班、上班时长、几点该做什么时，先看【世界状态】再回答；里面没有就说自己不清楚，不要用现实时钟或常识去猜。',
].join('\n')

/**
 * 接入 World 的会话才注入：世界里的位置、钱、货都是真的，
 * 只写在话里不算数。不给这套规程，模型会把「买下了」「我到了」当成叙事写掉。
 */
export const WORLD_TOOL_RULES = [
  '关于这个世界里的事：',
  '- 你所在的世界有真实的地点、钱、货和班次。「到了某地」「买下了某物」「开始上班」都必须在世界里真的发生，写成文字不算数。',
  '- 对方要去某处，调用 move_to_location；要买东西或表示已经付钱，调用 purchase_product；要给身边的人钱，调用 give_money；要应聘工作，调用 apply_for_job；要上班或下班，调用 start_work_shift / end_work_shift；要核对店铺、钱包、背包、流水、排班时用对应的查询工具。',
  '- 价格、库存、余额、营业时间、排班这些数字，只能来自工具返回或【世界状态】里给出的内容；里面没有就说自己不清楚，不要凭常识估一个数。',
  '- 地名、人名、店铺和发生过的事，只能来自【城镇概览】、【世界状态】和对话里已经发生的内容；没写到的不要另编。',
  '- 先看【世界动作以服务端为准】里的本轮结果；已确认的动作不用重复执行。未经确认，不能把提议、人物台词或旧旁白当成已到达、已付钱、已入职或已开始计薪。动作还没执行时用相应工具核实。结果为未完成或无变化，就照实回复；不要假装成功、擅自改订单数量、替对方补钱或说见到了不在场的人。',
  '- 不要向对方描述你在调用什么工具，也不要提「系统」「数据」「接口」这类词，用店里人正常的话说。',
].join('\n')

/**
 * 主动开口的行为约束：主动消息不是回复，对方大概率不在对话现场。
 * 跨轮字节固定，与【此刻】里的对方状态配合使用。
 */
export const PROACTIVE_RULES = [
  '现在是你主动找对方聊天，不是回复对方。',
  '- 对方此刻可能在忙、在睡、在别处，也可能根本没看手机：不要假设对方正等着你，也不要假设对方就守在这个对话框前。',
  '- 不要用「在吗」「还在吗」「在干嘛」开头去确认对方在不在，也不要出现「你怎么不理我」「等你好久了」这类抱怨。',
  '- 不要暗示对方必须马上回：不催、不写「看到回我」「我等你」；发完就放下，不追加解释，不连着追问。',
  '- 姿态是分享而不是索取：可以只说你此刻想到的一件小事，问句最多一个，对方不回也不影响你的语气。',
  '- 问候和时间点必须和【此刻】对得上；深夜或清晨开口，语气更轻，不约出门、不约饭、不催行程，也不假定对方醒着。',
  '- 一两句说完；不要提「主动」「打扰」「消息」这类元信息。',
].join('\n')

/** 时区偏移转成可读标签：480 → UTC+08:00 */
export function formatUtcOffset(tzOffsetMinutes: number): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  const abs = Math.abs(tzOffsetMinutes)
  return `UTC${tzOffsetMinutes < 0 ? '-' : '+'}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
}

/**
 * 时间行。星期由日期本身算出，时区偏移有值时才补标签；
 * 调用方已经算好本地时间串时直接用这条，避免二次换算。
 */
export function renderLocalTimeLine(localTime: string, tzOffsetMinutes?: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(localTime.trim())
  const weekday = match
    ? (['周日', '周一', '周二', '周三', '周四', '周五', '周六'][
        new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))).getUTCDay()
      ] ?? '')
    : ''
  const tz = tzOffsetMinutes === undefined ? '' : formatUtcOffset(tzOffsetMinutes)
  const suffix = [weekday, tz].filter((part) => part.length > 0).join('，')
  return suffix ? `时间：${localTime.trim()}（${suffix}）` : `时间：${localTime.trim()}`
}

/** 时间行：按时间戳与时区直接渲染 */
function dayKeyFromLocalTime(localTime: string): string {
  return localTime.trim().slice(0, 10)
}

export function renderTimeLine(ts: number, tzOffsetMinutes?: number): string {
  const offset = tzOffsetMinutes ?? -new Date().getTimezoneOffset()
  return renderLocalTimeLine(formatLocalTime(ts, offset), offset)
}

/**
 * 本轮变量块。时间、对方状态、此刻活动这类高频变化的信息集中在这里，
 * 统一以【此刻】开头并固定在请求末尾或 user 行尾部：
 * 它前面的字节全部保持稳定，上游前缀缓存才能命中。
 */
function renderNowBlock(lines: string[]): string {
  return ['【此刻】', ...lines].join('\n')
}

/**
 * 扮演模式的【此刻】只有这一行：不给任何现实时间戳。
 * 一旦把真实时钟带进剧情，模型就会用它去推「现在几点」、「今天周几」，
 * 而剧情里的时间本该由对话决定。
 */
const ROLEPLAY_TIME_ANCHOR = '时间与地点由对话推进，不引用现实日期与时钟。'

/** 对方称呼单独成条且不参与人设截断，replace / {{original}} 时也不会丢 */
export function renderUserAddressRule(userName: string): string {
  return `正在对话的人叫「${userName}」。`
}

function truncateByToken(text: string, budget: number): string {
  // 预算为 0 表示这一块不要（用户可以把记忆/外部资料关掉），直接返回空串让调用方跳过
  if (budget <= 0) return ''
  if (estimateTokens(text) <= budget) return text
  // 简单二分截断，保证不超预算
  let low = 0
  let high = text.length
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (estimateTokens(text.slice(0, mid)) <= budget) low = mid
    else high = mid - 1
  }
  return `${text.slice(0, low)}…`
}

/**
 * 消息里的图片附件
 */
function imagesOf(message: Message): AttachmentRef[] {
  return (message.meta?.attachments ?? []).filter((a) => a.kind === 'image')
}

/** 对方表情消息在上下文里的占位描述；没有表情授权时不注记 */
function stickerNoteOf(message: Message, stickersEnabled: boolean): string | null {
  if (message.type !== 'sticker' || !stickersEnabled || message.senderType === 'ai') return null
  return '[表情]'
}

/**
 * 历史消息里的图片转成一行文字注记。
 * 有识图描述就给描述，否则只告诉模型「这里有一张图」，让它不要装作看见了。
 */
function historyImageNote(message: Message): string | null {
  const images = imagesOf(message)
  if (images.length === 0) return null
  const descriptions = images
    .map((a) => a.description?.trim())
    .filter((text): text is string => Boolean(text))
  if (descriptions.length === 0) {
    return images.length > 1 ? `（发了 ${images.length} 张图片）` : '（发送了一张图片）'
  }
  return `（这条消息带了图片：${descriptions.join('；')}）`
}

/** 群聊历史里的非文本消息只留中性占位标签，不让模型照着空行编话 */
export function groupHistoryContent(message: Pick<Message, 'type' | 'content'>): string {
  if (message.type === 'sticker') return '[表情]'
  if (message.type === 'image') return '[图片]'
  return message.content.trim()
}

/**
 * 关系块：角色存了关系描述才算有，阶段取中文标签。
 * 只依赖 persona 上的稳定字段，总结前字节不变，前缀缓存友好。
 */
function renderRelationshipBlock(persona: AiPersona): string {
  const relationship = persona.relationship
  const description = relationship?.description.trim()
  if (!relationship || !description) return ''
  const stage = RELATIONSHIP_STAGE_LABELS[relationship.stage] ?? '陌生'
  return `【与你的关系】\n阶段：${stage}\n${description}`
}

/** 一条记忆渲染成一行：类型标签让模型知道该把它当身份、偏好还是没做完的事 */
function renderMemoryBlock(
  title: string,
  items: AiMemoryItem[],
  budget: number,
): { text: string; itemIds: string[] } | null {
  if (budget <= 0) return null
  let text = title
  const itemIds: string[] = []
  for (const item of items) {
    const content = item.content.trim().slice(0, 200)
    if (!content) continue
    const label = MEMORY_KIND_LABELS[item.kind] ?? '记忆'
    const next = `${text}\n- [${label}] ${content}`
    // 整条保留或舍弃，避免发送一条意义不完整的记忆。
    if (estimateTokens(next) > budget) break
    text = next
    itemIds.push(item.id)
  }
  return itemIds.length > 0 ? { text, itemIds } : null
}

/** 画像块：只有一个字符串，长度由压缩阶段控制 */
function renderProfileBlock(profile: string | null | undefined, budget: number): string | null {
  const text = profile?.trim()
  if (!text) return null
  return truncateByToken(`【长期记忆】\n${text}`, budget)
}

/** 近期摘要块：由远到近排列，读起来像回忆的时间线 */
function renderSummaryBlock(summaries: AiMemorySummary[], budget: number): string | null {
  const usable = summaries.filter((item) => item.summary.trim().length > 0)
  if (usable.length === 0) return null
  const text = usable
    .map((item) => item.summary.trim())
    .join('\n\n')
  return truncateByToken(`【之前聊过的】\n${text}`, budget)
}

/** 角色提示词与全局提示词的关系，以及最终解析结果 */
export type ResolvedSystemPromptMode = 'none' | 'append' | 'replace' | 'placeholder'

export interface ResolvedPersonaPrompt {
  /** 全局提示词是否要单独成条发出去（replace / {{original}} 时不再单独发） */
  includeGlobal: boolean
  /** 人设块里的「行为指令」部分，不含角色设定 */
  instruction: string
  mode: ResolvedSystemPromptMode
}

/** 占位符变量：{{user}} / {{char}} 是 SillyTavern 通用写法，{{time}} / {{date}} 是 NenoChat 的 */
interface PromptVars {
  userName: string
  charName: string
  time: string
  date: string
}

/**
 * 统一替换占位符。
 * 只认小写写法（与 SillyTavern 一致），不做大小写模糊匹配，避免误伤正文里的普通英文。
 */
function fillPlaceholders(source: string, vars: PromptVars): string {
  return source
    .replace(/\{\{user\}\}/g, vars.userName)
    .replace(/\{\{char\}\}/g, vars.charName)
    .replace(/\{\{time\}\}/g, vars.time)
    .replace(/\{\{date\}\}/g, vars.date)
}

/**
 * 解析角色提示词的注入方式。
 *
 * - 角色没写系统提示词：用全局提示词，行为等同改造前的 NenoChat
 * - 文案里有 {{original}}：全局提示词填到占位符的位置，不再单独成条（避免重复注入）
 * - systemPromptMode=replace：角色提示词整条替换全局提示词（SillyTavern V2 语义）
 * - 其余（append）：全局提示词在前、角色提示词追加在人设块里
 *
 * @param globalSystemPrompt 原始系统提示词；非聊天场景（主动消息、群聊、日程）传空串，
 *   这些场景自己会在末尾追加平台规则，不能让 {{original}} 再引一遍
 */
export function resolvePersonaPrompt(input: {
  persona: AiPersona
  userName: string
  now?: number
  globalSystemPrompt: string
  /** 覆盖 {time}/{date} 的渲染结果：日程、主动消息用的是角色本地时间 */
  time?: string
  date?: string
}): ResolvedPersonaPrompt {
  const persona = input.persona
  const now = input.now ?? Date.now()
  const vars: PromptVars = {
    userName: input.userName,
    charName: persona.name,
    time: input.time ?? formatLocalTime(now),
    date: input.date ?? formatDayKey(now),
  }
  const raw = fillPlaceholders((persona.systemPrompt ?? '').trim(), vars)
  const global = input.globalSystemPrompt.trim()
  const mode = persona.systemPromptMode === 'replace' ? 'replace' : 'append'

  // 没有角色专属提示词 → 完全沿用现有默认行为
  if (!raw) return { includeGlobal: true, instruction: '', mode: 'none' }

  if (raw.includes('{{original}}')) {
    return {
      includeGlobal: false,
      instruction: raw.split('{{original}}').join(global),
      mode: 'placeholder',
    }
  }

  if (mode === 'replace') return { includeGlobal: false, instruction: raw, mode: 'replace' }

  return { includeGlobal: true, instruction: raw, mode: 'append' }
}

/**
 * 设定块用哪份内容。
 * 格式字段只是「两份都有时」的裁决者：另一份永远原样留在数据里，
 * 切回去还能看到，不会因为一次切换就丢内容。
 * 指定的那份为空时回退到另一份，避免切换格式后设定凭空消失。
 */
export type PersonaDefinitionSource = 'structured' | 'card' | 'none'

export function personaDefinitionSource(persona: AiPersona): PersonaDefinitionSource {
  const structured = [persona.description, persona.personality, persona.scenario].some(
    (value) => (value ?? '').trim().length > 0,
  )
  const hasCard = (persona.card ?? '').trim().length > 0
  if (persona.promptFormat === 'legacy') {
    if (hasCard) return 'card'
    return structured ? 'structured' : 'none'
  }
  if (structured) return 'structured'
  return hasCard ? 'card' : 'none'
}

/**
 * 角色设定块：简介、性格、场景各自独立成段。
 * 旧版格式（或结构化字段为空）时回落到【角色卡】自由文本，保证老角色一个字都不变。
 * 三段按字段均分预算，长简介不会把性格和场景挤没。
 */
function renderPersonaDefinition(
  persona: AiPersona,
  vars: PromptVars,
  budget: number,
  chatMode: ChatMode = ChatMode.Daily,
): string {
  if (personaDefinitionSource(persona) === 'card') {
    const card = fillPlaceholders((persona.card ?? '').trim(), vars)
    return card ? truncateByToken(`【角色卡】\n${card}`, budget) : ''
  }

  // 扮演模式把情景提到最前：这一轮演的就是「在什么情境里」，
  // 简介与性格是配角，均分预算被截断时不能先把情景挤掉
  const fields: Array<[string, string | null | undefined]> =
    chatMode === ChatMode.Roleplay
      ? [
          ['当前情景', persona.scenario],
          ['角色简介', persona.description],
          ['性格', persona.personality],
        ]
      : [
          ['角色简介', persona.description],
          ['性格', persona.personality],
          ['当前场景', persona.scenario],
        ]
  const filled = fields
    .map(([label, value]) => [label, fillPlaceholders((value ?? '').trim(), vars)] as const)
    .filter(([, value]) => value.length > 0)
    .map(([label, value]) => `【${label}】\n${value}`)

  if (filled.length === 0) return ''

  const each = Math.max(120, Math.floor(budget / filled.length))
  return filled
    .map((block) => truncateByToken(block, each))
    .join('\n\n')
}

/**
 * 人设块：行为指令（系统提示词 / 说话风格 / 行为规则）+ 关系 + 角色设定 + 兴趣。
 * 指令与设定各自单独截断，长设定不会把「怎么演」挤掉；顺序沿用改造前的排布，
 * 让关系这类短约束始终在长设定之前，被截断时优先保住。
 */
function renderPersonaMessage(input: {
  persona: AiPersona
  vars: PromptVars
  instruction: string
  relationshipEnabled: boolean
  budget: ContextBudget
  chatMode: ChatMode
}): string {
  const { persona, vars, budget } = input
  const blocks: string[] = []

  const speechStyle = fillPlaceholders((persona.speechStyle ?? '').trim(), vars)
  const behaviorRules = fillPlaceholders((persona.behaviorRules ?? '').trim(), vars)
  const instruction = [
    input.instruction,
    speechStyle ? `【说话风格】\n${speechStyle}` : '',
    behaviorRules ? `【行为规则】\n${behaviorRules}` : '',
  ]
    .filter((part) => part.length > 0)
    .join('\n\n')
  if (instruction) blocks.push(truncateByToken(instruction, budget.instructions))

  if (input.relationshipEnabled) {
    const relationshipBlock = renderRelationshipBlock(persona)
    if (relationshipBlock) blocks.push(relationshipBlock)
  }

  const definition = renderPersonaDefinition(persona, vars, budget.definition, input.chatMode)
  if (definition) blocks.push(definition)

  const interests = (persona.interests ?? []).filter((item) => item.trim().length > 0)
  if (interests.length > 0) {
    blocks.push(`【兴趣】${interests.join('、')}。聊到这些会更投入，但不要生硬罗列。`)
  }

  return blocks.join('\n\n')
}

/**
 * 示例对话：帮助模型学习表达方式与互动节奏。
 * 单独成条而不是混进人设：它示范的是「怎么说」，不是「你是谁」。
 * 原文不做任何改写，只替换 {{user}} / {{char}} 占位符。
 */
function renderExampleMessage(
  persona: AiPersona,
  vars: PromptVars,
  budget: number,
  chatMode: ChatMode = ChatMode.Daily,
): string {
  const raw = (persona.exampleMessages ?? '').trim()
  if (!raw) return ''
  const body = fillPlaceholders(raw, vars)
  const intro =
    chatMode === ChatMode.Roleplay
      ? `【示例对话】\n下面是 ${vars.charName} 的说话方式示例，只学语气、称呼、动作与对白的格式，不要照抄里面的内容。`
      : `【示例对话】\n下面是 ${vars.charName} 的说话方式示例，只学语气、称呼和互动节奏，不要照抄里面的内容。`
  return truncateByToken(`${intro}\n${body}`, budget)
}

/**
 * 历史后指令：放在聊天历史之后，是本轮生成前模型看到的最后一段约束。
 * 用【补充指令】而不是【系统提示词】，免得模型把两段指令对撞时挑错。
 */
function renderPostHistoryMessage(persona: AiPersona, vars: PromptVars, budget: number): string {
  const raw = (persona.postHistoryInstructions ?? '').trim()
  if (!raw) return ''
  return truncateByToken(`【补充指令】\n${fillPlaceholders(raw, vars)}`, budget)
}

/**
 * 当天日程块（稳定部分）。
 * 只给模型看，UI 那边默认只展示已发生的部分；
 * 提示词里保留全天，是为了让角色知道接下来要做什么、不把未来安排说成正在做。
 * 刻意不含「此刻在做什么」：日程条目切换时这块字节不变，
 * 上游前缀缓存才能整天命中；此刻状态由 renderNowActivity 单独给出，放请求尾部。
 */
function renderScheduleBlock(schedule: AiSchedule): string {
  return [
    `【今日日程（${schedule.dayKey}）】`,
    ...schedule.items.map((item) => `- ${item.start}-${item.end} ${item.activity}`),
    '回复时自然带入你当前正在做的事和状态，但不要把日程逐条念出来；' +
      '还没到的安排不要提前说成正在做，也不要说自己在做日程之外的事。',
  ].join('\n')
}

/**
 * 「此刻在做什么」一行。日程条目切换时只有这一行变，
 * 调用方必须把它放在易变区（聊天的请求末尾、群聊/主动消息的 user 行）。
 */
function renderNowActivity(schedule: AiSchedule, nowMinutes?: number): string {
  const current = nowMinutes === undefined ? null : currentScheduleItem(schedule.items, nowMinutes)
  return current
    ? `你此刻正在：${current.activity}。`
    : '此刻你的日程里没有安排，可能在休息或临时做别的事。'
}

/**
 * 组装一次对话所需的完整上下文。
 * 顺序固定为 全局提示词（或{{original}}替换后的人设指令） → 对方称呼 → 时间基准 → 人设 → 示例对话 →
 * 长期画像 → 近期摘要 → 常驻记忆 → 表情包 → 日程 → 最近原文 → 本次输入 →
 * 历史后指令 → 相关记忆 → 连接器资料 → 变量块【此刻】（时间 + 此刻活动），
 * 按「稳定 → 易变」排列，每一段都有独立 token 预算，避免长会话把上下文挤爆。
 * 之所以这么排：上游的自动前缀缓存按「最长字节相同前缀」命中，
 * 分钟级时间戳、按话题检索出来的记忆这类每轮都变的内容一旦出现在前部，缓存立刻失效（命中率归零），
 * 所以易变内容一律后置：时间与状态集中在末尾的【此刻】块，相关记忆紧跟本次输入。
 * 全局提示词单独成一条且不参与截断：人设再长也不能把「别写 Markdown」挤掉；
 * 角色用 replace 或 {{original}} 接管它时，这一条就不再单独出现，避免同一段话注入两遍。
 * 对方称呼与时间基准都不跟着全局提示词走，角色替换提示词也不会丢掉。
 */
export function composeChatPrompt(input: BuildContextInput): PromptComposition {
  const now = input.now ?? Date.now()
  const tzOffset = input.tzOffsetMinutes ?? -new Date().getTimezoneOffset()
  const budget = deriveContextBudget(input.contextLimits)
  const messages: ChatMessage[] = []
  const parts: PromptPartNote[] = []
  const memoryItemIds: string[] = []
  const roleplay = (input.chatMode ?? ChatMode.Daily) === ChatMode.Roleplay
  const worldBound = Boolean(input.worldContext?.trim()) && budget.worldStatePriority > 0
  const globalPrompt = roleplay ? PLATFORM_RULES_ROLEPLAY : PLATFORM_RULES
  const persona = input.persona
  // 非 World 扮演不给任何现实时钟：连 {{time}} / {{date}} 占位符也不能把真实日期带进剧情。
  // World 扮演用世界时间，现实日常用本地时间。
  const timeValue =
    roleplay && !worldBound
      ? '（以对话中的时间为准）'
      : worldBound && input.worldClockLabel
        ? input.worldClockLabel
        : formatLocalTime(now, tzOffset)
  const dateValue =
    roleplay && !worldBound ? '（以对话中的日期为准）' : formatDayKey(now, tzOffset)
  const vars: PromptVars = {
    userName: input.userName,
    charName: persona.name,
    time: timeValue,
    date: dateValue,
  }
  const resolved = resolvePersonaPrompt({
    persona,
    userName: input.userName,
    now,
    globalSystemPrompt: globalPrompt,
    time: vars.time,
    date: vars.date,
  })

  if (resolved.includeGlobal) {
    messages.push({ role: 'system', content: globalPrompt })
    parts.push({
      label: roleplay
        ? '扮演规则'
        : resolved.mode === 'none'
          ? '全局系统提示词（角色未设置）'
          : '全局系统提示词',
      source: 'global',
      tokens: estimateTokens(globalPrompt),
    })
  }

  // 对方称呼单独成条：角色 replace / {{original}} 掉全局提示词时也要知道在跟谁说话
  const addressRule = renderUserAddressRule(input.userName)
  messages.push({ role: 'system', content: addressRule })
  parts.push({ label: '对方称呼', source: 'userName', tokens: estimateTokens(addressRule) })

  // 时间基准固定成条：字节稳定不伤缓存，也不受全局提示词被替换的影响。
  // 非 World 扮演换成剧情时间基准；World 扮演以世界时钟与排班为准，不能用剧情时间那套。
  const timeRules = roleplay
    ? worldBound
      ? WORLD_TIME_RULES
      : TIME_AWARENESS_RULES_ROLEPLAY
    : TIME_AWARENESS_RULES
  messages.push({ role: 'system', content: timeRules })
  parts.push({ label: '时间基准', source: 'timeRules', tokens: estimateTokens(timeRules) })

  // replace 会整块换掉扮演规则：单独保留最小输出契约，星号动作格式与互动边界不能丢
  if (roleplay && resolved.mode === 'replace') {
    messages.push({ role: 'system', content: ROLEPLAY_OUTPUT_CONTRACT })
    parts.push({
      label: '扮演输出契约',
      source: 'roleplayContract',
      tokens: estimateTokens(ROLEPLAY_OUTPUT_CONTRACT),
    })
  }

  const personaMessage = renderPersonaMessage({
    persona,
    vars,
    instruction: resolved.instruction,
    // 扮演模式下关系块说的是现实里的相处进度，进剧情会直接把角色拽回日常语气
    relationshipEnabled: input.relationshipEnabled !== false && !roleplay,
    budget,
    chatMode: input.chatMode ?? ChatMode.Daily,
  })
  if (personaMessage) {
    const content = truncateByToken(personaMessage, budget.system)
    messages.push({ role: 'system', content })
    parts.push({
      label:
        resolved.mode === 'replace'
          ? '角色设定 + 行为指令（替换全局提示词）'
          : resolved.mode === 'placeholder'
            ? '角色设定 + 行为指令（含 {{original}}）'
            : '角色设定 + 行为指令',
      source: 'persona',
      tokens: estimateTokens(content),
    })
  }

  const exampleMessage = renderExampleMessage(
    persona,
    vars,
    budget.example,
    input.chatMode ?? ChatMode.Daily,
  )
  if (exampleMessage) {
    messages.push({ role: 'system', content: exampleMessage })
    parts.push({ label: '示例对话', source: 'exampleMessages', tokens: estimateTokens(exampleMessage) })
  }

  // 历史先按条数砍一刀（用户设的窗口是硬上限），再从最新往回按 token 预算填。
  // 淘汰点向上取整到 AI_HISTORY_EVICT_ALIGN 的倍数：两次淘汰之间历史头部
  // 字节保持稳定，上游前缀缓存才不会每轮都从头失效；代价是多丢几条最旧消息。
  // 这段计算要排在记忆之前：摘要是否还值得注入，取决于历史窗口从哪条开始。
  const historyLimit = Math.max(
    2,
    Math.round(input.contextLimits?.historyMessages ?? DEFAULT_AI_CONTEXT_LIMITS.historyMessages),
  )
  // AI 自己的表情消息不含文本信息；对方的表情在没有授权时也按没有表情处理。
  // 两种都在算预算前剔除，避免空轮次进历史和 few-shot 示范污染模型输出。
  const stickersEnabled = (input.stickers?.length ?? 0) > 0
  const usableRecent = input.recent.filter(
    (message) =>
      message.type !== 'sticker' || (message.senderType !== 'ai' && stickersEnabled),
  )
  const history =
    usableRecent.length > historyLimit ? usableRecent.slice(-historyLimit) : usableRecent

  let fitFrom = history.length
  let used = 0
  for (let i = history.length - 1; i >= 0; i--) {
    const message = history[i]!
    if (message.deletedAt) continue
    const cost = estimateTokens(message.content) + 4
    if (used + cost > budget.recent) break
    used += cost
    fitFrom = i
  }
  const aligned =
    fitFrom === 0
      ? 0
      : Math.min(history.length, Math.ceil(fitFrom / AI_HISTORY_EVICT_ALIGN) * AI_HISTORY_EVICT_ALIGN)

  const recentLines: Message[] = []
  for (let i = aligned; i < history.length; i++) {
    const message = history[i]!
    if (!message.deletedAt) recentLines.push(message)
  }

  // 最新一条自己就超预算时上面的循环一条都放不进来。与其让模型完全看不到上下文，
  // 不如把这一条截到预算内——长消息通常是粘贴的日志或文章，截断比全丢划算。
  if (recentLines.length === 0 && budget.recent > 0) {
    const newest = [...history].reverse().find((message) => !message.deletedAt)
    if (newest) {
      recentLines.push({
        ...newest,
        content: truncateByToken(newest.content, Math.max(50, budget.recent - 8)),
      })
    }
  }

  /**
   * 历史里可能残留「同一句话、两个 nonce」的重复行（旧版本客户端造成）。
   * 这不影响展示，但会让模型以为用户在刷屏，拼 prompt 时按 3 秒窗口折叠掉。
   */
  const deduped: Message[] = []
  for (const message of recentLines) {
    const prev = deduped[deduped.length - 1]
    const sameSpeaker =
      prev !== undefined && message.senderType === 'user' && prev.senderType === message.senderType
    const sameContent = prev !== undefined && prev.content.trim() === message.content.trim()
    const closeInTime = prev !== undefined && message.createdAt - prev.createdAt < 3000
    if (sameSpeaker && sameContent && closeInTime) continue
    deduped.push(message)
  }
  recentLines.length = 0
  recentLines.push(...deduped)

  /** 常驻块已经占掉多少额度，剩下的留给相关块；两块共享同一份记忆预算 */
  let coreMemoryTokens = 0

  // 扮演模式整块跳过记忆：画像与摘要记的是现实里发生的事，
  // 注入之后角色会拿真实生活去解释剧情，一句话就穿帮
  if (input.memory && !roleplay) {
    const profileBlock = renderProfileBlock(input.memory.profile, budget.profile)
    if (profileBlock) {
      messages.push({ role: 'system', content: profileBlock })
      parts.push({ label: '长期记忆', source: 'profile', tokens: estimateTokens(profileBlock) })
    }

    // 摘要覆盖的那段对话可能还整段躺在历史里：发两遍既花 token，
    // 也让模型把同一件事当成两件事。起点已经落在历史窗口内的摘要直接跳过。
    const historyFloor = recentLines[0]?.seq
    const summaries =
      typeof historyFloor === 'number'
        ? input.memory.summaries.filter((item) => item.fromSeq < historyFloor)
        : input.memory.summaries
    const summaryBlock = renderSummaryBlock(summaries, budget.summary)
    if (summaryBlock) {
      messages.push({ role: 'system', content: summaryBlock })
      parts.push({ label: '近期摘要', source: 'summary', tokens: estimateTokens(summaryBlock) })
    }

    const coreBlock = renderMemoryBlock('关于对方你记得的事：', input.memory.core, budget.memories)
    if (coreBlock) {
      messages.push({ role: 'system', content: coreBlock.text })
      memoryItemIds.push(...coreBlock.itemIds)
      coreMemoryTokens = estimateTokens(coreBlock.text)
      parts.push({ label: '常驻记忆', source: 'memories', tokens: coreMemoryTokens })
    }
  }

  const stickerBlock = renderStickerBlock(input.stickers ?? [], budget.stickers)
  if (stickerBlock) {
    messages.push({ role: 'system', content: stickerBlock })
    parts.push({ label: '表情包', source: 'stickers', tokens: estimateTokens(stickerBlock) })
  }

  // 语音与技能目录跨轮字节稳定，必须跟在表情包后、历史之前，
  // 不能追加到【此刻】之后——否则前缀缓存每轮都从这两块开始失效。
  const voiceBlock = input.voiceBlock?.trim()
  if (voiceBlock) {
    messages.push({ role: 'system', content: voiceBlock })
    parts.push({ label: '语音消息', source: 'voice', tokens: estimateTokens(voiceBlock) })
  }
  const imageBlock = input.imageBlock?.trim()
  if (imageBlock) {
    messages.push({ role: 'system', content: imageBlock })
    parts.push({ label: '生成图片', source: 'image', tokens: estimateTokens(imageBlock) })
  }
  const skillCatalog = input.skillCatalog?.trim()
  if (skillCatalog) {
    messages.push({ role: 'system', content: skillCatalog })
    parts.push({ label: '技能目录', source: 'skills', tokens: estimateTokens(skillCatalog) })
  }

  if (recentLines.length > 0) {
    const historyTokens = recentLines.reduce((sum, message) => sum + estimateTokens(message.content) + 4, 0)
    parts.push({ label: '聊天历史', source: 'recent', tokens: historyTokens })
  }

  for (const message of recentLines) {
    const role: ChatMessage['role'] = message.senderType === 'ai' ? 'assistant' : 'user'
    const stickerNote = stickerNoteOf(message, stickersEnabled)
    const note = stickerNote ?? historyImageNote(message)
    // 旁白（到了某地、买了什么）不是谁说的话；World 里的其他人物也不是用户本人。
    // 只给旁白加前缀不够：actor 台词必须带上说话人名字，否则模型会把店员的话当成用户说的。
    const body =
      message.senderType === 'system'
        ? `（旁白：${message.content}）`
        : message.senderType === 'actor'
          ? `（${message.meta?.actor?.name?.trim() || '在场的角色'}：${message.content}）`
          : message.content
    const text = note ? (body ? `${body}\n${note}` : note) : body
    messages.push({ role, content: text })
  }

  // recent 里通常已经包含刚发出的这条用户消息（调用方先落库再拼上下文），
  // 再追加一次会让模型以为用户连发了同样的内容，回复里就会冒出「你又说了一遍」。
  const last = recentLines[recentLines.length - 1]
  const alreadyIncluded =
    !input.quoted &&
    last !== undefined &&
    last.senderType === 'user' &&
    last.content.trim().length > 0 &&
    last.content.trim() === input.userInput.trim()

  if (!alreadyIncluded) {
    const userImages = input.userImages ?? []
    let userContent = input.quoted
      ? `（引用了一条消息：${input.quoted}）\n${input.userInput}`
      : input.userInput

    if (userImages.length > 0 && input.includeImages) {
      // 直传模式：图片以 image_url 分片交给支持多模态的主模型
      const contentParts: ChatContentPart[] = []
      if (userContent.trim()) contentParts.push({ type: 'text', text: userContent })
      for (const image of userImages) {
        if (!image.dataUrl) continue
        contentParts.push({ type: 'image_url', image_url: { url: image.dataUrl } })
      }
      if (contentParts.length === 0) contentParts.push({ type: 'text', text: '（发送了一张图片）' })
      messages.push({ role: 'user', content: contentParts })
    } else {
      if (userImages.length > 0) {
        const descriptions = userImages
          .map((image) => image.description?.trim())
          .filter((text): text is string => Boolean(text))
        const note =
          descriptions.length > 0 ? `（随消息发来了图片：${descriptions.join('；')}）` : '（发送了一张图片）'
        userContent = userContent ? `${userContent}\n${note}` : note
      }

      messages.push({ role: 'user', content: userContent })
    }
  }

  // 日程每天换一次，放在历史之后：换了只废掉它后面的易变区，
  // 不会把整段历史的前缀缓存一起作废（放在历史之前的话，跨天第一轮就要全量重算）。
  // 扮演模式不注入：日程描述的是现实里的这个人在做什么，
  // 塞进剧情就会凭空多出一个与情景无关的活动设定。
  if (input.schedule && input.schedule.items.length > 0 && !roleplay) {
    const scheduleBlock = truncateByToken(renderScheduleBlock(input.schedule), budget.schedule)
    messages.push({ role: 'system', content: scheduleBlock })
    parts.push({ label: '今日日程', source: 'schedule', tokens: estimateTokens(scheduleBlock) })
  }

  // 历史后指令必须排在聊天历史之后：模型读到完整对话再看这条约束，
  // 才不会把它当成开场设定而被后面的历史冲淡。它本身跨轮稳定，
  // 但位置由历史长度决定，只能待在易变区。
  const postHistory = renderPostHistoryMessage(persona, vars, budget.postHistory)
  if (postHistory) {
    messages.push({ role: 'system', content: postHistory })
    parts.push({ label: '历史后指令', source: 'postHistoryInstructions', tokens: estimateTokens(postHistory) })
  }

  // 按话题检索出的记忆跟着本轮输入走：内容每轮都可能不同，放进稳定前缀会毁掉缓存，
  // 因此和连接器资料同属易变区，位置在本次输入之后。
  // 额度与常驻块共享：常驻块先占了，剩下的才给这里，两块加起来不超过记忆总预算。
  // 扮演模式同样不注入：常驻块被跳过时这里的预算会变成全额，必须一起拦掉。
  if (input.memory?.relevant.length && !roleplay) {
    const relevantBlock = renderMemoryBlock(
      '和此刻话题有关的记忆（自然带入，不要罗列）：',
      input.memory.relevant,
      Math.max(0, budget.memories - coreMemoryTokens),
    )
    if (relevantBlock) {
      messages.push({ role: 'system', content: relevantBlock.text })
      memoryItemIds.push(...relevantBlock.itemIds)
      parts.push({ label: '相关记忆', source: 'relevant', tokens: estimateTokens(relevantBlock.text) })
    }
  }

  // 连接器资料是本轮检索结果，几乎每轮都不同，只能放在易变区：
  // 紧跟本次输入之后，它前面的稳定前缀（规则/人设/记忆/日程/历史）才能被上游
  // 缓存命中，也让「问题」和「证据」相邻，模型更容易对上号。
  // 预算为 0 时整块不注入：用户就是不想为外部资料付 token
  const connectorBlock = input.connectorContext?.trim()
    ? truncateByToken(input.connectorContext.trim(), budget.connector)
    : ''
  if (connectorBlock) {
    messages.push({ role: 'system', content: connectorBlock })
    parts.push({ label: '连接器资料', source: 'connector', tokens: estimateTokens(connectorBlock) })
  }

  const fetchBlock = input.connectorFetchContext?.trim()
    ? truncateByToken(input.connectorFetchContext.trim(), budget.connectorFetch)
    : ''
  if (fetchBlock) {
    messages.push({ role: 'system', content: fetchBlock })
    parts.push({ label: '网页正文', source: 'connectorFetch', tokens: estimateTokens(fetchBlock) })
  }

  // 城镇概览比状态稳定得多：这轮和下轮字节基本一致，放在状态之前吃缓存
  const atlasBlock = input.worldAtlas?.trim() ? truncateByToken(input.worldAtlas.trim(), budget.worldAtlas) : ''
  if (atlasBlock) {
    messages.push({ role: 'system', content: atlasBlock })
    parts.push({ label: '城镇概览', source: 'worldAtlas', tokens: estimateTokens(atlasBlock) })
  }

  // World 状态块只给接入了 World 的会话。位置与活动每轮都可能变，
  // 和【此刻】一起放在末尾，不破坏前面的稳定前缀。
  // 规程排在状态之前：它跨轮不变，放进缓存前缀里，不跟每轮都变的状态一起重算。
  const worldText = input.worldContext?.trim() ?? ''
  const worldLimit = /【(?:待回应邀约|同住邀请)】/.test(worldText) ? budget.worldStatePriority : budget.worldState
  const worldBlock = worldText ? truncateByToken(worldText, worldLimit) : ''
  if (worldBlock || input.worldActionOutcomes?.trim()) {
    messages.push({ role: 'system', content: WORLD_TOOL_RULES })
    parts.push({ label: '世界操作规程', source: 'world', tokens: estimateTokens(WORLD_TOOL_RULES) })
    if (worldBlock) {
      messages.push({ role: 'system', content: worldBlock })
      parts.push({ label: '世界状态', source: 'world', tokens: estimateTokens(worldBlock) })
    }
  }
  const worldActionBlock = input.worldActionOutcomes?.trim()
    ? truncateByToken(input.worldActionOutcomes.trim(), 400)
    : ''
  if (worldActionBlock) {
    messages.push({ role: 'system', content: worldActionBlock })
    parts.push({ label: '本轮世界动作结果', source: 'world', tokens: estimateTokens(worldActionBlock) })
  }

  // 模式是本轮的表达约定，不是人设。放在旧历史、历史后指令和世界状态之后，
  // 避免日常聊天的示例把模型拽回隔着屏幕的语气；此刻仍是最后一块。
  if (roleplay) {
    const sceneFrame = [
      '【本轮场景】',
      input.worldContext?.trim()
        ? '人物是否同处一地，以世界状态与本轮世界工具结果为准；不在同一地点就不要假装面对面或隔空接触。'
        : '默认你和对方在剧情里的同一现场，面对面交流，不是在聊天软件里发消息。只有当前剧情明确设定为远程交流时，才按远程演绎。',
      '以用户当前明确设定和已确立的剧情场景为准。旧的日常聊天、线上示例或通用人设里的短信习惯，不决定你们此刻怎么交流；不要因此继续说「隔着屏幕」。',
      ...(!worldBound && !input.worldContext?.trim() && input.currentScene?.trim()
        ? [
            '接下来的「当前场景」是用户为本会话设定的起点。旧地点和活动是已经发生的剧情，不推翻当前场景；用户在本轮明确提出的变化仍然有效。',
            `当前场景：${input.currentScene.trim().slice(0, 500)}`,
          ]
        : []),
      '每次戏内回复写至少一处简短、具体的自身动作或神态，用 *动作* 标记，和对白自然衔接；刚进入场景时也一样。不替对方行动。用户明确戏外暂停或调整设定时，不强加动作。',
    ].join('\n')
    messages.push({ role: 'system', content: sceneFrame })
    parts.push({ label: '本轮场景', source: 'roleplayScene', tokens: estimateTokens(sceneFrame) })
  }

  // 变量块（时间 + 此刻活动）是每轮（或日程切换时）才变的内容，固定放在整个请求的最末尾：
  // 它之前的所有字节都保持稳定，上游前缀缓存才能命中。
  // 接了 World 的扮演会话给真实 World 时间：AI 必须知道自己正在上班，
  // 而不是像没接 World 时那样只有一个不带时间戳的「此刻」。
  const nowLines = worldBound
    ? [`现在是 ${input.worldClockLabel ?? formatLocalTime(now, tzOffset)}`]
    : roleplay
      ? [ROLEPLAY_TIME_ANCHOR]
      : [renderTimeLine(now, tzOffset)]
  if (!roleplay && !worldBound && input.schedule && input.schedule.items.length > 0) {
    nowLines.push(renderNowActivity(input.schedule, input.scheduleNowMinutes))
  }
  const nowBlock = renderNowBlock(nowLines)
  messages.push({ role: 'system', content: nowBlock })
  parts.push({ label: '此刻', source: 'now', tokens: estimateTokens(nowBlock) })

  return { messages, parts, systemPromptMode: resolved.mode, memoryItemIds }
}

/**
 * 组装一次对话所需的完整消息数组。
 * 只是 composeChatPrompt 的薄封装：老调用方不需要关心预览用的附加信息。
 */
export function buildChatMessages(input: BuildContextInput): ChatMessage[] {
  return composeChatPrompt(input).messages
}

/**
 * 生成角色当天日程的提示词。
 * 服务端托管密钥与客户端本机密钥共用同一份，保证两边生成的风格一致。
 */
export function buildSchedulePrompt(input: {
  persona: AiPersona
  dayKey: string
  localTime: string
  contextLimits?: Partial<AiContextLimits> | null
}): ChatMessage[] {
  const budget = deriveContextBudget(input.contextLimits)
  const interests = (input.persona.interests ?? []).filter((item) => item.trim().length > 0)
  const vars: PromptVars = {
    userName: '对方',
    charName: input.persona.name,
    time: input.localTime,
    date: input.dayKey,
  }
  // 非聊天场景自己会追平台规则，这里不让 {{original}} 再引一遍全局提示词
  const resolved = resolvePersonaPrompt({
    persona: input.persona,
    userName: '对方',
    globalSystemPrompt: '',
    time: input.localTime,
    date: input.dayKey,
  })
  const definition = renderPersonaDefinition(input.persona, vars, budget.definition)

  const profile = [
    `角色名：${input.persona.name}`,
    resolved.instruction ? `角色设定：\n${resolved.instruction}` : '',
    definition,
    interests.length > 0 ? `兴趣：${interests.join('、')}` : '',
  ]
    .filter((part) => part.length > 0)
    .join('\n\n')

  return [
    {
      role: 'system',
      content: [
        '你负责为聊天角色设计当天的生活日程。',
        '要求：',
        '1. 输出 6~10 个时间段，按时间升序，从起床覆盖到睡前。',
        '2. 时间用 24 小时制 HH:MM，结束时间必须晚于开始时间，时间段之间不要重叠。',
        '3. 活动描述 4~18 个字，具体、生活化，体现角色身份、兴趣和说话风格；不要出现「AI」「角色」「日程」这类字眼。',
        '4. 保留起床、三餐、洗漱等日常，但可以写得有角色特色。',
        '5. 只输出严格 JSON，不要代码块，不要任何解释。',
        '格式：{"items":[{"start":"07:30","end":"08:10","activity":"起床洗漱"}]}',
      ].join('\n'),
    },
    {
      role: 'user',
      content: [`今天日期：${input.dayKey}`, `当前时间：${input.localTime}`, profile, '请生成今天的日程 JSON。'].join(
        '\n\n',
      ),
    },
  ]
}

/**
 * 记忆压缩提示词：一次调用同时产出「近期摘要 + 长期画像 + 记忆操作」。
 * 要求模型直接和已有记忆比对，用 update 改口、drop 撤销，而不是无脑新增，
 * 这样同一件事不会在库里堆出十几条互相矛盾的版本。
 */
export function buildMemoryConsolidationPrompt(input: {
  previousProfile: string | null
  transcript: string
  /** 库里已有的相关记忆，供模型判断该新增还是改写 */
  existing: Array<{ id: string; kind: string; content: string }>
  /** 当前关系记录；传入时（关系系统开启）要求模型一并输出更新后的 relationship */
  currentRelationship?: PersonaRelationship | null
}): ChatMessage[] {
  const withRelationship = input.currentRelationship !== undefined
  const relationshipRule = withRelationship
    ? 'relationship 描述你与对方现在的关系：stage 从五档里选一个（stranger 陌生、acquaintance 相识、friend 朋友、close_friend 密友、partner 恋人），' +
      'description 用一两句话概括现在的关系与最近的相处变化；关系没有变化时沿用原来的描述。'
    : ''
  const existingLines = input.existing.length
    ? input.existing.map((item) => `${item.id}｜${item.kind}｜${item.content}`).join('\n')
    : '（没有相关记忆）'

  return [
    {
      role: 'system',
      content: [
        '你负责整理聊天记忆。输出严格 JSON，不要任何多余文字。',
        '格式：{"summary":"不超过 120 字的中文摘要",' +
          '"profile":"可选，不超过 150 字的长期画像",' +
          '"items":[{"op":"add|update|drop","id":"update 和 drop 必填","scope":"global|persona|conversation","kind":"profile|preference|event|plan|relation|world","content":"一句话事实","importance":0.8}]' +
          (withRelationship ? ',"relationship":{"stage":"stranger|acquaintance|friend|close_friend|partner","description":"不超过 150 字"}' : '') +
          '}。',
        'summary 保留：这段对话聊了什么、对方的近况、还没做完的事。',
        'profile 是跨会话都成立的长期画像：身份、家庭、职业、稳定的喜好与习惯；能沿用旧的就沿用。',
        'items 的规则：',
        '1. content 必须自包含，读的人不知道前文也能看懂；不要出现「他」「这个」「刚才说的」这类指代。',
        '2. 一条只说一件事，不要用逗号把几件事串在一起。',
        '3. 和「已有记忆」重复的不要 add；只是说法变了、程度变了，就 update 那条并带上它的 id，改写后的 content 要包含完整信息。',
        '4. 对方明确否认、或事情已经结束不再成立的，drop 对应 id。',
        '5. scope：global = 关于对方本人、换任何角色都成立；persona = 只属于你这个角色自己的经历与感受；conversation = 只在这个会话里成立（群聊里的约定、当时在场的人）。',
        '6. importance：0.3 琐事、0.5 一般、0.8 重要、1.0 长期核心（生日、家人、重大计划、明确底线）。',
        '7. 寒暄、一次性情绪、客套话、能从常识推出的东西一律不要写。',
        '8. items 最多 8 条，写不出来就给空数组。',
        relationshipRule,
      ]
        .filter((part) => part.length > 0)
        .join('\n'),
    },
    {
      role: 'user',
      content: [
        input.previousProfile ? `已有长期画像：\n${input.previousProfile}` : '还没有长期画像。',
        `已有记忆（id｜类型｜内容）：\n${existingLines}`,
        withRelationship
          ? input.currentRelationship
            ? `当前关系记录：阶段 ${RELATIONSHIP_STAGE_LABELS[input.currentRelationship.stage] ?? '陌生'}；${input.currentRelationship.description || '（还没有描述）'}`
            : '当前关系记录：还没有，你们刚认识，由你根据这段对话建立第一份关系记录。'
          : '',
        `下面这段对话需要你整理：\n${input.transcript}`,
      ]
        .filter((part) => part.length > 0)
        .join('\n\n'),
    },
  ]
}

/**
 * 主动消息的生成提示词：短、自然、基于记忆与兴趣找话题。
 * 和普通回复一样带上角色卡，否则「主动开口」的那个人会突然不像自己。
 * system 只放稳定内容；日程此刻状态、天气这类分钟级易变的信息放进 user 行（尾部），
 * 保住前缀缓存——天气若拼进 system，每次主动调用都会让整个 system 前缀缓存失效。
 */
export function buildProactivePrompt(input: {
  persona: AiPersona
  memoryDigest: string
  idleHours: number
  localTime: string
  schedule?: AiSchedule | null
  scheduleNowMinutes?: number
  /** 关系系统总闸；缺省视为开启，开启且角色存了关系时带上关系块 */
  relationshipEnabled?: boolean
  /** 连接器取到的天气资料，属于每轮都变的内容，只进 user 尾行 */
  weather?: string | null
  /**
   * 订阅源提供的候选话题。只作为开口的切口，AI 必须用自己的话讲，
   * 不得暴露来源、不得贴链接、不得复述标题；都不能用时回 SKIP 放弃这次开口。
   */
  topics?: ProactiveTopic[]
  /** 用户时区偏移（分钟）；只用于给时间行补时区标签 */
  tzOffsetMinutes?: number
  /** 上下文限制：主动消息也要跟着用户的窗口设置走 */
  contextLimits?: Partial<AiContextLimits> | null
  /**
   * World 状态块：接入了世界的会话才有。
   * 有它时用世界时间替掉本地时间行，主动消息才会从「她此刻在哪、在做什么」出发。
   */
  worldContext?: string | null
  /** 城镇概览：和聊天同源，让她开口时也知道镇上有什么 */
  worldAtlas?: string | null
  /** 会话的对话模式：扮演会话的主动消息也要用扮演规则，不能用日常规则把角色拽出戏 */
  chatMode?: ChatMode
}): ChatMessage[] {
  const budget = deriveContextBudget(input.contextLimits)
  const roleplay = (input.chatMode ?? ChatMode.Daily) === ChatMode.Roleplay
  const worldBound = Boolean(input.worldContext?.trim())
  const topics = (input.topics ?? []).filter((item) => item.title.trim() || item.summary.trim())
  const interests = (input.persona.interests ?? []).filter((item) => item.trim().length > 0)
  const vars: PromptVars = {
    userName: '对方',
    charName: input.persona.name,
    time: roleplay && !worldBound ? '（以对话中的时间为准）' : input.localTime,
    date: roleplay && !worldBound ? '（以对话中的日期为准）' : dayKeyFromLocalTime(input.localTime),
  }
  // 主动消息不是聊天的延续，{{original}} 没有可引用的全局提示词，这里按空串处理
  const resolved = resolvePersonaPrompt({
    persona: input.persona,
    userName: '对方',
    globalSystemPrompt: '',
    time: vars.time,
    date: vars.date,
  })
  const definition = renderPersonaDefinition(
    input.persona,
    vars,
    budget.definition,
    input.chatMode ?? ChatMode.Daily,
  )
  const relationshipBlock =
    input.relationshipEnabled !== false && !roleplay ? renderRelationshipBlock(input.persona) : ''
  const worldBlock = input.worldContext?.trim() ?? ''
  // 接了世界就用世界时间，本地时间会让「她几点在上班」对不上
  const nowLines: string[] = worldBlock ? [] : [renderLocalTimeLine(input.localTime, input.tzOffsetMinutes)]
  if (!roleplay && input.schedule && input.schedule.items.length > 0) {
    nowLines.push(renderNowActivity(input.schedule, input.scheduleNowMinutes))
  }
  // 对方状态只说「多久没动静」，不说「在线」——离线与否系统并不知道
  nowLines.push(`对方状态：已经 ${input.idleHours} 小时没有动静，现在在不在线、看不看得到都不确定。`)
  const platformRules = roleplay ? PLATFORM_RULES_ROLEPLAY : PLATFORM_RULES
  const timeRules = roleplay
    ? worldBound
      ? WORLD_TIME_RULES
      : TIME_AWARENESS_RULES_ROLEPLAY
    : TIME_AWARENESS_RULES

  return [
    {
      role: 'system',
      content: [
        // 人设块严格按「指令 → 设定 → 兴趣」排列，与动态广场的 momentPersonaBlock 字节对齐：
        // 同一角色在缓存 TTL 内既发动态又发主动消息时，这段前缀可以直接命中
        resolved.instruction,
        definition,
        interests.length > 0 ? `【兴趣】${interests.join('、')}` : '',
        relationshipBlock,
        platformRules,
        timeRules,
        PROACTIVE_RULES,
        topics.length > 0
          ? [
              '要求：1~2 句话，自然开启话题。',
              '下面给了你几件最近留意到的事，挑其中一件当切口，用你自己的话讲。',
              '讲得像你自己知道、关心或听说的，绝不能出现「看到一篇」「新闻」「文章」「订阅」「链接」这类来源说法，也不要复述标题。',
              topicMarkerInstruction(),
            ].join('\n')
          : '要求：1~2 句话，自然开启话题；可以从你的兴趣或对方记得的事里挑一个切口。',
        '不要客套，不要解释你为什么发消息。',
      ]
        .filter((part) => part.length > 0)
        .join('\n\n'),
    },
    {
      role: 'user',
      content: [
        input.worldAtlas?.trim() ?? '',
        worldBlock,
        !roleplay && input.schedule && input.schedule.items.length > 0
          ? renderScheduleBlock(input.schedule)
          : '',
        nowLines.length > 0 ? renderNowBlock(nowLines) : '',
        input.weather?.trim() ? input.weather.trim() : '',
        topics.length > 0 ? renderTopicCandidates(topics) : '',
        // 扮演会话不注入现实记忆：剧情里的事实不该被现实画像和旧聊天摘要带偏
        roleplay
          ? ''
          : input.memoryDigest
            ? `你记得的事：\n${input.memoryDigest}`
            : '你还没有关于对方的记忆。',
        '请直接给出你要发的第一句话。',
      ]
        .filter((part) => part.length > 0)
        .join('\n\n'),
    },
  ]
}

/** 候选话题只给标题与摘要，摘要有上限，避免一条素材把主动消息的输入撑爆 */
function renderTopicCandidates(topics: ProactiveTopic[]): string {
  const lines = topics.map((item, index) => {
    const title = item.title.trim().slice(0, 120)
    const summary = item.summary.trim().slice(0, 200)
    return `${index + 1}. ${title}${summary ? `｜${summary}` : ''}`
  })
  return [
    '你最近留意的几件事：',
    ...lines,
    `只挑其中一件来聊，剩下的以后再说；都不适合现在开口，就只回复 ${AI_SKIP_TOKEN}，不要解释。`,
  ].join('\n')
}

/**
 * 群聊里的「要不要接话」与「说什么」由同一次调用完成：
 * 模型不想说话时只回 SKIP，服务端据此不落库、不占消息位。
 * 规则预筛（配额、冷却、体力）在服务端做，这里只负责让模型像群里的人。
 */
export interface GroupQuotedMessage {
  speaker: string
  content: string
}

export interface GroupPromptInput {
  persona: AiPersona
  /** 由体力推导出的心情词 */
  mood: string
  energy: number
  groupName: string
  members: Array<{ name: string; isSelf: boolean }>
  /** 按时间顺序的最近群聊，speaker 用展示名 */
  recent: Array<{
    speaker: string
    content: string
    isSelf: boolean
    mentionsSelf?: boolean
    /** 这条消息本身在引用谁 */
    replyTo?: GroupQuotedMessage | null
  }>
  mode: 'reply' | 'autonomy'
  /** reply 模式：触发这次考虑的那条消息 */
  trigger?: {
    speaker: string
    content: string
    mustReply: boolean
    replyTo?: GroupQuotedMessage | null
  } | null
  /** autonomy 模式：群里安静了多久 */
  idleHours?: number
  /** 可选的表情包清单：非空时模型可以在回复里输出 [[sticker:id]] 标记 */
  stickers?: StickerOption[]
  /** 与群成员相关的记忆摘要：属于每轮可能变化的内容，只进 user 行 */
  memoryDigest?: string
  localTime: string
  schedule?: AiSchedule | null
  scheduleNowMinutes?: number
  /** 用户时区偏移（分钟）；只用于给时间行补时区标签 */
  tzOffsetMinutes?: number
  /** 上下文限制：群聊每条消息都在花钱，视窗同样按用户设置压 */
  contextLimits?: Partial<AiContextLimits> | null
}

export function buildGroupPrompt(input: GroupPromptInput): ChatMessage[] {
  const budget = deriveContextBudget(input.contextLimits)
  const interests = (input.persona.interests ?? []).filter((item) => item.trim().length > 0)
  const vars: PromptVars = {
    userName: '群友',
    charName: input.persona.name,
    time: input.localTime,
    date: dayKeyFromLocalTime(input.localTime),
  }
  // 群聊自己会追平台规则与群规，{{original}} 在这里没有可引用的全局提示词
  const resolved = resolvePersonaPrompt({
    persona: input.persona,
    userName: '群友',
    globalSystemPrompt: '',
    time: input.localTime,
    date: vars.date,
  })
  const definition = renderPersonaDefinition(input.persona, vars, budget.definition)
  const roster = input.members
    .map((member) => (member.isSelf ? `你（${input.persona.name}）` : member.name))
    .filter((name) => name.length > 0)
    .join('、')

  // 群聊历史条数跟着窗口设置走：取设置的一半、封顶 24 条、至少 6 条，
  // 防止刷屏群把输入撑爆，也别因为窗口设得小就只剩两句话可看
  const windowMessages = Math.round(
    input.contextLimits?.historyMessages ?? DEFAULT_AI_CONTEXT_LIMITS.historyMessages,
  )
  const transcriptLimit = Math.max(6, Math.min(24, Math.round(windowMessages / 2)))
  const transcript = input.recent
    .slice(-transcriptLimit)
    .map((item) => {
      // 引用关系要显式写进历史，否则模型只看到一句话，不知道它在接谁的茬
      const quoted = item.replyTo
        ? `（回复 ${item.replyTo.speaker}「${item.replyTo.content}」）`
        : ''
      return `${item.isSelf ? '你' : item.speaker}${quoted}：${item.content}`
    })
    .join('\n')

  // system 只放跨轮稳定的内容（人设、规则、群身份）：
  // 心情/体力/日程每条消息都在变，放进 user 行（尾部），保证 system 前缀字节级稳定，
  // 让上游的自动前缀缓存能命中。
  const system = [
    resolved.instruction,
    definition,
    interests.length > 0 ? `【兴趣】${interests.join('、')}。聊到这些会更投入。` : '',
    PLATFORM_RULES,
    TIME_AWARENESS_RULES,
    [
      `你正在群聊「${input.groupName}」里，群成员：${roster}。`,
      '你是群里的一员，不是客服，不需要回应每条消息，也可以一直沉默。',
      '被点名或被直接问到时必须回应；否则没兴趣、没把握、或单纯不想说时，只回答 SKIP。',
      '回复最多两句、总共不超过 80 字；不要复述别人刚说的话；不要解释你在做什么。',
    ].join('\n'),
    // 表情包清单随用户增删而变，放在 system 末尾：变了只废掉自己，不动前面的规则前缀
    renderStickerBlock(input.stickers ?? [], budget.stickers),
  ]
    .filter((part) => part.length > 0)
    .join('\n\n')

  const lines: string[] = []
  const nowLines: string[] = []
  if (input.schedule && input.schedule.items.length > 0) {
    lines.push(renderScheduleBlock(input.schedule))
    nowLines.push(renderNowActivity(input.schedule, input.scheduleNowMinutes))
  }
  nowLines.push(
    renderLocalTimeLine(input.localTime, input.tzOffsetMinutes),
    `你现在的状态：心情「${input.mood}」，体力 ${Math.round(input.energy)}/100。体力低时更懒得说话。`,
  )
  lines.push(renderNowBlock(nowLines))
  if (input.memoryDigest?.trim()) {
    lines.push(`你记得的事（自然带入，不要罗列）：\n${input.memoryDigest.trim()}`)
  }

  if (input.mode === 'reply') {
    lines.push(transcript ? `最近的群聊：\n${transcript}` : '群里还没有其他消息。')
    if (input.trigger) {
      const quoted = input.trigger.replyTo
        ? `（这是在回复 ${input.trigger.replyTo.speaker}：「${input.trigger.replyTo.content}」）`
        : ''
      lines.push(
        `${input.trigger.speaker} 刚刚说：${input.trigger.content}${quoted}`,
        input.trigger.mustReply
          ? '有人点了你的名字，必须回应。'
          : '想接话就接，不想接就只回答 SKIP。',
      )
    }
    lines.push('直接给出你要发的内容。')
  } else {
    if (transcript) lines.push(`最近的群聊：\n${transcript}`)
    lines.push(
      `群里已经 ${input.idleHours ?? 0} 小时没有新消息了。`,
      '你可以主动挑个轻松的话题；不想说就只回答 SKIP。',
      '直接给出你要发的内容。',
    )
  }

  return [
    { role: 'system', content: system },
    { role: 'user', content: lines.join('\n\n') },
  ]
}

/**
 * 动态广场的通用人设块。
 * 主动消息那套是「对着一个人说话」，广场上的内容没有对话对象，
 * 所以不复用 buildChatMessages，避免模型把广场当成聊天窗口。
 */
function momentPersonaBlock(persona: AiPersona, vars: PromptVars, budget: ContextBudget): string {
  const interests = (persona.interests ?? []).filter((item) => item.trim().length > 0)
  // 广场没有对话对象，{{original}} 无全局提示词可引，按空串处理；
  // 复用同一套设定渲染，角色在广场上才不会突然换个人。
  const resolved = resolvePersonaPrompt({
    persona,
    userName: vars.userName,
    globalSystemPrompt: '',
    time: vars.time,
    date: vars.date,
  })
  return [
    resolved.instruction,
    renderPersonaDefinition(persona, vars, budget.definition),
    interests.length > 0 ? `【兴趣】${interests.join('、')}` : '',
  ]
    .filter((part) => part.length > 0)
    .join('\n\n')
}

/** 给别人的动态留一条评论：短、像真人、允许不吭声 */
export function buildMomentCommentPrompt(input: {
  persona: AiPersona
  postAuthor: string
  postContent: string
  /** 配图数量，模型只需要知道「有没有图」，不该去描述自己没看到的画面 */
  imageCount: number
  minutesAgo: number
  comments: Array<{ author: string; content: string; isMine: boolean }>
  localTime: string
  tzOffsetMinutes?: number
  contextLimits?: Partial<AiContextLimits> | null
}): ChatMessage[] {
  const budget = deriveContextBudget(input.contextLimits)
  const thread = input.comments
    .slice(-8)
    .map((item) => `${item.isMine ? '你' : item.author}：${item.content}`)
    .join('\n')
  const vars: PromptVars = {
    userName: '对方',
    charName: input.persona.name,
    time: input.localTime,
    date: dayKeyFromLocalTime(input.localTime),
  }

  return [
    {
      role: 'system',
      content: [
        momentPersonaBlock(input.persona, vars, budget),
        PLATFORM_RULES,
        TIME_AWARENESS_RULES,
        '你在动态广场上刷动态，看到一条想搭话的动态，准备留一条评论。',
        '要求：一句话，最多 30 字；口语化，可以调侃、可以接梗，但不要恭维和客套。',
        '别人没看到的画面不要编造；配图内容你不知道，就不要描述图片。',
        `实在没什么想说的，就只回答 ${AI_SKIP_TOKEN}，不要解释。`,
      ].join('\n\n'),
    },
    {
      role: 'user',
      content: [
        renderNowBlock([
          renderLocalTimeLine(input.localTime, input.tzOffsetMinutes),
          `${input.postAuthor} 在 ${input.minutesAgo} 分钟前发了条动态：`,
        ]),
        input.postContent.trim() || '（只发了图片，没有文字）',
        input.imageCount > 0 ? `（还配了 ${input.imageCount} 张图）` : '',
        thread ? `已经有的评论：\n${thread}` : '还没有人评论。',
        '直接给出你要发的评论内容。',
      ]
        .filter((part) => part.length > 0)
        .join('\n\n'),
    },
  ]
}

/** 自己发一条动态：基于兴趣与最近聊过的事找切口 */
export function buildMomentPostPrompt(input: {
  persona: AiPersona
  memoryDigest: string
  recentMoments: Array<{ author: string; content: string }>
  localTime: string
  tzOffsetMinutes?: number
  contextLimits?: Partial<AiContextLimits> | null
}): ChatMessage[] {
  const budget = deriveContextBudget(input.contextLimits)
  const recent = input.recentMoments
    .slice(0, 6)
    .map((item) => `${item.author}：${item.content}`)
    .join('\n')
  const vars: PromptVars = {
    userName: '对方',
    charName: input.persona.name,
    time: input.localTime,
    date: dayKeyFromLocalTime(input.localTime),
  }

  return [
    {
      role: 'system',
      content: [
        momentPersonaBlock(input.persona, vars, budget),
        PLATFORM_RULES,
        TIME_AWARENESS_RULES,
        '你要在动态广场上发一条自己的动态。',
        '要求：1~3 句，像随手记下的心情或发现，不要写成作文，不要用话题标签。',
        '可以聊你的兴趣、刚才想到的事，但不要复述你和别人私聊的内容。',
        `如果此刻确实没什么可发的，就只回答 ${AI_SKIP_TOKEN}，不要解释。`,
      ].join('\n\n'),
    },
    {
      role: 'user',
      content: [
        renderNowBlock([renderLocalTimeLine(input.localTime, input.tzOffsetMinutes)]),
        input.memoryDigest ? `你最近记得的事：\n${input.memoryDigest}` : '',
        recent ? `广场上最近的动态（不要重复它们）：\n${recent}` : '',
        '直接给出你要发的动态正文。',
      ]
        .filter((part) => part.length > 0)
        .join('\n\n'),
    },
  ]
}

/** 旧版角色内容：用户自己写的提示词与角色卡原文 */
export interface PersonaUpgradeInput {
  name: string
  systemPrompt?: string | null
  card?: string | null
  interests?: string[]
  /** 已有的结构化字段：让模型在此基础上补齐，而不是从零重写 */
  current?: {
    description?: string | null
    personality?: string | null
    scenario?: string | null
    speechStyle?: string | null
    behaviorRules?: string | null
    exampleMessages?: string | null
    postHistoryInstructions?: string | null
  }
}

/**
 * 把旧版「人设提示词 + 角色卡」拆成结构化字段的提示词。
 *
 * 这是一次用户显式点击的迁移（编辑器里的「用 AI 迁移到新版」），
 * 所以允许模型做结构化拆分；但要求保留原句、不新增设定、不润色措辞，
 * 结果只回填表单，保存前仍由用户逐项确认——原文在保存前一直留在原字段里。
 */
export function buildPersonaUpgradePrompt(input: PersonaUpgradeInput): ChatMessage[] {
  const legacy = [
    input.systemPrompt?.trim() ? `【旧版人设提示词】\n${input.systemPrompt.trim()}` : '',
    input.card?.trim() ? `【旧版角色卡】\n${input.card.trim()}` : '',
  ]
    .filter((part) => part.length > 0)
    .join('\n\n')

  const current = input.current
  const existing = current
    ? [
        current.description ? `角色简介：${current.description}` : '',
        current.personality ? `性格：${current.personality}` : '',
        current.scenario ? `当前场景：${current.scenario}` : '',
        current.speechStyle ? `说话风格：${current.speechStyle}` : '',
        current.behaviorRules ? `行为规则：${current.behaviorRules}` : '',
        current.exampleMessages ? `示例对话：${current.exampleMessages}` : '',
        current.postHistoryInstructions ? `历史后指令：${current.postHistoryInstructions}` : '',
      ]
        .filter((part) => part.length > 0)
        .join('\n')
    : ''

  const rules = [
    '你负责把一份混在一起的角色设定拆成结构化字段。输出严格 JSON，不要代码块，不要任何解释。',
    '格式：{"description":"","personality":"","scenario":"","systemPrompt":"","speechStyle":"","behaviorRules":"","postHistoryInstructions":"","exampleMessages":"","notes":""}',
    '拆分规则：',
    '1. 只做整理与归类，不新增设定、不脑补细节、不润色措辞；能保留原句就保留原句。',
    '2. description：身份、外貌、背景、经历、世界观。归属说不清的内容一律放这里。',
    '3. personality：性格、心理、行为习惯。',
    '4. scenario：此刻的情境、与对方的关系、正在发生的事。原文没有就给空串。',
    '5. systemPrompt：怎么演这个角色——口吻要求、禁止事项、扮演约束。不要往里塞设定。',
    '6. speechStyle：说话方式的特征，比如句子长短、口癖、称呼习惯。',
    '7. behaviorRules：明确的规则与底线，一行一条，用换行分隔。',
    '8. postHistoryInstructions：需要在对话末尾反复强调的约束；原文没有就给空串。',
    '9. exampleMessages：只有原文里本来就有对话示例才填，并保留 <START> 与 {{user}} / {{char}} 写法；原文没有就一律给空串，不要自己编对话。',
    '10. 同一段内容不要抄进两个字段；拿不准归属就放 description。',
    '11. notes：写你没能归位、或原文里互相矛盾的地方；没有就给空串。',
    '12. 所有字段用中文，空字段给空字符串，不要输出 null。',
  ].join('\n')

  const user = [
    `角色名：${input.name}`,
    input.interests?.length ? `兴趣：${input.interests.join('、')}` : '',
    existing ? `已有的结构化字段（可沿用、可补全，不要退化）：\n${existing}` : '',
    legacy ? `需要你拆分的原文：\n${legacy}` : '原文为空，请把已有字段整理一遍。',
    '请输出拆分后的 JSON。',
  ]
    .filter((part) => part.length > 0)
    .join('\n\n')

  return [
    { role: 'system', content: rules },
    { role: 'user', content: user },
  ]
}

/** 模型用 SKIP（或带标点的变体）表示跳过时，调用方据此丢弃这次生成 */
export function isSkipReply(text: string): boolean {
  const cleaned = text
    .trim()
    .replace(/^["'「『（(]+|["'」』）)]+$/g, '')
    .replace(/[。.!！~～\s]+$/g, '')
    .trim()
  return cleaned.length === 0 || cleaned.toUpperCase() === AI_SKIP_TOKEN
}
