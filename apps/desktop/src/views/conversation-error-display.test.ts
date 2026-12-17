import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const source = readFileSync(new URL('./ConversationView.vue', import.meta.url), 'utf8')

describe('聊天错误展示', () => {
  it('错误栏合并发送失败与流式生成错误', () => {
    expect(source).toContain('const aiError = computed(() => sendError.value ?? ai.lastError)')
    expect(source).toContain('<ErrorText :error="aiError" />')
  })

  it('发送失败保留原始异常，避免解释重复拼接', () => {
    expect(source).toContain('sendError.value = e ?? reason')
  })

  it('新一轮发送先清掉上一轮错误', () => {
    expect(source).toContain('sendError.value = null')
  })
})
