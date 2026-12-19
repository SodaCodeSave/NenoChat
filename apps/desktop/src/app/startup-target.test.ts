import { describe, expect, it } from 'vitest'
import { startupTargetPath, type StartupTargetContext } from './startup-target'

function ctx(overrides: Partial<StartupTargetContext> = {}): StartupTargetContext {
  return {
    roleplayEnabled: true,
    nenoWorldEnabled: true,
    conversationIds: new Set(['c-ai-1', 'c-ai-2']),
    ...overrides,
  }
}

describe('启动落点解析', () => {
  it('未设置或空值一律回退，不落到任何页面', () => {
    expect(startupTargetPath(null, ctx())).toBeNull()
    expect(startupTargetPath(undefined, ctx())).toBeNull()
    expect(startupTargetPath('', ctx())).toBeNull()
  })

  it('页面落点翻译成对应路由', () => {
    expect(startupTargetPath('page:messages', ctx())).toBe('/')
    expect(startupTargetPath('page:contacts', ctx())).toBe('/contacts')
    expect(startupTargetPath('page:moments', ctx())).toBe('/moments')
    expect(startupTargetPath('page:world', ctx())).toBe('/world')
  })

  it('角色扮演关掉后通讯录、动态与世界不可达，只有消息首页保留', () => {
    const agent = ctx({ roleplayEnabled: false })
    expect(startupTargetPath('page:messages', agent)).toBe('/')
    expect(startupTargetPath('page:contacts', agent)).toBeNull()
    expect(startupTargetPath('page:moments', agent)).toBeNull()
    expect(startupTargetPath('page:world', agent)).toBeNull()
  })

  it('世界关掉后只挡掉世界页，不影响其它页面', () => {
    const noWorld = ctx({ nenoWorldEnabled: false })
    expect(startupTargetPath('page:world', noWorld)).toBeNull()
    expect(startupTargetPath('page:messages', noWorld)).toBe('/')
    expect(startupTargetPath('page:contacts', noWorld)).toBe('/contacts')
  })

  it('AI 落点只在会话仍存在时进入对应私聊', () => {
    expect(startupTargetPath('ai:c-ai-2', ctx())).toBe('/c/c-ai-2')
    expect(startupTargetPath('ai:c-deleted', ctx())).toBeNull()
  })

  it('AI 落点不受模式开关影响，只要会话可见就能进', () => {
    expect(startupTargetPath('ai:c-ai-1', ctx({ roleplayEnabled: false, nenoWorldEnabled: false }))).toBe('/c/c-ai-1')
  })

  it('格式非法的落点一律回退', () => {
    expect(startupTargetPath('page:unknown', ctx())).toBeNull()
    expect(startupTargetPath('ai:', ctx())).toBeNull()
    expect(startupTargetPath('garbage', ctx())).toBeNull()
  })
})
