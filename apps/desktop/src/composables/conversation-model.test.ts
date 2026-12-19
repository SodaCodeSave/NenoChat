import { describe, expect, it } from 'vitest'
import { describeChatModel } from './conversation-model'

const provider = { id: 'default', model: 'default-chat' }
const inherited = { providerId: null, modelOverride: null }
const personal = { enabled: false }

describe('会话设置中的当前模型', () => {
  it('无角色覆盖时显示实际发送请求的默认供应商主模型', () => {
    expect(describeChatModel(inherited, provider, personal, false)).toEqual({
      label: 'default-chat',
      hint: '跟随全局 · 默认服务商',
      source: 'global',
    })
  })

  it('单独配置模型或选定供应商均属于角色设置', () => {
    expect(describeChatModel({ ...inherited, modelOverride: 'role-chat' }, provider, personal, false))
      .toEqual({ label: 'role-chat', hint: '角色专用', source: 'role' })
    expect(describeChatModel({ ...inherited, providerId: 'default' }, provider, personal, false).source)
      .toBe('role')
    expect(describeChatModel({ ...inherited, providerId: 'deleted' }, provider, personal, false).source)
      .toBe('global')
  })

  it('服务端共享模式不显示客户端自己的供应商模型', () => {
    expect(describeChatModel(inherited, provider, { enabled: true, defaultProviderModel: 'share' }, false))
      .toEqual({ label: 'share', hint: '服务器统一配置', source: 'shared' })
    expect(describeChatModel({ ...inherited, modelOverride: 'role-chat' }, provider,
      { enabled: true, defaultProviderModel: 'share' }, false).label).toBe('role-chat')
    expect(describeChatModel(inherited, provider, { enabled: true }, false).label).toBe('服务器统一配置')
  })

  it('请求未完成或失败不猜测模型，没有供应商则提示未配置', () => {
    expect(describeChatModel(inherited, provider, null, true).label).toBe('读取中…')
    expect(describeChatModel(inherited, provider, null, false).label).toBe('暂无法确认')
    expect(describeChatModel(inherited, null, personal, false).label).toBe('未配置')
  })
})
