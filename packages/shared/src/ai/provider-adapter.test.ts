import { describe, expect, it } from 'vitest'
import type { ChatMessage } from './prompt'
import {
  NO_SYSTEM_ROLE_PROFILE,
  OPENAI_COMPATIBLE_PROFILE,
  REASONING_MODEL_PROFILE,
  packProviderMessages,
  resolveProviderProfile,
} from './provider-adapter'

const conversation: ChatMessage[] = [
  { role: 'system', content: '全局提示词' },
  { role: 'system', content: '角色设定' },
  { role: 'user', content: '在吗' },
  { role: 'assistant', content: '在的' },
  { role: 'system', content: '历史后指令' },
  { role: 'user', content: '今天好累' },
]

describe('Provider 消息装箱', () => {
  it('标准 OpenAI 兼容端点：合并相邻 system，顺序与内容都不变', () => {
    const packed = packProviderMessages(conversation, OPENAI_COMPATIBLE_PROFILE)

    expect(packed.map((message) => message.role)).toEqual([
      'system',
      'user',
      'assistant',
      'system',
      'user',
    ])
    expect(packed[0]!.content).toBe('全局提示词\n\n角色设定')
    // 历史后指令仍在自己原来的位置，没有被搬到开头
    expect(packed[3]!.content).toBe('历史后指令')
  })

  it('推理模型：改成 developer 且把所有 system 上提到开头，一个字段都不丢', () => {
    const packed = packProviderMessages(conversation, REASONING_MODEL_PROFILE)

    expect(packed[0]!.role).toBe('developer')
    expect(packed.filter((message) => message.role === 'system')).toHaveLength(0)
    const head = String(packed[0]!.content)
    expect(head).toContain('全局提示词')
    expect(head).toContain('角色设定')
    expect(head).toContain('历史后指令')
    // 非 system 消息保持原顺序
    expect(packed.slice(1).map((message) => message.role)).toEqual(['user', 'assistant', 'user'])
  })

  it('没有 system 角色的端点：系统内容变成首条 user 的前缀', () => {
    const packed = packProviderMessages(conversation, NO_SYSTEM_ROLE_PROFILE)

    expect(packed).toHaveLength(3)
    expect(packed[0]!.role).toBe('user')
    expect(String(packed[0]!.content)).toContain('【系统设定】')
    expect(String(packed[0]!.content)).toContain('历史后指令')
    expect(String(packed[0]!.content)).toContain('在吗')
  })

  it('只有系统消息时也能装箱，不会生成空对话', () => {
    const packed = packProviderMessages([{ role: 'system', content: '只有设定' }], NO_SYSTEM_ROLE_PROFILE)
    expect(packed).toHaveLength(1)
    expect(packed[0]!.role).toBe('user')
    expect(String(packed[0]!.content)).toContain('只有设定')
  })

  it('工具轮次不参与合并：tool_calls 与 tool_call_id 必须一一对应', () => {
    const withTools: ChatMessage[] = [
      { role: 'system', content: '规则' },
      { role: 'user', content: '帮我查天气' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'weather', arguments: '{}' } }],
      },
      { role: 'tool', content: '晴', tool_call_id: 'call_1' },
      { role: 'assistant', content: '今天晴。' },
    ]

    const packed = packProviderMessages(withTools, OPENAI_COMPATIBLE_PROFILE)
    expect(packed.map((message) => message.role)).toEqual(['system', 'user', 'assistant', 'tool', 'assistant'])
    expect(packed[2]!.tool_calls?.[0]?.id).toBe('call_1')
    // 空 content 必须保持 null，不能退化成空串
    expect(packed[2]!.content).toBeNull()
    expect(packed[3]!.tool_call_id).toBe('call_1')
  })

  it('null content 的 assistant 轮次不会被相邻消息合并掉', () => {
    const messages: ChatMessage[] = [
      { role: 'user', content: '查天气' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [{ id: 'call_9', type: 'function', function: { name: 'weather', arguments: '{}' } }],
      },
      { role: 'tool', content: '晴', tool_call_id: 'call_9' },
    ]
    const packed = packProviderMessages(messages, REASONING_MODEL_PROFILE)
    // 推理模型会把 system 上提，但工具轮次的结构不能被打散
    expect(packed.map((message) => message.role)).toEqual(['user', 'assistant', 'tool'])
    expect(packed[1]!.content).toBeNull()
  })

  it('多模态分片不参与合并，图片原样保留', () => {
    const messages: ChatMessage[] = [
      { role: 'user', content: '看这张图' },
      { role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,xx' } }] },
    ]
    const packed = packProviderMessages(messages, OPENAI_COMPATIBLE_PROFILE)
    expect(packed).toHaveLength(2)
    expect(Array.isArray(packed[1]!.content)).toBe(true)
  })

  it('不修改入参', () => {
    const input: ChatMessage[] = [
      { role: 'system', content: 'a' },
      { role: 'system', content: 'b' },
    ]
    packProviderMessages(input, OPENAI_COMPATIBLE_PROFILE)
    expect(input).toHaveLength(2)
  })
})

describe('Provider profile 推断', () => {
  it('推理模型走 developer + 上提，其余走标准形态', () => {
    expect(resolveProviderProfile({ model: 'o3-mini' }).id).toBe(REASONING_MODEL_PROFILE.id)
    expect(resolveProviderProfile({ model: 'gpt-6-luna' }).id).toBe(REASONING_MODEL_PROFILE.id)
    expect(resolveProviderProfile({ model: 'kimi-k3.1-pro' }).id).toBe(OPENAI_COMPATIBLE_PROFILE.id)
    expect(resolveProviderProfile({ model: 'deepseek-flash' }).id).toBe(OPENAI_COMPATIBLE_PROFILE.id)
    expect(resolveProviderProfile({}).id).toBe(OPENAI_COMPATIBLE_PROFILE.id)
    // 名字里带 o 但不在推理模型族的，不要误判
    expect(resolveProviderProfile({ model: 'openchat-7b' }).id).toBe(OPENAI_COMPATIBLE_PROFILE.id)
  })
})
