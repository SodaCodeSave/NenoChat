import { describe, expect, it } from 'vitest'
import {
  buildReplySuggestionsPrompt,
  parseReplySuggestions,
  pickDistinctSuggestions,
  REPLY_SUGGESTION_DEFAULTS,
  suggestionSimilarity,
} from './suggestions'

describe('parseReplySuggestions', () => {
  it('解析标准 JSON', () => {
    expect(parseReplySuggestions('{"suggestions":["真的吗？","我也想试试"]}')).toEqual([
      '真的吗？',
      '我也想试试',
    ])
  })

  it('容忍代码块与前后解释', () => {
    const raw = '这是结果：\n```json\n{"suggestions":["哈哈哈","那你呢"]}\n```'
    expect(parseReplySuggestions(raw)).toEqual(['哈哈哈', '那你呢'])
  })

  it('兜底按行拆，并丢掉带列表符号的前缀', () => {
    expect(parseReplySuggestions('1. 好的呀\n2. 算我一个')).toEqual(['好的呀', '算我一个'])
  })

  it('空输出返回空数组', () => {
    expect(parseReplySuggestions('   ')).toEqual([])
  })
})

describe('suggestionSimilarity', () => {
  it('同义改写视为高度相似', () => {
    expect(suggestionSimilarity('我也这么觉得', '我也这么觉得。')).toBe(1)
    expect(suggestionSimilarity('我也觉得', '我也这么觉得')).toBeGreaterThanOrEqual(
      REPLY_SUGGESTION_DEFAULTS.similarAbove,
    )
  })

  it('意思不同的两条保持低相似度', () => {
    expect(suggestionSimilarity('真的吗，后来呢', '我才不信')).toBeLessThan(
      REPLY_SUGGESTION_DEFAULTS.similarAbove,
    )
  })
})

describe('pickDistinctSuggestions', () => {
  it('过滤完全重复与只差标点的候选', () => {
    const picked = pickDistinctSuggestions(['好啊', '好啊。', '那你呢', '先睡啦'])
    expect(picked).toEqual(['好啊', '那你呢', '先睡啦'])
  })

  it('过滤近义改写，保留语义互补的候选', () => {
    const picked = pickDistinctSuggestions(['我也觉得是这样', '我也觉得是这样呀', '要不换个话题'])
    expect(picked).toEqual(['我也觉得是这样', '要不换个话题'])
  })

  it('exclude 参与比对但不进入结果', () => {
    const picked = pickDistinctSuggestions(['我也觉得是这样', '哈哈哈哈'], {
      exclude: ['我也觉得是这样吧'],
    })
    expect(picked).toEqual(['哈哈哈哈'])
  })

  it('超出长度上限的候选被丢掉', () => {
    const long = '这'.repeat(REPLY_SUGGESTION_DEFAULTS.maxLength + 1)
    expect(pickDistinctSuggestions([long, '好'])).toEqual(['好'])
  })

  it('limit 生效', () => {
    expect(pickDistinctSuggestions(['一', '二', '三'], { limit: 2 })).toEqual(['一', '二'])
  })
})

describe('buildReplySuggestionsPrompt', () => {
  it('把最近对话与数量要求写进提示词', () => {
    const messages = buildReplySuggestionsPrompt({
      personaName: '小禾',
      userName: '阿澈',
      history: [
        { role: 'assistant', content: '今天下雨了' },
        { role: 'user', content: '带伞了吗' },
      ],
      count: 3,
    })
    expect(messages).toHaveLength(2)
    const system = messages[0]!.content
    expect(system).toContain('小禾')
    expect(messages[1]!.content).toContain('小禾：今天下雨了')
    expect(messages[1]!.content).toContain('阿澈：带伞了吗')
    expect(messages[1]!.content).toContain('3 条')
  })

  it('补足时把已有候选写进避重规则', () => {
    const system = buildReplySuggestionsPrompt({
      personaName: '小禾',
      history: [],
      count: 2,
      exclude: ['真的吗'],
    })[0]!.content
    expect(system).toContain('真的吗')
  })
})
