import type { ChatMessage } from './prompt'

/** 快捷回复的生成参数与硬性边界 */
export const REPLY_SUGGESTION_DEFAULTS = {
  /** 送给模型的最近消息条数 */
  historyMessages: 8,
  /** 一次最多展示几条 */
  max: 5,
  /** 少于这个数就算没凑够，要再补一次 */
  min: 2,
  /** 单条候选的最大字数，超出的直接丢掉，保证能一眼看完 */
  maxLength: 24,
  /** 两条候选的相似度达到这个值就算重复 */
  similarAbove: 0.6,
}

/** 一条历史消息：仅用于让模型看清「谁说了什么」 */
export interface ReplySuggestionTurn {
  role: 'user' | 'assistant'
  content: string
}

/**
 * 快捷回复提示词。
 * 模型站在用户这一侧说话，产出的是「用户下一句可以发什么」，
 * 因此要求口语、短、彼此意思不同，而不是角色的台词。
 */
export function buildReplySuggestionsPrompt(input: {
  personaName: string
  userName?: string
  history: ReplySuggestionTurn[]
  count: number
  /** 补足时已给出的候选，要求这次避开 */
  exclude?: string[]
}): ChatMessage[] {
  const userName = input.userName?.trim() || '我'
  const history = input.history
    .filter((turn) => turn.content.trim().length > 0)
    .map((turn) => `${turn.role === 'user' ? userName : input.personaName}：${turn.content.trim()}`)

  const rules = [
    '你是一个 GalGame 风格的回复选项生成器：为「用户」起草下一句可以直接发出去的回复。',
    `聊天双方：用户是「${userName}」，正在聊天的对象是「${input.personaName}」。`,
    '要求：',
    `1. 站在用户的第一人称视角说话，不要写角色的台词，不要旁白、动作描写、括号提示或引号。`,
    `2. 每条 2~15 个字，口语自然，像真人随手打出来的消息；不要书面语，不要解释理由。`,
    '3. 各条之间必须意思不同：一条追问细节，一条认同或回应情绪，一条调侃或轻微反对，一条岔开话题或表达自己的状态，按对话内容挑合适的方向。',
    '4. 不允许出现同义改写、只换个语气词的重复项；每条放进去都能和另一条明显区分。',
    `5. 输出 ${input.count} 条，最多 ${REPLY_SUGGESTION_DEFAULTS.max} 条。`,
    '6. 只输出严格 JSON，不要代码块，不要任何解释。格式：{"suggestions":["……","……"]}',
  ]
  if (input.exclude?.length) {
    rules.push(
      `7. 避免与这些已经给过的候选重复或近义：${input.exclude.join(' / ')}`,
    )
  }

  return [
    { role: 'system', content: rules.join('\n') },
    {
      role: 'user',
      content: [
        history.length > 0 ? `最近的对话（从旧到新）：\n${history.join('\n')}` : '（还没有对话内容）',
        `请生成 ${input.count} 条用户下一句可以说的话，输出 JSON。`,
      ].join('\n\n'),
    },
  ]
}

/** 去掉模型可能带上的列表符号、包裹引号与多余空白 */
function cleanSuggestion(raw: string): string {
  return raw
    .trim()
    .replace(/^[-*•·\d.、)）\s]+/, '')
    .replace(/^["'“”‘’「」『』]+/, '')
    .replace(/["'“”‘’「」『』]+$/, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** 比较用的归一化键：去掉标点与语气符号，避免「好呀。」和「好呀」被当成两条 */
function comparableKey(text: string): string {
  return text
    .replace(/[\s，。！？、,.!?~～…；;：:"'“”‘’（）()【】\[\]-]+/g, '')
    .toLowerCase()
}

function bigrams(text: string): Set<string> {
  if (text.length <= 2) return new Set([text])
  const set = new Set<string>()
  for (let i = 0; i < text.length - 1; i += 1) set.add(text.slice(i, i + 2))
  return set
}

/** 最长公共子序列长度：中文少用空格，改一个字也算近义，靠它判断「说的是同一句」 */
function lcsLength(a: string, b: string): number {
  if (!a || !b) return 0
  const width = b.length + 1
  let previous = new Array<number>(width).fill(0)
  let current = new Array<number>(width).fill(0)
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      current[j] = a[i - 1] === b[j - 1] ? previous[j - 1]! + 1 : Math.max(previous[j]!, current[j - 1]!)
    }
    const swap = previous
    previous = current
    current = swap
    current.fill(0)
  }
  return previous[b.length]!
}

/**
 * 两条候选的相似度（0~1）。
 * 字符二元组的 Jaccard 相似度 + 最长公共子序列占比取较大值：
 * 前者抓「整句几乎一样」，后者抓「中间多插了几个字」的近义改写。
 */
export function suggestionSimilarity(a: string, b: string): number {
  const left = comparableKey(a)
  const right = comparableKey(b)
  if (!left || !right) return 0
  if (left === right) return 1

  const ga = bigrams(left)
  const gb = bigrams(right)
  let shared = 0
  for (const gram of ga) if (gb.has(gram)) shared += 1
  const jaccard = shared / (ga.size + gb.size - shared)

  const lcs = lcsLength(left, right) / Math.max(left.length, right.length)

  return Math.max(jaccard, lcs)
}

/** 从模型输出里解析候选：优先 JSON，兜底按行拆 */
export function parseReplySuggestions(raw: string): string[] {
  const text = raw.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim()
  if (!text) return []

  const collect = (value: unknown): string[] => {
    if (Array.isArray(value)) {
      return value.filter((item): item is string => typeof item === 'string')
    }
    if (value && typeof value === 'object') {
      const record = value as Record<string, unknown>
      for (const key of ['suggestions', 'items', 'replies', 'options']) {
        const field = record[key]
        if (Array.isArray(field)) {
          return field.filter((item): item is string => typeof item === 'string')
        }
      }
    }
    return []
  }

  const attempt = (candidate: string): string[] => {
    try {
      return collect(JSON.parse(candidate))
    } catch {
      return []
    }
  }

  const whole = attempt(text)
  if (whole.length > 0) return whole.map(cleanSuggestion)

  // 模型常在外面加一句解释：只取第一个大括号块
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start >= 0 && end > start) {
    const block = attempt(text.slice(start, end + 1))
    if (block.length > 0) return block.map(cleanSuggestion)
  }

  // 最后按行兜底：只有多行才当成「一行一条」，单行多半是模型在解释或道歉
  const lines = text
    .split(/\r?\n/)
    .map(cleanSuggestion)
    .filter((line) => line.length > 0 && line.length <= REPLY_SUGGESTION_DEFAULTS.maxLength)
  return lines.length >= 2 ? lines : []
}

/**
 * 过滤重复与近义候选，保持原顺序。
 * exclude 里的内容只作为比对基准，不进入结果——它代表上一轮已经给出过的候选。
 */
export function pickDistinctSuggestions(
  candidates: string[],
  options: { limit?: number; exclude?: string[] } = {},
): string[] {
  const limit = Math.max(0, options.limit ?? REPLY_SUGGESTION_DEFAULTS.max)
  const seen: string[] = (options.exclude ?? []).map(cleanSuggestion).filter(Boolean)
  const kept: string[] = []

  for (const candidate of candidates) {
    const text = cleanSuggestion(candidate)
    if (!text) continue
    if (text.length > REPLY_SUGGESTION_DEFAULTS.maxLength) continue
    // 纯符号/表情的候选没法当回复用
    if (comparableKey(text).length === 0) continue
    const duplicated = seen.some(
      (existing) => suggestionSimilarity(existing, text) >= REPLY_SUGGESTION_DEFAULTS.similarAbove,
    )
    if (duplicated) continue
    seen.push(text)
    kept.push(text)
    if (kept.length >= limit) break
  }

  return kept
}
