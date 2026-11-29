import { describe, expect, it } from 'vitest'
import {
  compareRanked,
  parsePayload,
  scoreMemory,
  scopesFor,
  textRelevance,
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
