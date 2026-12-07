import { describe, expect, it } from 'vitest'
import source from './ConversationList.vue?raw'

describe('会话列表顶部加号', () => {
  it('手机端和桌面端都改为创建 AI 角色', () => {
    expect(source).toContain('function createPersona(): void {')
    expect(source).toContain("router.push('/persona/new')")
    expect(source).toContain('label="创建 AI 角色"')
    expect(source.match(/label="创建 AI 角色"/g)).toHaveLength(2)
  })

  it('不再挂新建会话弹窗，空列表提示指向创建角色', () => {
    expect(source).not.toContain('NewChatDialog')
    expect(source).not.toContain('dialogOpen')
    expect(source).toContain('还没有会话，创建 AI 角色开始聊天吧')
  })
})
