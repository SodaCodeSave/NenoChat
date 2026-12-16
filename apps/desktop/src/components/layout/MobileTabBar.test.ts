import { describe, expect, it } from 'vitest'
import tabBar from './MobileTabBar.vue?raw'
import icon from '@/components/ui/Icon.vue?raw'
import uiStore from '@/stores/ui?raw'
import navRail from '@/components/layout/NavRail.vue?raw'
import appearance from '@/components/settings/sections/AppearanceSettings.vue?raw'
import { iconComponents } from '@/components/ui/icons'

describe('手机端底栏与侧边栏同款行为', () => {
  it('菜单文字复用侧边栏的「显示菜单文字」开关，关掉后不再渲染', () => {
    expect(tabBar).toContain('v-if="ui.showNavLabels" class="text-[11px] leading-none"')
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
    expect(icon).toContain('props.filled ? \'fill\' : \'regular\'')
  })

  it('四个菜单图标都有对应的图标组件', () => {
    for (const name of ['message', 'users', 'compass', 'user'] as const) {
      expect(iconComponents[name], name).toBeTruthy()
    }
  })

  it('隐藏文字后仍有可读的无障碍名称，角标跟着图标走', () => {
    expect(tabBar).toContain(':aria-label="tab.label"')
    // 角标挂在图标容器上，图标居中时不会飘到按钮角落
    expect(tabBar).toContain('<span class="relative grid place-items-center">')
  })
})

describe('导航按钮自定义', () => {
  it('ui store 用一份本地偏好记录一级导航可见项', () => {
    expect(uiStore).toContain("const NAV_VISIBILITY_KEY = 'nenochat.visibleNav'")
    expect(uiStore).toContain("type PrimaryNavKey = 'messages' | 'contacts' | 'moments'")
    expect(uiStore).toContain('function setNavVisible(')
    expect(uiStore).toContain("item === 'messages' || picked.has(item)")
  })

  it('桌面侧栏按偏好过滤一级导航，底部工具区不受影响', () => {
    // NenoWorld 是独立观察入口，不参与消息/通讯录/动态那套可见性开关，
    // 但它自己有总开关：关掉之后整个入口都不出现
    expect(navRail).toContain("if (item.key === 'world') return ui.nenoWorldEnabled")
    expect(navRail).toContain('v-for="item in visibleItems"')
    expect(navRail).toContain('v-if="isChatArea && (ui.conversationListWidth === 72 || ui.conversationListHidden)"')
  })

  it('手机底栏过滤未保留的导航项，我的（设置）入口固定', () => {
    expect(tabBar).toContain('if (tab.navKey === null) return true')
    // 动态属于扮演玩法：关掉扮演后底栏不出现
    expect(tabBar).toContain("if (tab.navKey === 'moments' && !ui.roleplayEnabled) return false")
    expect(tabBar).toContain('return ui.visibleNav.includes(tab.navKey)')
    expect(tabBar).toContain('v-for="tab in visibleTabs"')
    expect(tabBar).toContain("{ key: 'me', navKey: null,")
  })

  it('侧边栏设置卡片并入通讯录与动态开关，两端共用同一偏好', () => {
    expect(appearance).toContain('label="显示通讯录"')
    expect(appearance).toContain('label="显示动态"')
    expect(appearance).toContain("ui.setNavVisible('contacts', $event)")
    expect(appearance).toContain("ui.setNavVisible('moments', $event)")
  })
})
