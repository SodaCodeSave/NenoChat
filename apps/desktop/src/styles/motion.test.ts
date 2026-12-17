import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import appSource from '@/App.vue?raw'
import navRail from '@/components/layout/NavRail.vue?raw'
import tabBar from '@/components/layout/MobileTabBar.vue?raw'
import messageInput from '@/components/chat/MessageInput.vue?raw'
import messageList from '@/components/chat/MessageList.vue?raw'
import conversationList from '@/components/layout/ConversationList.vue?raw'
import settingsView from '@/views/SettingsView.vue?raw'
import worldMap from '@/views/WorldMapView.vue?raw'
import badge from '@/components/ui/Badge.vue?raw'
import { navTier, navTransitionName } from '@/app/nav-transition'
import { computeFlipMoves, FLIP_DURATION, FLIP_EASING } from '@/composables/flip'

const styles = readFileSync(new URL('./index.css', import.meta.url), 'utf8')
const design = readFileSync(new URL('../../../../DESIGN.md', import.meta.url), 'utf8')

describe('结构转场令牌', () => {
  it('页面转场与重排各自有令牌，曲线是缓出的四段贝塞尔', () => {
    expect(styles).toContain('--dur-page: 180ms')
    expect(styles).toContain('--shift-page: 8px')
    expect(styles).toContain('--ease-page: cubic-bezier(0.22, 1, 0.36, 1)')
    expect(styles).toContain('--dur-reorder: 260ms')
  })

  it('一级导航转场只做进入，方向由左右位移区分', () => {
    expect(styles).toMatch(/\.nav-forward-enter-active,\s*\.nav-back-enter-active\s*\{/)
    expect(styles).toMatch(/\.nav-forward-enter-from\s*\{[^}]*translateX\(var\(--shift-page\)\)/)
    expect(styles).toMatch(/\.nav-back-enter-from\s*\{[^}]*translateX\(calc\(var\(--shift-page\) \* -1\)\)/)
    expect(styles).not.toContain('.nav-forward-leave-active')
  })

  it('减少动效规则仍然压平所有动画与过渡', () => {
    expect(styles).toContain('@media (prefers-reduced-motion: reduce)')
    expect(styles).toContain("[data-reduce-motion='true'] *")
  })

  it('DESIGN.md 同步放宽后的分层规则', () => {
    expect(design).toContain('动效分层')
    expect(design).toContain('nav-forward')
    expect(design).toContain('FLIP')
    expect(design).not.toContain('时长 100–180ms，位移不超过 4px')
  })
})

describe('一级导航方向判定', () => {
  it('按一级导航层级编号，子页面不参与', () => {
    expect(navTier('/')).toBe(0)
    expect(navTier('/c/abc')).toBe(0)
    expect(navTier('/contacts')).toBe(1)
    expect(navTier('/moments')).toBe(2)
    expect(navTier('/world/w1/map')).toBe(3)
    expect(navTier('/settings/account')).toBe(4)
    expect(navTier('/settings/conversation/c1')).toBeNull()
    expect(navTier('/persona/new')).toBeNull()
    expect(navTier('/setup')).toBeNull()
  })

  it('往右走从右进，往回走从左进，同层或子页直切', () => {
    expect(navTransitionName('/', '/contacts')).toBe('nav-forward')
    expect(navTransitionName('/contacts', '/moments')).toBe('nav-forward')
    expect(navTransitionName('/settings/account', '/')).toBe('nav-back')
    expect(navTransitionName('/contacts', '/c/1')).toBe('nav-back')
    expect(navTransitionName('/c/1', '/c/2')).toBe('')
    expect(navTransitionName('/world', '/world/w1/map')).toBe('')
    expect(navTransitionName('/c/1', '/settings/conversation/c1')).toBe('')
    expect(navTransitionName('/', '/setup')).toBe('')
  })

  it('App.vue 把方向接到 RouterView 的 Transition 上，并用 out-in 避免两页同在文档流', () => {
    expect(appSource).toContain("import { navTransitionName } from '@/app/nav-transition'")
    expect(appSource).toContain(":name=\"viewRoute.meta.layout === 'bare' ? 'page-fade' : navTransition\"")
    expect(appSource).toContain('mode="out-in"')
  })
})

describe('导航与底栏选中指示器', () => {
  it('侧栏高亮块独立成层，按按钮矩形平移', () => {
    expect(navRail).toContain('ref="navEl"')
    expect(navRail).toContain(':style="indicatorStyle"')
    expect(navRail).toContain('translate3d(')
    expect(navRail).toContain("'nav-indicator--static': !indicator.ready")
    expect(styles).toMatch(/\.nav-indicator\s*\{[^}]*var\(--ease-spring-firm\)/)
    expect(styles).toMatch(/\.nav-indicator--static\s*\{[^}]*transition: none/)
  })

  it('手机底栏指示条按等分宽度换位，首帧关掉过渡', () => {
    expect(tabBar).toContain('class="tab-indicator"')
    expect(tabBar).toContain('translateX(${activeIndex.value * 100}%)')
    expect(styles).toMatch(/\.tab-indicator\s*\{[^}]*var\(--ease-spring-firm\)/)
  })
})

describe('会话内交互', () => {
  it('新消息入场带轻微缩放', () => {
    expect(styles).toMatch(/@keyframes neno-fade-up[\s\S]*scale\(0\.97\)/)
  })

  it('回到底部按钮换成弹性浮动过渡', () => {
    expect(messageList).toContain('<Transition name="float-pop">')
    expect(styles).toMatch(/\.float-pop-enter-active[\s\S]*--ease-spring-firm/)
    expect(styles).toMatch(/\.float-pop-enter-from,[\s\S]*scale: 0\.9/)
  })

  it('发送按钮四态叠格交叉变形，模板保留各状态的按钮', () => {
    expect(messageInput).toContain('<Transition name="send-morph">')
    expect(messageInput).toContain('class="send-slot"')
    expect(messageInput).toContain('capsuleAction')
    expect(styles).toMatch(/\.send-slot > \*\s*\{[^}]*position: absolute/)
    expect(styles).toMatch(/\.send-morph-enter-from\s*\{[^}]*rotate: -60deg/)
    expect(styles).toMatch(/\.send-morph-enter-active[\s\S]*--ease-spring-soft/)
  })

  it('待发附件用过渡组弹入并让位', () => {
    expect(messageInput).toContain('<TransitionGroup')
    expect(messageInput).toContain('name="attach-pop"')
    expect(styles).toMatch(/\.attach-pop-move\s*\{[^}]*--ease-spring-firm/)
  })

  it('未读徽标数字变化时弹一下', () => {
    expect(badge).toContain(':key="bump"')
    expect(badge).toContain('badge-bump')
    expect(styles).toMatch(/\.badge-bump\s*\{[^}]*var\(--ease-spring-soft\)/)
  })
})

describe('列表重排与设置切换', () => {
  it('列表项带 data-flip-id，滚动容器参与重排测量', () => {
    expect(conversationList).toContain(':data-flip-id="item.id"')
    expect(conversationList).toContain('ref="scrollerEl"')
    expect(conversationList).toContain('useFlipReorder(scrollerEl, () => listedIds.value)')
  })

  it('分组折叠改用 grid 行高过渡', () => {
    expect(conversationList).toContain('grid-rows-[0fr]')
    expect(conversationList).toContain('grid-rows-[1fr]')
    expect(conversationList).toContain('transition-[grid-template-rows]')
    expect(conversationList).not.toContain('v-show="collapsed || !ui.isListSectionCollapsed(section.key)"')
  })

  it('FLIP 位移只对位置变了的行生效', () => {
    const before = new Map([
      ['a', 10],
      ['b', 60],
      ['c', 110],
    ])
    const after = new Map([
      ['b', 10],
      ['c', 60],
      ['a', 110],
    ])
    const moves = computeFlipMoves(before, after)
    expect(moves).toEqual([
      { id: 'b', dy: 50 },
      { id: 'c', dy: 50 },
      { id: 'a', dy: -100 },
    ])
    expect(FLIP_DURATION).toBe(260)
    expect(FLIP_EASING).toBe('cubic-bezier(0.22, 1, 0.36, 1)')
  })

  it('设置分区切换走轻上浮淡入', () => {
    expect(settingsView).toContain('<Transition name="section-swap">')
    expect(styles).toMatch(/\.section-swap-enter-from\s*\{[^}]*translateY\(4px\)/)
  })
})

describe('World 地图动效', () => {
  it('人物圆点用 transform 平移并带入场 pop', () => {
    expect(worldMap).toContain('class="map-dot"')
    expect(worldMap).toContain("'map-dot-in': dot.fresh")
    expect(worldMap).toContain('translate(${dot.x}px, ${dot.y}px)')
    expect(styles).toMatch(/\.map-dot\s*\{[^}]*transition: transform 260ms var\(--ease-page\)/)
    expect(styles).toMatch(/@keyframes neno-map-dot-in[\s\S]*scale: 0\.4/)
  })

  it('所在地点描边与营业状态只过渡颜色', () => {
    expect(worldMap).toContain('class="map-location fill-surface-3"')
    expect(worldMap).toContain('class="map-status text-[12px]"')
    expect(styles).toMatch(/\.map-location\s*\{[^}]*transition: stroke 180ms/)
    expect(styles).toMatch(/\.map-status\s*\{[^}]*fill 200ms/)
  })
})
