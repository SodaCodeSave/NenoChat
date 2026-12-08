import { describe, expect, it } from 'vitest'
import { MessageType, SenderType, type Message } from '@nenochat/shared'
import { hasIncomingMessage } from './chat-scroll'

function message(id: string, senderId: string | null): Message {
  return {
    id,
    conversationId: 'c1',
    senderId,
    senderType: SenderType.User,
    type: MessageType.Text,
    content: '',
    seq: Number(id),
    createdAt: 0,
    updatedAt: 0,
  }
}

describe('新消息是否来自他人', () => {
  it('只看新增区间，不把历史消息算进来', () => {
    const messages = [message('1', 'me'), message('2', 'other')]
    expect(hasIncomingMessage(messages, 2, 'me')).toBe(false)
    expect(hasIncomingMessage(messages, 1, 'me')).toBe(true)
  })

  it('自己发的消息不触发曲线', () => {
    const messages = [message('1', 'me'), message('2', 'me')]
    expect(hasIncomingMessage(messages, 1, 'me')).toBe(false)
  })

  it('没有当前用户 id 时，任何新消息都算他人消息', () => {
    const messages = [message('1', 'other')]
    expect(hasIncomingMessage(messages, 0, undefined)).toBe(true)
  })

  it('无发送者的系统消息也算他人消息', () => {
    const messages = [message('1', null)]
    expect(hasIncomingMessage(messages, 0, 'me')).toBe(true)
  })

  it('起始位置为负数时从第一条开始看', () => {
    const messages = [message('1', 'me'), message('2', 'other')]
    expect(hasIncomingMessage(messages, -1, 'me')).toBe(true)
  })
})
