import { describe, expect, it } from 'vitest'
import {
  CHARACTER_CARD_V2_SPEC,
  buildCharacterCardV2,
  extractCardJsonFromPng,
  isPngBytes,
  parseCharacterCard,
  parseCharacterCardJson,
  stringifyCharacterCard,
  type SillyTavernCardV2,
} from './character-card'

const fullCard: SillyTavernCardV2 = {
  spec: 'chara_card_v2',
  spec_version: '2.0',
  data: {
    name: '小禾',
    description: '你叫小禾，住在旧书店楼上。',
    personality: '慢热、话少。',
    scenario: '深夜的书店，只剩你们两个。',
    first_mes: '还没睡？',
    mes_example: '<START>\n{{user}}: 还没睡？\n{{char}}: 嗯，在整理书。',
    creator_notes: '作者备注：不要外传',
    system_prompt: '你必须用短句回复。',
    post_history_instructions: '保持克制。',
    alternate_greetings: ['灯还亮着。', '要上来坐坐吗？'],
    tags: ['治愈', '日常'],
    creator: 'someone',
    character_version: '1.2',
    extensions: { talkativeness: '0.4' },
    character_book: { entries: [{ keys: ['书店'] }] },
  },
}

describe('SillyTavern 角色卡解析', () => {
  it('V2 卡按字段摊平，空字段统一成 null', () => {
    const draft = parseCharacterCard(fullCard)

    expect(draft.name).toBe('小禾')
    expect(draft.description).toBe('你叫小禾，住在旧书店楼上。')
    expect(draft.personality).toBe('慢热、话少。')
    expect(draft.scenario).toBe('深夜的书店，只剩你们两个。')
    expect(draft.firstMes).toBe('还没睡？')
    expect(draft.mesExample).toContain('{{char}}: 嗯，在整理书。')
    expect(draft.systemPrompt).toBe('你必须用短句回复。')
    expect(draft.postHistoryInstructions).toBe('保持克制。')
    expect(draft.alternateGreetings).toEqual(['灯还亮着。', '要上来坐坐吗？'])
    expect(draft.creatorNotes).toBe('作者备注：不要外传')
    expect(draft.tags).toEqual(['治愈', '日常'])
    expect(draft.missing).toEqual([])
  })

  it('V1 老卡（字段在根上）也能解析', () => {
    const draft = parseCharacterCard({
      name: '阿岚',
      description: '你在便利店上夜班。',
      personality: '话密。',
      first_mes: '欢迎光临。',
      mes_example: '{{char}}: 又熬夜？',
    })

    expect(draft.name).toBe('阿岚')
    expect(draft.description).toBe('你在便利店上夜班。')
    expect(draft.firstMes).toBe('欢迎光临。')
    // 归一成 V2 形态，导出时结构统一
    expect(draft.raw.spec).toBe(CHARACTER_CARD_V2_SPEC)
    expect(draft.raw.data.name).toBe('阿岚')
  })

  it('缺字段的卡：missing 列出缺失项，解析不报错', () => {
    const draft = parseCharacterCard({ spec: 'chara_card_v2', data: { name: '只有名字' } })

    expect(draft.name).toBe('只有名字')
    expect(draft.description).toBeNull()
    expect(draft.alternateGreetings).toEqual([])
    expect(draft.missing).toContain('description')
    expect(draft.missing).toContain('systemPrompt')
    expect(draft.missing).not.toContain('name')
  })

  it('没有角色名的卡直接报错', () => {
    expect(() => parseCharacterCard({ data: { description: '无名的卡' } })).toThrow('缺少角色名')
    expect(() => parseCharacterCard('not json')).toThrow('不是有效的 JSON 对象')
    expect(() => parseCharacterCardJson('{oops')).toThrow('JSON 解析失败')
  })
})

describe('角色卡导出往返', () => {
  it('解析后按编辑器里的字段导出，数据字段逐项一致', () => {
    const draft = parseCharacterCard(fullCard)
    const exported = buildCharacterCardV2({
      name: draft.name,
      description: draft.description,
      personality: draft.personality,
      scenario: draft.scenario,
      firstMes: draft.firstMes,
      mesExample: draft.mesExample,
      systemPrompt: draft.systemPrompt,
      postHistoryInstructions: draft.postHistoryInstructions,
      creatorNotes: draft.creatorNotes,
      tags: draft.tags,
      alternateGreetings: draft.alternateGreetings,
      cardRaw: JSON.stringify(draft.raw),
    })

    expect(exported.spec).toBe(CHARACTER_CARD_V2_SPEC)
    expect(exported.data).toMatchObject(fullCard.data)
    expect(exported.data.alternate_greetings).toEqual(fullCard.data.alternate_greetings)
    expect(exported.data.tags).toEqual(fullCard.data.tags)
  })

  it('未建模的字段（creator / character_version / extensions / character_book）靠 cardRaw 保留', () => {
    const exported = buildCharacterCardV2({
      name: '小禾',
      description: '改过的简介',
      cardRaw: JSON.stringify(fullCard),
    })

    expect(exported.data.description).toBe('改过的简介')
    expect(exported.data.creator).toBe('someone')
    expect(exported.data.character_version).toBe('1.2')
    expect(exported.data.extensions).toEqual({ talkativeness: '0.4' })
    expect(exported.data.character_book).toEqual({ entries: [{ keys: ['书店'] }] })
  })

  it('cardRaw 损坏时按新建卡导出，不抛异常', () => {
    const exported = buildCharacterCardV2({ name: '小禾', cardRaw: '{{{ broken' })
    expect(exported.data.name).toBe('小禾')
    expect(exported.data.extensions).toEqual({})
  })

  it('导出的 JSON 能被重新解析回来（往返闭环）', () => {
    const draft = parseCharacterCard(fullCard)
    const json = stringifyCharacterCard(
      buildCharacterCardV2({ ...draft, firstMes: draft.firstMes, cardRaw: JSON.stringify(draft.raw) }),
    )
    const again = parseCharacterCardJson(json)

    expect(again.name).toBe(draft.name)
    expect(again.description).toBe(draft.description)
    expect(again.systemPrompt).toBe(draft.systemPrompt)
    expect(again.alternateGreetings).toEqual(draft.alternateGreetings)
  })
})

/* ------------------------------ PNG 封装 ------------------------------ */

function writeUint32(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = (value >>> 24) & 0xff
  bytes[offset + 1] = (value >>> 16) & 0xff
  bytes[offset + 2] = (value >>> 8) & 0xff
  bytes[offset + 3] = value & 0xff
}

function chunk(type: string, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + payload.length)
  writeUint32(out, 0, payload.length)
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
  out.set(payload, 8)
  // 末尾 4 字节是 CRC，解析时用不到，留 0
  return out
}

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

function pngWithCard(card: unknown): Uint8Array {
  const base64 = Buffer.from(JSON.stringify(card), 'utf8').toString('base64')
  const text = new TextEncoder().encode(`chara\0${base64}`)
  return concat([
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', new Uint8Array(13)),
    chunk('tEXt', text),
    chunk('IEND', new Uint8Array(0)),
  ])
}

describe('PNG 角色卡', () => {
  it('从 chara 分块里取出 JSON', () => {
    const bytes = pngWithCard(fullCard)
    expect(isPngBytes(bytes)).toBe(true)

    const draft = parseCharacterCard(extractCardJsonFromPng(bytes))
    expect(draft.name).toBe('小禾')
    expect(draft.systemPrompt).toBe('你必须用短句回复。')
  })

  it('没有 chara 分块的 PNG 与普通文件都给出可读错误', () => {
    const emptyPng = concat([
      new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk('IEND', new Uint8Array(0)),
    ])
    expect(() => extractCardJsonFromPng(emptyPng)).toThrow('没有角色卡数据')
    expect(() => extractCardJsonFromPng(new TextEncoder().encode('plain text'))).toThrow('不是有效的 PNG')
    expect(isPngBytes(new TextEncoder().encode('plain text'))).toBe(false)
  })
})
