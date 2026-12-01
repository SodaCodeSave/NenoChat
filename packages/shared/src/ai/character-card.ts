/**
 * SillyTavern Character Card 解析与导出。
 *
 * 只处理「提示词相关」的字段，并把未建模的字段原样留在 cardRaw 里：
 * 导入时按字段填进 NenoChat 的结构化模型，导出时再从 cardRaw 补回
 * creator / character_version / extensions / character_book 等我们不认识的键，
 * 这样一张卡导入再导出不会丢东西。
 *
 * 支持两种来源：
 * - JSON（V2 规范：{ spec, spec_version, data }；以及只有根级字段的 V1 老卡）
 * - PNG（V2 的通行封装：tEXt / iTXt 分块里的 chara 字段，内容是 base64 的 JSON）
 */

export const CHARACTER_CARD_V2_SPEC = 'chara_card_v2'
export const CHARACTER_CARD_V2_VERSION = '2.0'
/** 单张角色卡的文件大小上限，和服务端 cardRaw 的字段上限对齐 */
export const CHARACTER_CARD_MAX_BYTES = 4 * 1024 * 1024

/** V2 规范里我们建模的字段（其余字段靠 cardRaw 透传） */
export interface SillyTavernCharacterData {
  name: string
  description: string
  personality: string
  scenario: string
  first_mes: string
  mes_example: string
  creator_notes: string
  system_prompt: string
  post_history_instructions: string
  alternate_greetings: string[]
  tags: string[]
  creator: string
  character_version: string
  extensions: Record<string, unknown>
  /** 内嵌世界书：NenoChat 暂不消费，导出时原样带回 */
  character_book?: unknown
}

export interface SillyTavernCardV2 {
  spec: string
  spec_version: string
  data: SillyTavernCharacterData
}

/** 解析结果：字段已摊平成 NenoChat 的命名，空串统一成 null 以便 UI 判断「没提供」 */
export interface CharacterCardDraft {
  name: string
  description: string | null
  personality: string | null
  scenario: string | null
  firstMes: string | null
  alternateGreetings: string[]
  mesExample: string | null
  systemPrompt: string | null
  postHistoryInstructions: string | null
  creatorNotes: string | null
  tags: string[]
  /** 归一到 V2 形态的原始卡，写进 persona.cardRaw 供导出还原 */
  raw: SillyTavernCardV2
  /** 原文件里缺失的字段（用 NenoChat 字段名），导入后给用户提示 */
  missing: string[]
}

/** 导出角色卡时的输入：直接用 persona 上的结构化字段 */
export interface CharacterCardSource {
  name: string
  description?: string | null
  personality?: string | null
  scenario?: string | null
  firstMes?: string | null
  alternateGreetings?: string[] | null
  mesExample?: string | null
  systemPrompt?: string | null
  postHistoryInstructions?: string | null
  creatorNotes?: string | null
  tags?: string[] | null
  /** 导入时保存的原始 JSON，用来保留未建模字段 */
  cardRaw?: string | null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** 空串、纯空白都当「没提供」，避免 UI 上出现一堆看不见的空字段 */
function optionalText(value: unknown): string | null {
  const raw = text(value).trim()
  return raw.length > 0 ? raw : null
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
}

/**
 * 解析一张角色卡（JSON 或已解出 JSON 的对象）。
 * V1 与 V2 的差别只在字段位置：V2 藏在 data 里，V1 直接放在根上。
 */
export function parseCharacterCard(input: unknown): CharacterCardDraft {
  if (!isRecord(input)) throw new Error('角色卡不是有效的 JSON 对象')

  const nested = isRecord(input.data) ? input.data : null
  const source = nested ?? input
  const name = text(source.name).trim()
  if (!name) throw new Error('角色卡缺少角色名（name）')

  const description = optionalText(source.description)
  const personality = optionalText(source.personality)
  const scenario = optionalText(source.scenario)
  const firstMes = optionalText(source.first_mes)
  const mesExample = optionalText(source.mes_example)
  const systemPrompt = optionalText(source.system_prompt)
  const postHistoryInstructions = optionalText(source.post_history_instructions)
  const creatorNotes = optionalText(source.creator_notes)
  const alternateGreetings = stringList(source.alternate_greetings)
  const tags = stringList(source.tags)

  // 原始卡归一成 V2 形态：V1 卡也要包一层 data，导出才是同一套结构
  const raw = {
    ...input,
    spec: CHARACTER_CARD_V2_SPEC,
    spec_version: CHARACTER_CARD_V2_VERSION,
    data: {
      ...source,
      name,
      description: description ?? '',
      personality: personality ?? '',
      scenario: scenario ?? '',
      first_mes: firstMes ?? '',
      mes_example: mesExample ?? '',
      creator_notes: creatorNotes ?? '',
      system_prompt: systemPrompt ?? '',
      post_history_instructions: postHistoryInstructions ?? '',
      alternate_greetings: alternateGreetings,
      tags,
      creator: text(source.creator),
      character_version: text(source.character_version),
      extensions: isRecord(source.extensions) ? source.extensions : {},
    },
  } as SillyTavernCardV2

  const missing: string[] = []
  if (!description) missing.push('description')
  if (!personality) missing.push('personality')
  if (!scenario) missing.push('scenario')
  if (!firstMes) missing.push('firstMes')
  if (!mesExample) missing.push('exampleMessages')
  if (!systemPrompt) missing.push('systemPrompt')
  if (!postHistoryInstructions) missing.push('postHistoryInstructions')
  if (alternateGreetings.length === 0) missing.push('alternateGreetings')
  if (tags.length === 0) missing.push('tags')
  if (!creatorNotes) missing.push('creatorNotes')

  return {
    name,
    description,
    personality,
    scenario,
    firstMes,
    alternateGreetings,
    mesExample,
    systemPrompt,
    postHistoryInstructions,
    creatorNotes,
    tags,
    raw,
    missing,
  }
}

/** 解析 JSON 文本形式的角色卡；语法错误转成可读提示 */
export function parseCharacterCardJson(json: string): CharacterCardDraft {
  let parsed: unknown
  try {
    parsed = JSON.parse(json) as unknown
  } catch {
    throw new Error('角色卡 JSON 解析失败')
  }
  return parseCharacterCard(parsed)
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

export function isPngBytes(bytes: Uint8Array): boolean {
  if (bytes.length < PNG_SIGNATURE.length) return false
  return PNG_SIGNATURE.every((value, index) => bytes[index] === value)
}

function decodeBase64Utf8(base64: string): string {
  const binary = atob(base64.trim())
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return new TextDecoder().decode(bytes)
}

function readUint32(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] ?? 0) << 24) |
    ((bytes[offset + 1] ?? 0) << 16) |
    ((bytes[offset + 2] ?? 0) << 8) |
    (bytes[offset + 3] ?? 0)
  ) >>> 0
}

/**
 * 从 PNG 里取出 chara 分块的 JSON。
 * ST 的写法是 tEXt{keyword:'chara', text: base64(json)}，
 * 少数工具用 iTXt（未压缩）。zTXt 需要 inflate，这里不解，直接报错让用户改存 JSON。
 */
export function extractCardJsonFromPng(bytes: Uint8Array): unknown {
  if (!isPngBytes(bytes)) throw new Error('不是有效的 PNG 文件')

  let offset = PNG_SIGNATURE.length
  while (offset + 8 <= bytes.length) {
    const length = readUint32(bytes, offset)
    const type = String.fromCharCode(
      bytes[offset + 4] ?? 0,
      bytes[offset + 5] ?? 0,
      bytes[offset + 6] ?? 0,
      bytes[offset + 7] ?? 0,
    )
    const dataStart = offset + 8
    const dataEnd = dataStart + length
    if (length < 0 || dataEnd > bytes.length) break

    if (type === 'tEXt' || type === 'iTXt') {
      const payload = bytes.subarray(dataStart, dataEnd)
      const separator = payload.indexOf(0)
      if (separator > 0) {
        const keyword = String.fromCharCode(...payload.subarray(0, separator))
        if (keyword === 'chara') {
          if (type === 'tEXt') {
            const base64 = new TextDecoder().decode(payload.subarray(separator + 1))
            return JSON.parse(decodeBase64Utf8(base64)) as unknown
          }
          // iTXt: keyword \0 compressionFlag(1) compressionMethod(1) \0 language \0 translated \0 text
          let cursor = separator + 1
          const compressionFlag = payload[cursor] ?? 0
          cursor += 2
          const languageEnd = payload.indexOf(0, cursor)
          if (languageEnd < 0) break
          const translatedEnd = payload.indexOf(0, languageEnd + 1)
          if (translatedEnd < 0) break
          if (compressionFlag !== 0) throw new Error('角色卡 PNG 使用了压缩的 iTXt，请先导出成 JSON')
          const body = new TextDecoder().decode(payload.subarray(translatedEnd + 1))
          return JSON.parse(body) as unknown
        }
      }
    }

    if (type === 'IEND') break
    // 每个分块后面跟 4 字节 CRC
    offset = dataEnd + 4
  }

  throw new Error('这张 PNG 里没有角色卡数据（chara 分块）')
}

/**
 * 导出 V2 角色卡。
 * 建模字段以传入的 source 为准（用户在编辑器里改过就以改过的为准），
 * 未建模字段从 cardRaw 继承，保证往返不丢。
 */
export function buildCharacterCardV2(source: CharacterCardSource): SillyTavernCardV2 {
  const base = safeParseRecord(source.cardRaw)
  const baseData: Record<string, unknown> = isRecord(base?.data) ? base.data : {}
  const baseExtensions = isRecord(baseData.extensions) ? baseData.extensions : {}

  return {
    ...(base ?? {}),
    spec: CHARACTER_CARD_V2_SPEC,
    spec_version: CHARACTER_CARD_V2_VERSION,
    data: {
      ...baseData,
      name: source.name,
      description: source.description ?? '',
      personality: source.personality ?? '',
      scenario: source.scenario ?? '',
      first_mes: source.firstMes ?? '',
      mes_example: source.mesExample ?? '',
      creator_notes: source.creatorNotes ?? '',
      system_prompt: source.systemPrompt ?? '',
      post_history_instructions: source.postHistoryInstructions ?? '',
      alternate_greetings: [...(source.alternateGreetings ?? [])],
      tags: [...(source.tags ?? [])],
      creator: text(baseData.creator),
      character_version: text(baseData.character_version),
      extensions: baseExtensions,
      ...(baseData.character_book === undefined ? {} : { character_book: baseData.character_book }),
    },
  }
}

function safeParseRecord(raw: string | null | undefined): SillyTavernCardV2 | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as unknown
    return isRecord(parsed) ? (parsed as unknown as SillyTavernCardV2) : null
  } catch {
    return null
  }
}

/** 导出成可下载的 JSON 文本 */
export function stringifyCharacterCard(card: SillyTavernCardV2): string {
  return JSON.stringify(card, null, 2)
}
