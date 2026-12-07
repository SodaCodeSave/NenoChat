import { describe, expect, it } from 'vitest'
import source from './ContactsView.vue?raw'

describe('通讯录右上角入口', () => {
  it('加号改为创建 AI 角色并跳转新建页', () => {
    expect(source).toContain('title="创建 AI 角色"')
    expect(source).toContain('@click="router.push(\'/persona/new\')"')
    expect(source).toContain('创建 AI 角色')
  })

  it('已有角色加入通讯录的入口保留在联系人分组', () => {
    expect(source).toContain('添加已有 AI 角色')
    expect(source).toContain('@click="showPersonaPicker = !showPersonaPicker"')
    expect(source).toContain('我的 AI 角色')
  })
})
