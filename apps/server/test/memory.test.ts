import { describe, expect, it } from 'vitest'
import { MEMORY_COMPACT } from '@nenochat/shared'
import {
  compareRanked,
  parsePayload,
  queryTerms,
  scoreMemory,
  scopesFor,
  textRelevance,
  transcriptLine,
  trimTranscript,
} from '../src/services/memory-service'

describe('记忆相关性', () => {
  it('原文包含查询时直接判满分', () => {
    expect(textRelevance('美式咖啡', '用户最近常喝美式咖啡，不加糖')).toBe(1)
  })

  it('中英混排按二元组与英文词匹配', () => {
    const partial = textRelevance('最近在学 Rust', '用户这周开始学 Rust，进展不错')
    expect(partial).toBeGreaterThan(0.5)
    expect(partial).toBeLessThan(1)
  })

  it('毫不相关的内容得 0', () => {
    expect(textRelevance('量子力学', '每天六点起床跑步')).toBe(0)
  })

  it('空查询不产生相关性', () => {
    expect(textRelevance('   ', '随便什么内容')).toBe(0)
  })
})

describe('记忆打分', () => {
  const base = { relevance: 0.6, ageDays: 1, importance: 0.5 }

  it('同样条件下越久远的记忆分越低', () => {
    const fresh = scoreMemory(base)
    const old = scoreMemory({ ...base, ageDays: 120 })
    expect(fresh).toBeGreaterThan(old)
  })

  it('相关度高的记忆能压过更近但不相关的', () => {
    const relevant = scoreMemory({ relevance: 0.9, ageDays: 30, importance: 0.4 })
    const recent = scoreMemory({ relevance: 0.1, ageDays: 1, importance: 0.4 })
    expect(relevant).toBeGreaterThan(recent)
  })

  it('置顶是硬优先级：分数再低的置顶条目也排在前面', () => {
    const pinned = { importance: 1, score: 0.2 }
    const best = { importance: 0.5, score: 0.99 }
    expect([best, pinned].sort(compareRanked)[0]).toBe(pinned)
  })

  it('没有置顶时按分数降序', () => {
    const low = { importance: 0.3, score: 0.4 }
    const high = { importance: 0.6, score: 0.8 }
    expect([low, high].sort(compareRanked)[0]).toBe(high)
  })
})

describe('记忆作用域', () => {
  it('有角色时三路合并', () => {
    expect(scopesFor('u1', 'p1', 'c1')).toEqual([
      { scope: 'global', scopeId: 'u1' },
      { scope: 'conversation', scopeId: 'c1' },
      { scope: 'persona', scopeId: 'p1' },
    ])
  })

  it('没有角色时只读全局与会话', () => {
    expect(scopesFor('u1', null, 'c1')).toHaveLength(2)
  })
})

describe('整合结果解析', () => {
  it('解析裸 JSON', () => {
    expect(parsePayload('{"summary":"聊了工作"}').summary).toBe('聊了工作')
  })

  it('容忍代码块包裹', () => {
    const payload = parsePayload('```json\n{"profile":"程序员"}\n```')
    expect(payload.profile).toBe('程序员')
  })

  it('容忍前后夹带解释文字', () => {
    const payload = parsePayload('好的，结果如下：{"items":[{"op":"add","content":"养了一只猫"}]} 以上。')
    expect(payload.items?.[0]?.content).toBe('养了一只猫')
  })

  it('完全不是 JSON 时给空对象而不是抛错', () => {
    expect(parsePayload('我拒绝输出')).toEqual({})
  })
})

describe('检索词切分', () => {
  it('中文长句拆成二元组，能被记忆里的短词命中', () => {
    const terms = queryTerms('这周三还去打球吗')
    expect(terms).toContain('打球')
    expect(terms).toContain('周三')
  })

  it('短中文词整体保留，不拆成单字', () => {
    expect(queryTerms('咖啡')).toEqual(['咖啡'])
  })

  it('拉丁单词排在前面，不会被中文二元组挤掉', () => {
    expect(queryTerms('最近在学 Rust 和 TypeScript')[0]).toBe('rust')
  })

  it('空查询切不出检索词', () => {
    expect(queryTerms('   ')).toEqual([])
  })

  it('检索词数量有上限', () => {
    expect(queryTerms('这是一段很长很长很长很长的话', 4)).toHaveLength(4)
  })
})

describe('整理批次的字符预算', () => {
  const line = (i: number, size: number) => ({ seq: i, content: `${i}号`.padEnd(size, '字') })

  it('整批超预算时只取最早的几条，剩下的留到下一批', () => {
    const rows = Array.from({ length: 60 }, (_, i) => line(i, 400))
    const kept = trimTranscript(rows)
    expect(kept.length).toBeLessThan(60)
    expect(kept[0]!.seq).toBe(0)
    // 从旧到新裁，游标才能顺着往前推；从尾部裁会把中间那段永久跳过
    expect(kept[kept.length - 1]!.seq).toBe(kept.length - 1)
  })

  it('默认批次在预算内，不裁', () => {
    const rows = Array.from({ length: MEMORY_COMPACT.messagesSinceCompact }, (_, i) => line(i, 100))
    expect(trimTranscript(rows)).toHaveLength(rows.length)
  })

  it('预算再紧也至少留一整批，否则触发阈值永远够不到', () => {
    const rows = Array.from({ length: 40 }, (_, i) => line(i, 5000))
    expect(trimTranscript(rows).length).toBeGreaterThanOrEqual(MEMORY_COMPACT.messagesSinceCompact)
  })

  it('单条消息渲染时截断，粘贴的长文不会占满整段原文', () => {
    const text = transcriptLine('阿岚', '啊'.repeat(2000))
    expect(text.length).toBeLessThanOrEqual(MEMORY_COMPACT.transcriptCharsPerMessage + 3)
    expect(text.startsWith('阿岚：')).toBe(true)
  })
})
