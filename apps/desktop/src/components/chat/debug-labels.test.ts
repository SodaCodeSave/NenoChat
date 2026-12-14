import { describe, expect, it } from 'vitest'
import type { AiGenerationDebug } from '@nenochat/shared'
import { formatDuration, generationDebugText, oneLineError } from './debug-labels'

const base: AiGenerationDebug = {
  generationId: 'g1',
  conversationId: 'c1',
  status: 'done',
  error: null,
  model: 'gpt-x',
  providerName: 'OpenAI',
  personaName: '小禾',
  startedAt: 1000,
  finishedAt: 5200,
  elapsedMs: 4200,
  firstTokenMs: 850,
  calls: 2,
  promptTokens: 1200,
  completionTokens: 300,
  cachedTokens: 600,
  hitRate: 0.5,
  toolCalls: [
    {
      name: 'generate_image',
      args: '{"prompt":"一只猫"}',
      status: 'done',
      detail: null,
      createdAt: 1100,
    },
    {
      name: 'web_search',
      args: '{"q":"天气"}',
      status: 'error',
      detail: '上游 500：\n服务不可用，请稍后再试',
      createdAt: 1200,
    },
  ],
  imagePrompts: ['一只猫'],
}

describe('formatDuration', () => {
  it('毫秒与秒分别格式化', () => {
    expect(formatDuration(850)).toBe('850ms')
    expect(formatDuration(4200)).toBe('4.2s')
    expect(formatDuration(65000)).toBe('1m5s')
    expect(formatDuration(null)).toBe('-')
  })
})

describe('oneLineError', () => {
  it('取首行并按字数截断', () => {
    expect(oneLineError('上游 500：\n服务不可用')).toBe('上游 500：')
    expect(oneLineError('abcdefghijklmnop', 8)).toBe('abcdefgh…')
    expect(oneLineError(null)).toBe('')
  })
})

describe('generationDebugText', () => {
  it('包含模型/服务商/耗时/首字延迟与 token 汇总', () => {
    const text = generationDebugText(base)
    expect(text).toContain('小禾')
    expect(text).toContain('gpt-x')
    expect(text).toContain('(OpenAI)')
    expect(text).toContain('耗时 4.2s')
    expect(text).toContain('首字 850ms')
    expect(text).toContain('缓存 50%')
  })

  it('列出工具调用与生图提示词', () => {
    const text = generationDebugText(base)
    expect(text).toContain('generate_image (done) {"prompt":"一只猫"}')
    expect(text).toContain('web_search (error)')
    expect(text).toContain('服务不可用，请稍后再试')
    expect(text).toContain('生图提示词：')
    expect(text).toContain('  - 一只猫')
  })

  it('无工具无图片时不输出对应段落', () => {
    const text = generationDebugText({ ...base, toolCalls: [], imagePrompts: [] })
    expect(text).not.toContain('工具调用：')
    expect(text).not.toContain('生图提示词：')
  })
})
