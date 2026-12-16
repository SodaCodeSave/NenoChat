// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useUiStore } from './ui'

beforeEach(() => {
  localStorage.clear()
  setActivePinia(createPinia())
})

describe('会话侧栏宽度偏好', () => {
  it('默认展开到 320px，并兼容旧版收起偏好', () => {
    expect(useUiStore().conversationListWidth).toBe(320)

    localStorage.setItem('nenochat.conversationListCollapsed', 'true')
    setActivePinia(createPinia())
    const ui = useUiStore()
    expect(ui.conversationListWidth).toBe(72)
    expect(ui.conversationListCollapsed).toBe(true)
    expect(ui.conversationListHidden).toBe(false)
  })

  it('拖动宽度持久化，工具按钮在头像栏与展开态间切换', () => {
    const ui = useUiStore()
    ui.setConversationListWidth(184)
    expect(localStorage.getItem('nenochat.conversationListWidth')).toBe('184')
    expect(ui.conversationListCollapsed).toBe(false)

    ui.toggleConversationList()
    expect(ui.conversationListWidth).toBe(72)
    expect(ui.conversationListCollapsed).toBe(true)

    ui.toggleConversationList()
    expect(ui.conversationListWidth).toBe(320)
  })

  it('拖动中的临时宽度不写 localStorage，松开后一次保存', () => {
    const ui = useUiStore()
    ui.setConversationListWidth(218, false)
    expect(ui.conversationListWidth).toBe(218)
    expect(localStorage.getItem('nenochat.conversationListWidth')).toBeNull()

    ui.setConversationListWidth(208)
    expect(localStorage.getItem('nenochat.conversationListWidth')).toBe('208')
  })

  it('隐藏后仍可从工具按钮恢复头像栏', () => {
    const ui = useUiStore()
    ui.setConversationListWidth(0)
    expect(ui.conversationListHidden).toBe(true)
    expect(localStorage.getItem('nenochat.conversationListWidth')).toBe('0')

    ui.toggleConversationList()
    expect(ui.conversationListWidth).toBe(72)
    expect(ui.conversationListHidden).toBe(false)
  })
})
