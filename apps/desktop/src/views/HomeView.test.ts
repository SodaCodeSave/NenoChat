import { describe, expect, it } from 'vitest'
import source from './HomeView.vue?raw'

describe('主页无联系人引导', () => {
  it('联系人加载完成且为空时显示创建 AI 角色卡片', () => {
    expect(source).toContain("import { useContactsStore } from '@/stores/contacts'")
    expect(source).toContain('const noContacts = computed(() => !contacts.loading && contacts.friends.length === 0)')
    expect(source).toContain('v-if="noContacts"')
    expect(source).toContain('还没有联系人')
    expect(source).toContain('创建 AI 角色，立刻开始一段对话')
  })

  it('卡片的按钮直接跳转新建角色页', () => {
    expect(source).toContain('@click="router.push(\'/persona/new\')"')
  })
})
