import { describe, expect, it } from 'vitest'
import navRail from './NavRail.vue?raw'
import titleBar from './TitleBar.vue?raw'
import icon from '@/components/ui/Icon.vue?raw'
import appearance from '@/components/settings/sections/AppearanceSettings.vue?raw'
import uiStore from '@/stores/ui?raw'
import { iconComponents } from '@/components/ui/icons'

describe('导航栏菜单文字开关', () => {
  it('文字受设置项控制，关掉后不再渲染', () => {
    expect(navRail).toContain('v-if="ui.showNavLabels && item.lines"')
    expect(navRail).toContain('v-else-if="ui.showNavLabels" class="mt-0.5 text-[10px] leading-none"')
  })

  it('栏宽随文字开关在 64 与 56 之间切换，且带宽度过渡', () => {
    expect(navRail).toContain(":class=\"ui.showNavLabels ? 'w-[64px]' : 'w-[56px]'\"")
    expect(navRail).toContain('transition-[width]')
    // 顶栏品牌区与导航栏同宽，收窄后不能留缝
    expect(titleBar).toContain(":class=\"ui.showNavLabels ? 'w-16' : 'w-14'\"")
  })

  it('菜单按钮宽高固定，隐藏文字时图标仍然居中', () => {
    expect(navRail).toContain('flex h-11 w-11 flex-col items-center justify-center')
    expect(navRail).not.toContain('h-11 w-full')
  })

  it('设置项写进 UI store 并持久化到 localStorage', () => {
    expect(uiStore).toContain("const NAV_LABELS_KEY = 'nenochat.showNavLabels'")
    expect(uiStore).toContain("localStorage.getItem(NAV_LABELS_KEY) !== 'false'")
    expect(uiStore).toContain('function setShowNavLabels(next: boolean): void')
    expect(uiStore).toContain('localStorage.setItem(NAV_LABELS_KEY, String(next))')
  })

  it('外观设置里有一个「显示菜单文字」开关', () => {
    expect(appearance).toContain('label="显示菜单文字"')
    expect(appearance).toContain(':model-value="ui.showNavLabels"')
    expect(appearance).toContain('@update:model-value="ui.setShowNavLabels"')
  })
})

describe('头像位置设置', () => {
  it('位置偏好写进 UI store 并持久化到 localStorage，默认在上方', () => {
    expect(uiStore).toContain("const AVATAR_POSITION_KEY = 'nenochat.avatarPosition'")
    expect(uiStore).toContain("function readAvatarPosition(raw: string | null): AvatarPosition {")
    expect(uiStore).toContain("AVATAR_POSITIONS.includes(raw as AvatarPosition) ? (raw as AvatarPosition) : 'top'")
    expect(uiStore).toContain('function setAvatarPosition(next: AvatarPosition): void {')
    expect(uiStore).toContain('localStorage.setItem(AVATAR_POSITION_KEY, next)')
  })

  it('顶部头像只在「上方」模式渲染', () => {
    expect(navRail).toContain('v-if="ui.avatarPosition === \'top\'"')
  })

  it('「下方」模式：底部头像替代搜索、主题与设置图标', () => {
    expect(navRail).toContain('<template v-if="ui.avatarPosition === \'top\'">')
    expect(navRail).toContain('v-else ref="avatarButton"')
    // 三个工具图标收进上方分支，下方模式不再渲染
    const topBranch = navRail.split('<template v-if="ui.avatarPosition === \'top\'">')[1]?.split('</template>')[0] ?? ''
    expect(topBranch).toContain('搜索（Ctrl+K）')
    expect(topBranch).toContain('ui.toggleTheme()')
    expect(topBranch).toContain("activeKey === 'settings'")
  })

  it('「下方」模式点击头像弹出账号信息小窗，显示名称与 ID', () => {
    expect(navRail).toContain('function toggleProfile(): void {')
    expect(navRail).toContain('<Teleport to="body">')
    expect(navRail).toContain('{{ auth.user?.displayName ?? \'我\' }}')
    expect(navRail).toContain('{{ auth.user?.id }}')
    // 弹窗挂在 body 上，避免被布局的 overflow-hidden 裁切
    expect(navRail).toContain('class="animate-rise-in fixed z-50 w-[176px]')
  })

  it('弹窗里提供搜索与设置入口，点击后先收起弹窗', () => {
    expect(navRail).toContain('function openSearch(): void {')
    expect(navRail).toContain('function openSettings(): void {')
    expect(navRail).toContain('ui.commandOpen = true')
    expect(navRail).toContain("router.push('/settings')")
    expect(navRail).toContain('@click="openSearch"')
    expect(navRail).toContain('@click="openSettings"')
    // 两个入口都先把弹窗关掉：openSearch/openSettings 内各有一次 profileOpen 置 false
    expect(navRail.match(/profileOpen\.value = false/g)?.length).toBeGreaterThanOrEqual(3)
  })

  it('外观设置里提供头像位置选项', () => {
    expect(appearance).toContain('label="头像位置"')
    expect(appearance).toContain(':model-value="ui.avatarPosition"')
    expect(appearance).toContain('@update:model-value="ui.setAvatarPosition($event as AvatarPosition)"')
  })
})

describe('导航栏选中态', () => {
  it('选中态由独立高亮块滑动承担，按钮只保留主题色文字', () => {
    expect(navRail).not.toContain('shadow-sm')
    expect(navRail).toContain('class="nav-indicator"')
    expect(navRail).toContain('indicatorStyle')
    expect(navRail).toContain("activeKey === item.key\n          ? 'text-accent'")
    expect(navRail).not.toContain("'bg-selected text-accent'")
  })

  it('选中时切实心图标，未选中保持线性', () => {
    expect(navRail).toContain(':filled="activeKey === item.key"')
    expect(icon).toContain('props.filled ? \'fill\' : \'regular\'')
    expect(icon).toContain(':weight="weight"')
  })

  it('设置页把选中态给底部设置按钮，而不是顶部的消息', () => {
    expect(navRail).toContain("if (route.path.startsWith('/settings') || route.path.startsWith('/persona')) return 'settings'")
    expect(navRail).toContain(":filled=\"activeKey === 'settings'\"")
    expect(navRail).toContain("activeKey === 'settings'")
    expect(iconComponents.settings, 'settings').toBeTruthy()
  })

  it('三个菜单图标都有对应的图标组件', () => {
    for (const name of ['message', 'users', 'compass'] as const) {
      expect(iconComponents[name], name).toBeTruthy()
    }
  })
})

describe('窗口与侧边栏图标动效', () => {
  it('最大化图标放大、还原图标缩小，符合各自行为', () => {
    expect(titleBar).toContain(":name=\"maximized ? 'restore' : 'maximize'\"")
    expect(titleBar).toContain(":motion=\"maximized ? 'shrink' : 'scale'\"")
    expect(titleBar).toContain('<Icon name="minus" :size="16" motion="shrink" />')
  })

  it('收起会话列表的图标向左滑一下', () => {
    expect(navRail).toContain('<Icon name="panelRight" :size="18" motion="slide-left" />')
    expect(navRail).toContain("? '显示会话列表'")
    expect(navRail).toContain("? '展开会话列表'")
    expect(navRail).toContain('v-if="isChatArea && (ui.conversationListWidth === 72 || ui.conversationListHidden)"')
  })
})
