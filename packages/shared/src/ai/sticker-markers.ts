import type { StickerPackWithStickers } from '../schemas/sticker'
import { AI_CONTEXT_BUDGET } from '../constants'
import { estimateTokens } from './tokens'

export type { StickerPackWithStickers }

/**
 * 表情包标记协议。
 * 模型在回复文字里写 [[sticker:序号]]，落库前按本轮清单把序号映射成真实表情 id。
 * 序号只在提示词与本次请求内有效，清单外的一律剔除。
 */

/** 服务端取到、可注入提示词的表情条目 */
export interface StickerOption {
  id: string
  tags: string[]
}

/** 注入提示词后得到的序号条目，序号从 1 开始且按清单顺序稳定生成 */
export interface NumberedSticker {
  number: number
  id: string
  tags: string[]
}

const MARKER_PATTERN = /\[\[sticker:([A-Za-z0-9]+)\]\]/g
const MAX_STICKER_OPTIONS = 60
const MAX_TAGS_PER_STICKER = 5
const MAX_TAG_CHARS = 24

const STICKER_HEAD = ['【表情包】', '你可以发下面这些表情包，每个表情有一个序号：']
const STICKER_RULES = [
  '使用规则：',
  '- 想发表情包时，把序号写进标记，例如 [[sticker:1]]，系统会自动转成表情消息。',
  '- 一条回复最多写一个标记，多余的会被忽略。',
  '- 只在情绪真的很合适时才发，大多数回复不需要表情包。',
  '- 不要编造清单里没有的序号，不要解释你在发表情，标记前后的文字照常写。',
]

export interface StickerMarkerResult {
  /** 第一个有效标记对应的表情序号；没有有效标记时为 null */
  stickerId: string | null
  /** 去掉全部标记后的正文 */
  text: string
  /** 标记是否出现在正文之前（决定表情消息和文字消息谁先发出） */
  stickerFirst: boolean
}

/**
 * 从一段文字里解析表情标记。
 * validIds 是本次请求里有效的序号集合；无效标记直接从文字中剔除，当作模型没发过。
 * 无论命中多少个有效标记，只返回第一个，其余的视为噪音丢弃（防刷屏）。
 */
export function extractStickerMarker(text: string, validIds: ReadonlySet<string>): StickerMarkerResult {
  let stickerId: string | null = null
  let stickerFirst = false

  for (const match of text.matchAll(MARKER_PATTERN)) {
    const id = match[1] ?? ''
    const at = match.index ?? 0
    if (!stickerId && validIds.has(id)) {
      stickerId = id
      stickerFirst = at === 0 || text.slice(0, at).trim().length === 0
    }
  }

  const cleaned = text.replace(MARKER_PATTERN, ' ').replace(/[ \t]{2,}/g, ' ').trim()
  return { stickerId, text: cleaned, stickerFirst: stickerId !== null && stickerFirst }
}

/** 只把标记从文字里剔除，不判断序号是否有效；流式气泡等展示场景用 */
export function stripStickerMarkers(text: string): string {
  return text.replace(MARKER_PATTERN, ' ').replace(/[ \t]{2,}/g, ' ').trim()
}

/** 客户端从本地表情包数据里筛出允许 AI 使用、且带情绪标签的图片表情 */
export function stickerOptionsFromPacks(packs: StickerPackWithStickers[]): StickerOption[] {
  return packs
    .filter((entry) => entry.pack.allowAi && entry.pack.kind !== 'emoji')
    .flatMap((entry) =>
      entry.stickers.filter(
        (sticker) =>
          (sticker.kind === 'image' || sticker.kind === 'gif') && sticker.keywords.length > 0,
      ),
    )
    .map((sticker) => ({ id: sticker.id, tags: sticker.keywords }))
}

function stickerLine(entry: NumberedSticker): string {
  return `- ${entry.number}：${entry.tags.join('、')}`
}

/**
 * 按预算生成提示词里的序号清单。
 * 清单顺序与条数都由输入顺序决定，不引入时间或随机因素，同一会话连续两轮的序号完全一致。
 */
export function prepareStickerOptions(options: StickerOption[], budget: number): NumberedSticker[] {
  if (options.length === 0 || budget <= 0) return []
  let left = budget - estimateTokens(STICKER_HEAD.join('\n')) - estimateTokens(STICKER_RULES.join('\n'))
  if (left <= 0) return []

  const prepared: NumberedSticker[] = []
  for (const option of options.slice(0, MAX_STICKER_OPTIONS)) {
    let tags = option.tags
      .slice(0, MAX_TAGS_PER_STICKER)
      .map((tag) => tag.trim().slice(0, MAX_TAG_CHARS))
      .filter((tag) => tag.length > 0)
    while (
      tags.length > 0 &&
      estimateTokens(stickerLine({ number: prepared.length + 1, id: option.id, tags })) > left
    ) {
      tags = tags.slice(0, -1)
    }
    if (tags.length === 0) break
    const entry = { number: prepared.length + 1, id: option.id, tags }
    left -= estimateTokens(stickerLine(entry))
    prepared.push(entry)
  }
  return prepared
}

/** 本次请求内有效的表情序号；落库解析与提示词清单必须共用同一份序号 */
export function stickerValidNumbers(entries: NumberedSticker[]): Set<string> {
  return new Set(entries.map((entry) => String(entry.number)))
}

/** 把模型写的序号映射回真实表情 id；清单外或映射失败时返回 null */
export function stickerIdOfNumber(entries: NumberedSticker[], number: string | null): string | null {
  if (number === null) return null
  return entries.find((entry) => String(entry.number) === number)?.id ?? null
}

/** 表情包清单的系统提示词块；超预算时截断条数与每条的标签数 */
export function renderStickerBlock(options: StickerOption[], budget = AI_CONTEXT_BUDGET.stickers): string {
  const prepared = prepareStickerOptions(options, budget)
  if (prepared.length === 0) return ''
  return [...STICKER_HEAD, ...prepared.map(stickerLine), ...STICKER_RULES].join('\n')
}
