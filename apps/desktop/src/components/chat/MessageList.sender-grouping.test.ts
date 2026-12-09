import { describe, expect, it } from 'vitest'
import listSource from './MessageList.vue?raw'

/**
 * 只比 senderId 会把「周叔（actor）」「小禾（ai）」「旁白（system）」并成同一人：
 * 三者的 senderId 都是 null，于是第二条起不显示名字，最后混成一条「未知用户」。
 */
describe('消息分组按发送者身份判定', () => {
  it('同时比较 senderType 与 actor id', () => {
    expect(listSource).toContain('prev.senderType === message.senderType')
    expect(listSource).toContain('message.meta?.actor?.id')
  })

  it('旁白不参与分组', () => {
    expect(listSource).toContain("message.type !== 'system'")
  })
})
