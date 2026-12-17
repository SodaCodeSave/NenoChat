import { describe, expect, it } from 'vitest'
import {
  extractStickerMarker,
  pickStickerId,
  prepareStickerOptions,
  renderStickerBlock,
  stickerOptionsFromPacks,
  stickerValidEmotions,
  stripStickerMarkers,
  type StickerPackWithStickers,
} from './sticker-markers'
import { estimateTokens } from './tokens'

const emotions = new Set(['happy', 'sad'])

describe('extractStickerMarker', () => {
  it('解析正文中间的标记并剔除', () => {
    const result = extractStickerMarker('哈哈哈太好笑了 [[sticker:happy]]', emotions)
    expect(result.emotion).toBe('happy')
    expect(result.text).toBe('哈哈哈太好笑了')
    expect(result.stickerFirst).toBe(false)
  })

  it('标记在开头时表情先发', () => {
    const result = extractStickerMarker('[[sticker:happy]] 来了来了', emotions)
    expect(result.emotion).toBe('happy')
    expect(result.text).toBe('来了来了')
    expect(result.stickerFirst).toBe(true)
  })

  it('只有标记时返回空正文', () => {
    const result = extractStickerMarker('[[sticker:sad]]', emotions)
    expect(result.emotion).toBe('sad')
    expect(result.text).toBe('')
    expect(result.stickerFirst).toBe(true)
  })

  it('清单外的情绪按噪音剔除，不产生表情', () => {
    const result = extractStickerMarker('看这个 [[sticker:angry]]', emotions)
    expect(result.emotion).toBeNull()
    expect(result.text).toBe('看这个')
  })

  it('多个有效标记只保留第一个（防刷屏）', () => {
    const result = extractStickerMarker('[[sticker:happy]] 还有 [[sticker:sad]]', emotions)
    expect(result.emotion).toBe('happy')
    expect(result.text).toBe('还有')
  })

  it('模型换了写法（少一层括号）不误判', () => {
    const result = extractStickerMarker('[sticker:happy] 哈哈', emotions)
    expect(result.emotion).toBeNull()
    expect(result.text).toBe('[sticker:happy] 哈哈')
  })

  it('没有标记时原文原样返回', () => {
    expect(extractStickerMarker('普通一句话', emotions)).toEqual({
      emotion: null,
      text: '普通一句话',
      stickerFirst: false,
    })
  })
})

describe('stripStickerMarkers', () => {
  it('剔除所有标记，无论情绪是否有效', () => {
    expect(stripStickerMarkers('前 [[sticker:happy]] 中 [[sticker:unknown]] 后')).toBe('前 中 后')
  })
})

describe('stickerOptionsFromPacks', () => {
  const pack = (allowAi: boolean, kind: 'image' | 'emoji' = 'image'): StickerPackWithStickers['pack'] => ({
    id: 'p1',
    name: '包',
    kind,
    allowAi,
    position: 0,
    createdAt: 0,
    updatedAt: 0,
  })

  it('只收「允许 AI 使用」且能识别出情绪的图片表情', () => {
    const packs: StickerPackWithStickers[] = [
      {
        pack: pack(true),
        stickers: [
          { id: 'S1', packId: 'p1', kind: 'image', keywords: ['happy'], position: 0, createdAt: 0, updatedAt: 0 },
          { id: 'S2', packId: 'p1', kind: 'image', keywords: [], position: 1, createdAt: 0, updatedAt: 0 },
          { id: 'S3', packId: 'p1', kind: 'gif', keywords: ['开心'], position: 2, createdAt: 0, updatedAt: 0 },
        ],
      },
      {
        pack: pack(false),
        stickers: [
          { id: 'S4', packId: 'p1', kind: 'image', keywords: ['sad'], position: 0, createdAt: 0, updatedAt: 0 },
        ],
      },
      {
        pack: pack(true, 'emoji'),
        stickers: [
          { id: 'S5', packId: 'p1', kind: 'unicode', value: '😀', keywords: ['happy'], position: 0, createdAt: 0, updatedAt: 0 },
        ],
      },
    ]
    expect(stickerOptionsFromPacks(packs)).toEqual([
      { id: 'S1', emotion: 'happy' },
      { id: 'S3', emotion: 'happy' },
    ])
  })
})

describe('renderStickerBlock', () => {
  it('空清单返回空串', () => {
    expect(renderStickerBlock([])).toBe('')
  })

  it('只列情绪词，不逐张列表情', () => {
    const block = renderStickerBlock(
      [
        { id: 'S1', emotion: 'happy' },
        { id: 'S2', emotion: 'happy' },
        { id: 'S3', emotion: 'sad' },
      ],
      1000,
    )
    expect(block).toContain('可选情绪（只能从这些英文词里选）：happy（开心）、sad（难过）')
    expect(block).toContain('[[sticker:happy]]')
    expect(block).toContain('最多写一个标记')
    expect(block).not.toContain('S1')
    expect(block).not.toContain('S2')
  })

  it('同一情绪归成一组，最坏情况下整块不超预算', () => {
    const options = Array.from({ length: 60 }, (_, index) => ({
      id: `S${index}`,
      emotion: ['happy', 'sad', 'angry'][index % 3]!,
    }))
    const budget = 600
    const block = renderStickerBlock(options, budget)
    const prepared = prepareStickerOptions(options, budget)
    expect(estimateTokens(block)).toBeLessThanOrEqual(budget)
    expect(prepared.map((entry) => entry.emotion)).toEqual(['angry', 'happy', 'sad'])
    expect(prepared.every((entry) => entry.ids.length === 20)).toBe(true)
  })

  it('预算很紧时只保留放得下的情绪', () => {
    const options = Array.from({ length: 28 }, (_, index) => ({
      id: `S${index}`,
      emotion: [
        'happy', 'excited', 'love', 'shy', 'embarrassed', 'sad', 'crying', 'angry',
        'annoyed', 'surprised', 'scared', 'confused', 'speechless', 'tired', 'sleepy',
        'bored', 'thinking', 'proud', 'grateful', 'sorry', 'lonely', 'jealous',
        'relieved', 'playful', 'calm', 'nervous', 'disgusted', 'hopeful',
      ][index]!,
    }))
    const prepared = prepareStickerOptions(options, 180)
    expect(prepared.length).toBeGreaterThan(0)
    expect(prepared.length).toBeLessThan(options.length)
    expect(estimateTokens(renderStickerBlock(options, 180))).toBeLessThanOrEqual(180)
  })

  it('情绪有效，按情绪随机挑一张表情', () => {
    const prepared = prepareStickerOptions(
      [
        { id: 'A1', emotion: 'happy' },
        { id: 'A2', emotion: 'happy' },
      ],
      1000,
    )
    expect(stickerValidEmotions(prepared)).toEqual(new Set(['happy']))
    expect(pickStickerId(prepared, 'happy', () => 0)).toBe('A1')
    expect(pickStickerId(prepared, 'happy', () => 0.99)).toBe('A2')
    expect(pickStickerId(prepared, 'sad', () => 0)).toBeNull()
    expect(pickStickerId(prepared, null)).toBeNull()
  })
})
