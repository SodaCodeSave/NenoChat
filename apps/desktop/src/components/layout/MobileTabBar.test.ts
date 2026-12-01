import { describe, expect, it } from 'vitest'
import tabBar from './MobileTabBar.vue?raw'
import icon from '@/components/ui/Icon.vue?raw'
import uiStore from '@/stores/ui?raw'
import { iconFilledPaths } from '@/components/ui/icons'

describe('手机端底栏与侧边栏同款行为', () => {
  it('菜单文字复用侧边栏的「显示菜单文字」开关，关掉后不再渲染', () => {
    expect(tabBar).toContain('v-if="ui.showNavLabels" class="text-[10.5px] leading-none"')
    // 开关来自同一个 ui store 字段，不再单独存一份偏好
    expect(uiStore).toContain("const NAV_LABELS_KEY = 'nenochat.showNavLabels'")
  })

  it('隐藏文字后图标放大并居中，按钮仍保持整条底栏高度', () => {
    expect(tabBar).toContain(":size=\"ui.showNavLabels ? 21 : 23\"")
    expect(tabBar).toContain("ui.showNavLabels ? 'gap-0.5' : ''")
    expect(tabBar).toContain('h-[var(--mobile-tab-h)]')
  })

  it('选中时图标切实心并沿用主题色', () => {
    expect(tabBar).toContain(':filled="active === tab.key"')
    expect(tabBar).toContain("active === tab.key ? 'text-accent' : 'text-muted'")
    expect(icon).toContain('iconFilledPaths[props.name]')
  })

  it('四个菜单图标都备了可填充路径', () => {
    for (const name of ['message', 'users', 'compass', 'user'] as const) {
      const filled = iconFilledPaths[name]
      expect(filled, name).toBeTruthy()
      expect(filled, name).toContain('Z')
    }
  })

  it('隐藏文字后仍有可读的无障碍名称，角标跟着图标走', () => {
    expect(tabBar).toContain(':aria-label="tab.label"')
    // 角标挂在图标容器上，图标居中时不会飘到按钮角落
    expect(tabBar).toContain('<span class="relative grid place-items-center">')
  })
})
