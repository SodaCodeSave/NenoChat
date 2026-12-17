import { describe, expect, it } from 'vitest'
import {
  normalizeStickerEmotion,
  parseStickerEmotionOutput,
  stickerEmotionOfKeywords,
  uniqueStickerEmotions,
} from './sticker-emotions'

describe('表情情绪归一化', () => {
  it('标准英文词直接命中', () => {
    expect(normalizeStickerEmotion('happy')).toBe('happy')
    expect(normalizeStickerEmotion(' Happy! ')).toBe('happy')
  })

  it('中文标签与英文同义词映射到标准情绪', () => {
    expect(normalizeStickerEmotion('开心')).toBe('happy')
    expect(normalizeStickerEmotion('塔菲叉腰')).toBeNull()
    expect(normalizeStickerEmotion('laughing')).toBe('happy')
    expect(normalizeStickerEmotion('生气')).toBe('angry')
    expect(normalizeStickerEmotion('cry')).toBe('crying')
    expect(normalizeStickerEmotion('谢谢')).toBe('grateful')
  })

  it('不认识的词返回 null', () => {
    expect(normalizeStickerEmotion('塔菲叉腰')).toBeNull()
    expect(normalizeStickerEmotion('')).toBeNull()
  })
})

describe('解析识图输出', () => {
  it('允许标点或一句短说明', () => {
    expect(parseStickerEmotionOutput('happy')).toBe('happy')
    expect(parseStickerEmotionOutput('Happy.')).toBe('happy')
    expect(parseStickerEmotionOutput('这张表情表达的是 happy 的情绪')).toBe('happy')
    expect(parseStickerEmotionOutput('主要情绪是开心')).toBe('happy')
  })

  it('完全无法识别时返回 null', () => {
    expect(parseStickerEmotionOutput('叉腰站着')).toBeNull()
  })
})

describe('从关键词数组识别情绪', () => {
  it('兼容单个英文情绪与历史中文标签', () => {
    expect(stickerEmotionOfKeywords(['happy'])).toBe('happy')
    expect(stickerEmotionOfKeywords(['庆祝', '开心'])).toBe('happy')
    expect(stickerEmotionOfKeywords(['塔菲叉腰'])).toBeNull()
    expect(stickerEmotionOfKeywords([])).toBeNull()
  })
})

describe('可用情绪清单', () => {
  it('去重并固定按字母序排列', () => {
    expect(
      uniqueStickerEmotions([
        { emotion: 'sad' },
        { emotion: 'happy' },
        { emotion: 'sad' },
        { emotion: '开心' },
      ]),
    ).toEqual(['happy', 'sad'])
  })
})
