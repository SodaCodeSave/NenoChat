import { describe, expect, it } from 'vitest'
import type { Message } from '@nenochat/shared'
import { canEditMessage } from './message-edit'

const message = (patch: Partial<Message>): Message => ({ id: 'm', type: 'text', senderId: 'u', senderType: 'user', ...patch }) as Message

describe('消息编辑权限', () => {
  it('允许编辑本人文本与本人 AI 会话中的 AI / NPC 文本', () => {
    expect(canEditMessage(message({}), 'u', false, new Set())).toBe(true)
    expect(canEditMessage(message({ senderId: null, senderType: 'ai' }), 'u', true, new Set())).toBe(true)
    expect(canEditMessage(message({ senderId: null, senderType: 'actor' }), 'u', true, new Set())).toBe(true)
  })
  it('群聊只允许编辑拥有的 AI 角色，且不能编辑图片、撤回或未发送消息', () => {
    const ai = message({ senderId: 'bot', senderType: 'ai', meta: { ai: { personaId: 'p' } } as Message['meta'] })
    expect(canEditMessage(ai, 'u', false, new Set(['p']))).toBe(true)
    expect(canEditMessage(ai, 'u', false, new Set())).toBe(false)
    expect(canEditMessage(message({ type: 'image' }), 'u', true, new Set())).toBe(false)
    expect(canEditMessage(message({ deletedAt: 1 }), 'u', true, new Set())).toBe(false)
    expect(canEditMessage(message({ localStatus: 'pending' }), 'u', true, new Set())).toBe(false)
  })
})
