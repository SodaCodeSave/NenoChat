import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const source = readFileSync(new URL('./ConversationView.vue', import.meta.url), 'utf8')

describe('聊天错误展示', () => {
  it('有对应气泡的失败只显示在原处，否则显示会话内错误栏', () => {
    expect(source).toContain('const aiError = computed(() => failedReply.value')
    expect(source).toContain('ai.lastErrorConversationId === conversationId.value')
    expect(source).toContain('<ErrorText :error="aiError" />')
    expect(source).toContain('<ErrorText v-if="failedReply" :error="failedReply.error"')
  })

  it('发送失败保留原始异常，避免解释重复拼接', () => {
    expect(source).toContain('sendError.value = e ?? reason')
  })

  it('新一轮发送先清掉上一轮错误', () => {
    expect(source).toContain('sendError.value = null')
  })
})
