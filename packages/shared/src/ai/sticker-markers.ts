import type { StickerPackWithStickers } from '../schemas/sticker'
import { AI_CONTEXT_BUDGET } from '../constants'
import { estimateTokens } from './tokens'
import {
  normalizeStickerEmotion,
  stickerEmotionLabel,
  stickerEmotionOfKeywords,
  uniqueStickerEmotions,
} from './sticker-emotions'

export type { StickerPackWithStickers }

/**
 * 表情包标记协议。
 * 模型在回复文字里写 [[sticker:情绪]]，落库前从该情绪的表情里随机挑一张。
 * 情绪必须在提示词给出的可用清单里，清单外的一律剔除。
 */

/** 服务端取到、可注入提示词的表情条目 */
export interface StickerOption {
  id: string
  emotion: string
}

/** 按情绪归类后的表情组，提示词只列情绪，落库时在组内随机挑 id */
export interface StickerEmotionGroup {
  emotion: string
  ids: string[]
}

const MARKER_PATTERN = /\[\[sticker:([A-Za-z0-9_]+)\]\]/g
const MAX_EMOTIONS = 40
const MAX_EMOTION_CHARS = 24

const STICKER_HEAD = '【表情包】'
const STICKER_EMOTION_PREFIX = '可选情绪（只能从这些英文词里选）：'
const STICKER_RULES = [
  '使用规则：',
  '- 想发表情包时，把情绪词写进标记，例如 [[sticker:happy]]，系统会从该情绪的表情里随机挑一张发出。',
  '- 一条回复最多写一个标记，多余的会被忽略。',
  '- 只在情绪真的很合适时才发，大多数回复不需要表情包。',
  '- 只能使用上面列出的情绪词，不要编造；不要解释你在发表情，标记前后的文字照常写。',
]

export interface StickerMarkerResult {
  /** 第一个有效标记对应的情绪词；没有有效标记时为 null */
  emotion: string | null
  /** 去掉全部标记后的正文 */
  text: string
  /** 标记是否出现在正文之前（决定表情消息和文字消息谁先发出） */
  stickerFirst: boolean
}

/**
 * 从一段文字里解析表情标记。
 * validEmotions 是本次请求里有效的情绪集合；无效标记直接从文字中剔除，当作模型没发过。
 * 无论命中多少个有效标记，只返回第一个，其余的视为噪音丢弃（防刷屏）。
 */
export function extractStickerMarker(text: string, validEmotions: ReadonlySet<string>): StickerMarkerResult {
  let emotion: string | null = null
  let stickerFirst = false

  for (const match of text.matchAll(MARKER_PATTERN)) {
    const raw = (match[1] ?? '').toLowerCase()
    const candidate = normalizeStickerEmotion(raw) ?? raw
    const at = match.index ?? 0
    if (!emotion && validEmotions.has(candidate)) {
      emotion = candidate
      stickerFirst = at === 0 || text.slice(0, at).trim().length === 0
    }
  }

  const cleaned = text.replace(MARKER_PATTERN, ' ').replace(/[ \t]{2,}/g, ' ').trim()
  return { emotion, text: cleaned, stickerFirst: emotion !== null && stickerFirst }
}

/** 只把标记从文字里剔除，不判断情绪是否有效；流式气泡等展示场景用 */
export function stripStickerMarkers(text: string): string {
  return text.replace(MARKER_PATTERN, ' ').replace(/[ \t]{2,}/g, ' ').trim()
}

/** 客户端从本地表情包数据里筛出允许 AI 使用、且能识别出情绪词的图片表情 */
export function stickerOptionsFromPacks(packs: StickerPackWithStickers[]): StickerOption[] {
  const out: StickerOption[] = []
  for (const entry of packs) {
    if (!entry.pack.allowAi || entry.pack.kind === 'emoji') continue
    for (const sticker of entry.stickers) {
      if (sticker.kind !== 'image' && sticker.kind !== 'gif') continue
      const emotion = stickerEmotionOfKeywords(sticker.keywords)
      if (emotion) out.push({ id: sticker.id, emotion })
    }
  }
  return out
}

/** 按情绪归类并受预算限制，只保留能在预算内列出的情绪；同情绪可对应多张表情 */
export function prepareStickerOptions(options: StickerOption[], budget: number): StickerEmotionGroup[] {
  if (options.length === 0 || budget <= 0) return []

  const grouped = new Map<string, string[]>()
  for (const option of options) {
    const emotion = normalizeStickerEmotion(option.emotion)
    if (!emotion) continue
    const ids = grouped.get(emotion) ?? []
    if (!ids.includes(option.id)) ids.push(option.id)
    grouped.set(emotion, ids)
  }
  if (grouped.size === 0) return []

  const fixedTokens =
    estimateTokens(STICKER_HEAD) +
    estimateTokens(STICKER_EMOTION_PREFIX) +
    estimateTokens(STICKER_RULES.join('\n'))
  let left = budget - fixedTokens
  if (left <= 0) return []

  const prepared: StickerEmotionGroup[] = []
  for (const emotion of uniqueStickerEmotions(options)) {
    if (prepared.length >= MAX_EMOTIONS) break
    const clipped = emotion.slice(0, MAX_EMOTION_CHARS)
    const next = [...prepared.map((entry) => entry.emotion), clipped]
    const cost = estimateTokens(emotionListText(next))
    if (cost > left) break
    left = budget - fixedTokens - cost
    prepared.push({ emotion: clipped, ids: grouped.get(emotion) ?? [] })
  }
  return prepared
}

function emotionListText(emotions: string[]): string {
  return emotions.map((word) => `${word}（${stickerEmotionLabel(word)}）`).join('、')
}

/** 本次请求内有效的表情情绪；落库解析与提示词清单必须共用同一份清单 */
export function stickerValidEmotions(entries: StickerEmotionGroup[]): Set<string> {
  return new Set(entries.map((entry) => entry.emotion))
}

/** 按情绪随机挑一张表情 id；清单外或该情绪下没有表情时返回 null */
export function pickStickerId(
  entries: StickerEmotionGroup[],
  emotion: string | null,
  random: () => number = Math.random,
): string | null {
  if (!emotion) return null
  const group = entries.find((entry) => entry.emotion === emotion)
  if (!group || group.ids.length === 0) return null
  const index = Math.min(group.ids.length - 1, Math.floor(random() * group.ids.length))
  return group.ids[index] ?? null
}

/** 表情包提示词块：只列出可用情绪词与标记用法，超预算时截断情绪数量 */
export function renderStickerBlock(options: StickerOption[], budget = AI_CONTEXT_BUDGET.stickers): string {
  const prepared = prepareStickerOptions(options, budget)
  if (prepared.length === 0) return ''
  const emotions = emotionListText(prepared.map((entry) => entry.emotion))
  return [STICKER_HEAD, `${STICKER_EMOTION_PREFIX}${emotions}`, ...STICKER_RULES].join('\n')
}
