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
import dialog from '@/components/ui/form/Dialog.vue?raw'
import contextMenu from '@/components/ui/ContextMenu.vue?raw'
import tabs from '@/components/ui/form/Tabs.vue?raw'
import segmented from '@/components/ui/form/Segmented.vue?raw'
import switchControl from '@/components/ui/form/Switch.vue?raw'
import messageItem from '@/components/chat/MessageItem.vue?raw'
import chatHeader from '@/components/chat/ChatHeader.vue?raw'
import searchPanel from '@/components/chat/ConversationSearchPanel.vue?raw'
import momentsView from '@/views/MomentsView.vue?raw'
import pinnedPanel from '@/components/chat/PinnedMessagesPanel.vue?raw'
import conversationView from '@/views/ConversationView.vue?raw'
import mainLayout from '@/layouts/MainLayout.vue?raw'
import sidePanel from '@/components/world/WorldSidePanel.vue?raw'
import nenoGuide from '@/components/ai/NenoGuide.vue?raw'
import forwardDialog from '@/components/chat/ForwardDialog.vue?raw'
import selectionBar from '@/components/chat/MessageSelectionBar.vue?raw'
import memberProfileDialog from '@/components/chat/MemberProfileDialog.vue?raw'
import screenshotSheet from '@/components/chat/ChatScreenshotSheet.vue?raw'
import avatarUploader from '@/components/settings/AvatarUploader.vue?raw'
import linkCard from '@/components/chat/LinkCard.vue?raw'
import slider from '@/components/ui/form/Slider.vue?raw'
import presetSlider from '@/components/ui/form/PresetSlider.vue?raw'
import usageStats from '@/components/settings/UsageStatsSettings.vue?raw'
import errorText from '@/components/ui/ErrorText.vue?raw'
import saveBar from '@/components/ui/form/SettingsSaveBar.vue?raw'
import searchDialog from '@/components/layout/SearchDialog.vue?raw'
import advancedModeToggle from '@/components/settings/AdvancedModeToggle.vue?raw'
import conversationItem from '@/components/layout/ConversationItem.vue?raw'
import memberSidebar from '@/components/chat/MemberSidebar.vue?raw'
import newChatDialog from '@/components/layout/NewChatDialog.vue?raw'
import modelPicker from '@/components/settings/ModelPicker.vue?raw'
import fieldShell from '@/components/ui/form/Field.vue?raw'
import settingRow from '@/components/ui/form/SettingRow.vue?raw'
import updateDialog from '@/components/update/UpdateDialog.vue?raw'
import qqScan from '@/components/settings/QqScanSetup.vue?raw'
import weixinScan from '@/components/settings/WeixinScanSetup.vue?raw'
import mobilePairing from '@/components/settings/sections/MobilePairing.vue?raw'
import connectorSettings from '@/components/settings/ConnectorSettings.vue?raw'
import stickerSettings from '@/components/settings/StickerSettings.vue?raw'
import modeSettings from '@/components/settings/sections/ModeSettings.vue?raw'
import voiceSettings from '@/components/settings/VoiceSettings.vue?raw'
import storageSettings from '@/components/settings/StorageSettings.vue?raw'
import generationDebugRow from '@/components/chat/GenerationDebugRow.vue?raw'
import imagePromptDebug from '@/components/chat/ImagePromptDebug.vue?raw'
import debugInfoBar from '@/components/chat/DebugInfoBar.vue?raw'
import modeSettingsPanel from '@/components/settings/sections/ModeSettings.vue?raw'
import accountSettings from '@/components/settings/sections/AccountSettings.vue?raw'
import serverSettings from '@/components/settings/sections/ServerSettings.vue?raw'
import webSearchSettings from '@/components/settings/WebSearchSettings.vue?raw'
import imBridgeSettings from '@/components/settings/ImBridgeSettings.vue?raw'
import mcpSkillSettings from '@/components/settings/McpSkillSettings.vue?raw'
import contactsView from '@/views/ContactsView.vue?raw'
import personaEditorView from '@/views/PersonaEditorView.vue?raw'
import conversationSettingsView from '@/views/ConversationSettingsView.vue?raw'
import titleBar from '@/components/layout/TitleBar.vue?raw'
import decisionStrip from '@/components/chat/DecisionStrip.vue?raw'
import linkInline from '@/components/chat/LinkInline.vue?raw'
import imageGenerationSettings from '@/components/settings/ImageGenerationSettings.vue?raw'
import notificationSettings from '@/components/settings/NotificationSettings.vue?raw'
import proactiveSettings from '@/components/settings/ProactiveSettings.vue?raw'
import personaEditor from '@/components/settings/PersonaEditor.vue?raw'
import personaSection from '@/components/settings/PersonaSection.vue?raw'
import textInput from '@/components/ui/form/TextInput.vue?raw'
import bareLayout from '@/layouts/BareLayout.vue?raw'
import { navTier, navTransitionName } from '@/app/nav-transition'
import { computeFlipMoves, FLIP_DURATION, FLIP_EASING } from '@/composables/flip'
import { popoverOrigin } from '@/composables/popover-origin'
import { cameraFor, cameraTransform, MAP_FOCUS_SCALE, MAP_VIEW } from '@/views/world-camera'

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
  it('消息收发使用欠阻尼弹簧，发出从右侧飞入、收到从左侧飞入，内容从底角弹簧弹出', () => {
    expect(styles).toMatch(/@keyframes neno-msg-bubble-pop[\s\S]*scale\(var\(--msg-scale-from, 0\.86\)\)/)
    expect(styles).toMatch(/\.msg-enter-send\s*\{[^}]*--msg-scale-from: 0\.84/)
    expect(styles).toMatch(/\.msg-enter-receive\s*\{[^}]*--msg-scale-from: 0\.86/)
    expect(styles).toMatch(/@keyframes neno-msg-row-send[\s\S]*translate3d\(60px, 16px, 0\)/)
    expect(styles).toMatch(/@keyframes neno-msg-row-receive[\s\S]*translate3d\(-60px, 16px, 0\)/)
    expect(styles).toMatch(/\.msg-enter-send \[data-message-content\][\s\S]*transform-origin: right bottom/)
    expect(styles).toMatch(/\.msg-enter-receive \[data-message-content\][\s\S]*transform-origin: left bottom/)
    expect(styles).toMatch(/\.msg-enter-send \[data-message-content\][\s\S]*var\(--ease-spring-soft\)/)
    expect(styles).toContain('--ease-msg-spring: linear(')
    expect(styles).toContain('--dur-msg: 480ms')
  })

  it('气泡节点带可定位的类名，消息列表按方向挂入场类，流式落库的消息不重播整行', () => {
    expect(messageItem).toContain("bubbleNeeded ? 'msg-bubble' : ''")
    expect(messageList).toContain('freshKeys.has(row.key)')
    expect(messageList).toContain("? 'msg-enter-send'")
    expect(messageList).toContain(": 'msg-enter-receive'")
    expect(messageList).toContain('ai.consumeStreamedMessage(message.id)')
  })

  it('乐观消息转正不重播入场：行标识按 clientNonce 保持稳定', () => {
    expect(messageList).toContain('function rowIdentity(message: Message): string')
    expect(messageList).toContain('return `own:${message.clientNonce}`')
    expect(messageList).toContain('key: rowIdentity(message)')
    expect(messageList).toContain('}, 640)')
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
    expect(worldMap).toContain('class="map-dot pointer-events-none"')
    expect(worldMap).toContain("'map-dot-in': dot.fresh")
    expect(worldMap).toContain('translate(${dot.x}px, ${dot.y}px)')
    expect(styles).toMatch(/\.map-dot\s*\{[^}]*transition: transform 260ms var\(--ease-page\)/)
    expect(styles).toMatch(/@keyframes neno-map-dot-in[\s\S]*scale: 0\.4/)
  })

  it('所在地点描边、营业状态与 hover 放大都有过渡', () => {
    expect(worldMap).toContain('class="map-location fill-surface-3"')
    expect(worldMap).toContain('class="map-status text-[12px]"')
    expect(styles).toMatch(/\.map-location\s*\{[^}]*stroke 180ms[^}]*scale 180ms/s)
    expect(styles).toMatch(/\.map-status\s*\{[^}]*fill 200ms/)
    expect(styles).toMatch(/\.map-location:hover\s*\{[^}]*scale: 1\.025/)
  })
})


describe('浮层与控件动效', () => {
  it('浮层弹出令牌与 keyframes 齐全', () => {
    expect(styles).toContain('--dur-pop: 170ms')
    expect(styles).toContain('--dur-pop-out: 120ms')
    expect(styles).toMatch(/@keyframes neno-pop-in[\s\S]*scale: 0\.96/)
    expect(styles).toMatch(/\.pop-state\[data-state='open'\][\s\S]*neno-pop-in/)
  })

  it('对话框走缩放弹出，遮罩过渡拉长到 200ms', () => {
    expect(dialog).toContain('pop-state')
    expect(dialog).toContain('duration-200')
    expect(dialog).not.toContain('data-[state=open]:animate-rise-in')
  })

  it('右键菜单以光标为原点缩放展开', () => {
    expect(contextMenu).toContain("import { popoverOrigin } from '@/composables/popover-origin'")
    expect(contextMenu).toContain('class="pop-in fixed z-[60]')
    expect(contextMenu).toContain('transformOrigin: popoverOrigin(menu.state.x, menu.state.y, placement.value)')
  })

  it('popoverOrigin 把锚点夹进浮层矩形内', () => {
    const rect = { left: 100, top: 100, width: 200, height: 160 }
    expect(popoverOrigin(120, 130, rect)).toBe('20px 30px')
    // 菜单被窗口挤到左边或上边时，锚点贴到最近的边
    expect(popoverOrigin(10, 10, rect)).toBe('0px 0px')
    expect(popoverOrigin(999, 999, rect)).toBe('200px 160px')
  })

  it('Tabs 与 Segmented 用独立滑块，按实际矩形测量并滑动', () => {
    expect(tabs).toContain('class="tabs-indicator"')
    expect(tabs).toContain('data-state="active"')
    expect(tabs).toContain('translateX(${indicator.value.left}px)')
    expect(styles).toMatch(/\.tabs-indicator\s*\{[^}]*var\(--ease-spring-firm\)/)
    expect(segmented).toContain('class="segmented-thumb"')
    expect(segmented).toContain('data-state="on"')
    expect(segmented).toContain('translate(${thumb.value.left}px, ${thumb.value.top}px)')
    expect(styles).toMatch(/\.segmented-thumb\s*\{[^}]*var\(--ease-spring-firm\)/)
  })

  it('开关滑块换用 soft 弹簧', () => {
    expect(switchControl).toContain('ease-[var(--ease-spring-soft)]')
  })
})

describe('图片预览与消息互动', () => {
  it('点开预览从缩略图位置放大，关闭缩回后再卸载', () => {
    expect(conversationView).toContain('function animatePreviewIn(): void')
    expect(conversationView).toContain('function closePreview(): void')
    expect(conversationView).toContain('duration: 260')
    expect(conversationView).toContain('duration: 180')
    expect(conversationView).toContain('ref="previewBackdrop"')
    expect(conversationView).not.toContain('@click="previewUrl = null"')
  })

  it('hover 操作条上浮淡入，跳转高亮平滑退色', () => {
    expect(messageItem).toContain('group-hover:translate-y-0')
    expect(messageList).toContain("? 'msg-flash'")
    expect(styles).toMatch(/@keyframes neno-msg-flash/)
    expect(styles).toMatch(/@keyframes neno-copy-pop/)
  })
})

describe('侧栏滑动切换', () => {
  it('非聊天页不卸载会话列表，只把宽度压到 0 并让内容滑出', () => {
    expect(mainLayout).toContain(':visible="showList"')
    expect(conversationList).toContain('class="sidebar-slide flex min-h-0 flex-1 flex-col"')
    expect(conversationList).toContain('const slidOut = computed')
    expect(conversationList).toContain('ease-[cubic-bezier(0.22,1,0.36,1)]')
    expect(styles).toMatch(/\.sidebar-slide\s*\{[^}]*var\(--ease-page\)/)
  })
})

describe('World 镜头与面板', () => {
  it('没选地点回全景，选中后以其中心放大', () => {
    expect(cameraFor(null)).toEqual({ x: MAP_VIEW.width / 2, y: MAP_VIEW.height / 2, scale: 1 })
    expect(cameraFor({ x: 100, y: 200, w: 200, h: 100 })).toEqual({
      x: 200,
      y: 250,
      scale: MAP_FOCUS_SCALE,
    })
    expect(cameraTransform(cameraFor(null))).toBe('translate(0px, 0px) scale(1)')
    expect(cameraTransform(cameraFor({ x: 100, y: 200, w: 200, h: 100 }))).toBe(
      'translate(180px, 30px) scale(1.6)',
    )
  })

  it('地图包一层镜头组，点击地点切换选中，侧栏卡片错峰入场', () => {
    expect(worldMap).toContain('class="map-camera"')
    expect(worldMap).toContain('@click.stop="toggleLocation(location.id)"')
    expect(worldMap).toContain('回到全景')
    expect(styles).toMatch(/\.map-camera\s*\{[^}]*var\(--dur-camera\)/)
    expect(sidePanel).toContain('panel-stagger')
    expect(sidePanel).toContain("'--panel-index': 3 + businessIndex")
    expect(styles).toMatch(/\.panel-stagger\s*\{[^}]*var\(--panel-index, 0\) \* 30ms/)
  })
})

describe('收发链路与周边细节', () => {
  it('引用 / 上传 / 录音提示条从输入区升起，录音按钮带外圈涟漪', () => {
    expect(messageInput).toContain('class="composer-bar-in mb-1.5 flex items-center gap-2 rounded-lg bg-surface-2')
    expect(messageInput).toContain("recorderState === 'recording' && !asrTranscribing ? 'rec-pulse' : ''")
    expect(styles).toMatch(/@keyframes neno-composer-bar[\s\S]*translateY\(8px\) scale\(0\.985\)/)
    expect(styles).toMatch(/\.rec-pulse\s*\{[^}]*neno-rec-pulse 1\.4s ease-out infinite/)
  })

  it('标题与多选条切换用错峰淡出淡入，不硬切', () => {
    expect(chatHeader).toContain('<Transition name="title-swap" mode="out-in">')
    expect(conversationView).toContain('<Transition name="header-swap" mode="out-in">')
    expect(styles).toMatch(/\.title-swap-enter-from\s*\{[^}]*translateY\(4px\)/)
    expect(styles).toMatch(/\.header-swap-enter-from\s*\{[^}]*translateY\(-4px\)/)
  })

  it('桌面成员栏挤出宽度，会话内搜索从头部落下', () => {
    expect(conversationView).toContain('<Transition name="panel-slide">')
    expect(styles).toMatch(/\.panel-slide-enter-active[\s\S]*max-width 200ms var\(--ease-page\)/)
    expect(styles).toMatch(/\.panel-slide-enter-from,[\s\S]*max-width: 0/)
    expect(searchPanel).toContain('<Transition name="search-drop">')
    expect(styles).toMatch(/\.search-drop-enter-from,[\s\S]*translateY\(-6px\) scale\(0\.99\)/)
  })

  it('点赞成功拇指弹一下，置顶列表错峰入场，未读计数换新时轻弹', () => {
    expect(momentsView).toContain("likeBumps.has(post.id) ? 'like-bump' : ''")
    expect(momentsView).toContain('function toggleLike(post: Post): void')
    expect(styles).toMatch(/@keyframes neno-like-bump[\s\S]*scale: 1\.16/)
    expect(pinnedPanel).toContain('stagger-rise group flex items-start gap-2.5 py-2.5')
    expect(messageList).toContain('<span :key="newBelow" class="inline-block animate-rise-in">')
  })
})

describe('设置与周边控件微动', () => {
  it('统计柱状图逐列从底部长出，榜单行错峰', () => {
    expect(styles).toMatch(/@keyframes neno-bar-grow[\s\S]*scaleY\(0\)/)
    expect(styles).toMatch(/\.bar-grow\s*\{[^}]*var\(--ease-page\)/)
    expect(usageStats).toContain('bar-grow w-full rounded-t-[2px] bg-accent-soft')
    expect(usageStats).toContain("'--i': index")
    expect(usageStats).toContain('v-for="(row, index) in aiRows"')
    expect(usageStats).toContain('v-for="(row, index) in kindRows"')
  })

  it('预设滑块填充与文字换档有过渡，普通滑块填充跟手', () => {
    expect(styles).toMatch(/\.slider-fill\s*\{[^}]*clip-path 320ms var\(--ease-page\)/)
    expect(presetSlider).toContain('slider-fill absolute inset-0')
    expect(presetSlider).toContain(':key="title" class="animate-rise-in font-medium text-accent"')
    expect(presetSlider).toContain(':key="caption"')
    expect(slider).toContain('transition-[width] duration-150 ease-out')
    expect(slider).toContain('active:scale-125')
  })

  it('基础/高级切换用滑动底块而不是硬切色', () => {
    expect(advancedModeToggle).toContain('segmented-thumb')
    expect(advancedModeToggle).toContain('data-active="true"')
    expect(advancedModeToggle).toContain('transform: `translate(${thumb.value.left}px, ${thumb.value.top}px)`')
  })

  it('引导步骤、转发目标、截图结果与成员资料都有入场过渡', () => {
    expect(nenoGuide).toContain("class=\"press stagger-rise flex items-center gap-2 rounded-lg bg-surface")
    expect(nenoGuide).toContain("class=\"animate-rise-in space-y-1.5\"")
    expect(forwardDialog).toContain('class="press stagger-rise flex w-full items-center gap-2.5 rounded-lg')
    expect(forwardDialog).toContain("selected.has(conversation.id) ? 'scale-100 border-accent bg-accent text-accent-text'")
    expect(screenshotSheet).toContain('class="animate-rise-in space-y-3"')
    expect(memberProfileDialog).toContain('class="animate-rise-in space-y-3"')
    expect(selectionBar).toContain(':key="count" class="inline-block animate-rise-in tabular-nums"')
  })

  it('搜索面板结果错峰滑入，上传与复制给即时反馈', () => {
    expect(searchDialog).toContain('class="press stagger-rise flex w-full items-start gap-2.5 px-4 py-2')
    expect(searchDialog).toContain('class="press stagger-rise flex w-full items-center gap-2.5 px-4 py-2')
    expect(avatarUploader).toContain('<Transition name="fade">')
    expect(avatarUploader).toContain('class="animate-shake mt-1 text-[12px] text-danger"')
    expect(errorText).toContain("copied ? 'copy-pop' : ''")
    expect(styles).toMatch(/\.copy-pop\s*\{[^}]*neno-copy-pop 320ms/)
    expect(linkCard).toContain('group animate-rise-in block max-w-[420px]')
    expect(saveBar).toContain('ease-[cubic-bezier(0.22,1,0.36,1)]')
  })
})

describe('移动端专属动效', () => {
  it('小屏页面转场位移放宽到 28px，方向感更明确', () => {
    expect(styles).toMatch(/@media \(max-width: 767px\)\s*\{\s*:root\s*\{[^}]*--shift-page: 28px/)
    expect(styles).toMatch(/@media \(max-width: 767px\)\s*\{\s*:root\s*\{[^}]*--dur-page: 200ms/)
  })

  it('底栏选中位有滑动高亮底，图标抬起、按下收缩', () => {
    expect(tabBar).toContain('class="tab-pill"')
    expect(tabBar).toContain(':style="pillStyle"')
    expect(tabBar).toContain('scale(0.86)')
    expect(styles).toMatch(/\.tab-pill\s*\{[^}]*var\(--ease-spring-firm\)/)
    expect(styles).toMatch(/\.tab-icon\s*\{[^}]*var\(--ease-spring-soft\)/)
    expect(styles).toContain(".tab-btn[aria-current='page'] .tab-icon")
    expect(styles).toMatch(/\.tab-btn:active \.tab-icon\s*\{[^}]*scale\(0\.88\)/)
    // 按住页签时不能再铺一层不透明底色，否则会盖住滑动中的高亮底
    expect(tabBar).not.toContain('active:bg-surface-2')
  })

  it('底栏随页面切换整条滑入滑出，主内容底部留白同步过渡', () => {
    expect(mainLayout).toContain('<Transition name="tabbar-drop">')
    expect(mainLayout).toContain('transition-[padding-bottom] duration-200 ease-out')
    expect(styles).toMatch(/\.tabbar-drop-enter-from,[\s\S]*translateY\(100%\)/)
    expect(styles).toMatch(/\.tabbar-drop-enter-active[\s\S]*var\(--ease-spring-firm\)/)
  })

  it('成员抽屉从右侧滑回，长按面板下滑收起且条目依次浮起', () => {
    expect(conversationView).toContain('function closeMobileMembers(): void')
    expect(conversationView).toContain("mobileMembersClosing ? 'pointer-events-none translate-x-full' : 'animate-sheet-side'")
    expect(conversationView).toContain('@click.self="closeMobileMembers"')
    expect(conversationList).toContain('function dismissMenu(): void')
    expect(conversationList).toContain("menuClosing ? 'pointer-events-none translate-y-full' : 'animate-sheet-up'")
    expect(conversationList).toContain('press sheet-item flex w-full items-center gap-3 px-4 py-3.5')
    expect(styles).toMatch(/\.sheet-item\s*\{[^}]*min\(var\(--sheet-i, 0\), 6\)/)
  })

  it('触控目标按下有缩放反馈，新对话面板切换与列表有入场', () => {
    expect(conversationItem).toContain('press group relative flex w-full')
    expect(memberSidebar).toContain('press stagger-rise flex w-full')
    expect(newChatDialog).toContain('class="animate-rise-in min-h-0 flex-1 space-y-1 overflow-y-auto px-4 py-3"')
    expect(newChatDialog).toContain('class="animate-rise-in min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3"')
    expect(newChatDialog).toContain('class="press flex w-full items-center gap-2.5 rounded-lg')
    expect(searchDialog).toContain('class="press stagger-rise flex w-full')
  })
})

describe('桌面端设置与细节微动', () => {
  it('会话筛选换高亮底滑动，置顶按钮悬停渐显', () => {
    expect(styles).toMatch(/\.filter-thumb\s*\{[^}]*var\(--ease-spring-firm\)/)
    expect(conversationList).toContain('ref="filterBarEl"')
    expect(conversationList).toContain('class="filter-thumb"')
    expect(conversationList).toContain(':style="filterThumbStyle"')
    expect(conversationList).toContain('[aria-selected="true"]')
    expect(conversationItem).toContain('opacity-0 backdrop-blur transition-opacity group-hover:pointer-events-auto group-hover:opacity-100')
  })

  it('模型选择器与手填输入切换有淡入错位过渡', () => {
    expect(modelPicker).toContain('<Transition name="field-swap" mode="out-in">')
    expect(modelPicker).toContain('<Select\n        v-if="!customMode"')
    expect(modelPicker).toContain('<TextInput\n        v-else')
    expect(styles).toMatch(/\.field-swap-enter-from\s*\{[^}]*translateY\(3px\)/)
    expect(styles).toMatch(/\.field-swap-leave-to\s*\{[^}]*translateY\(-3px\)/)
  })

  it('表单错误提示浮入，重试按钮有按压反馈', () => {
    expect(fieldShell).toContain('class="animate-rise-in mt-1.5 text-[12px] leading-relaxed text-danger"')
    expect(settingRow).toContain('class="animate-rise-in mt-1 flex items-start gap-1.5 text-[12px]')
    expect(settingRow).toContain('class="press shrink-0 font-medium underline underline-offset-2"')
  })

  it('设置面板列表错峰入场，展开区与悬停操作有过渡', () => {
    expect(connectorSettings).toContain('v-for="(preset, index) in filteredPresets"')
    expect(connectorSettings).toContain('class="stagger-rise flex flex-col rounded-lg')
    expect(connectorSettings).toContain('class="animate-rise-in mt-3 space-y-3 border-t border-line pt-3"')
    expect(stickerSettings).toContain('class="stagger-rise group relative grid aspect-square')
    expect(stickerSettings).toContain('opacity-0 transition-[opacity,background-color] hover:bg-danger group-hover:pointer-events-auto group-hover:opacity-100')
    expect(modeSettings).toContain('class="stagger-rise flex items-start gap-1.5 text-[11.5px]')
    expect(voiceSettings).toContain('class="stagger-rise relative z-10 flex flex-col items-start gap-2 rounded-lg border p-3')
    expect(voiceSettings).not.toContain('class="press stagger-rise flex flex-col')
    expect(storageSettings).toContain('class="stagger-rise"')
  })

  it('扫码面板、手机配对与更新结果都有入场过渡', () => {
    expect(qqScan).toContain('class="animate-rise-in space-y-3 rounded-lg border border-line bg-surface p-3"')
    expect(weixinScan).toContain('class="animate-rise-in space-y-2"')
    expect(mobilePairing).toContain('class="animate-rise-in mt-4 flex flex-col gap-4')
    expect(updateDialog).toContain('class="animate-rise-in text-[13px] text-danger"')
    expect(updateDialog).toContain('class="animate-rise-in text-[13px] text-muted"')
  })

  it('调试行展开用行高过渡，复制成功轻弹，上下文水位条宽度渐变', () => {
    expect(generationDebugRow).toContain('class="grid transition-[grid-template-rows] duration-200 ease-out"')
    expect(generationDebugRow).toContain(':class="expanded ? \'rotate-90\' : \'\'"')
    expect(generationDebugRow).toContain(":class=\"copied ? 'copy-pop' : ''\"")
    expect(imagePromptDebug).toContain(':class="expanded ? \'rotate-90\' : \'\'"')
    expect(debugInfoBar).toContain('transition-[width] duration-300 ease-out')
  })
})

describe('桌面端导航、弹层与设置细节', () => {
  it('会话头部对话模式切换用滑动高亮底', () => {
    expect(styles).toMatch(/\.mode-thumb\s*\{[^}]*var\(--ease-spring-firm\)/)
    expect(styles).toMatch(/\.mode-thumb--static\s*\{[^}]*transition: none/)
    expect(chatHeader).toContain('ref="modeEl"')
    expect(chatHeader).toContain('class="mode-thumb"')
    expect(chatHeader).toContain(':style="modeThumbStyle"')
    expect(chatHeader).toContain('class="press relative z-10 rounded-full px-3 py-1')
  })

  it('侧栏与设置导航按下有反馈，设置搜索结果错峰入场', () => {
    expect(navRail).toContain('press group relative z-[1] flex h-11 w-11')
    expect(navRail).toContain('press grid h-9 w-9 place-items-center rounded-xl')
    expect(settingsView).toContain('class="press stagger-rise mb-0.5 flex w-full items-center gap-2 rounded-lg px-2.5 py-2')
    expect(settingsView).toContain('class="press mb-0.5 flex w-full items-center gap-1.5 rounded-md border-l-2 px-2 py-1')
  })

  it('通讯录、账号与服务器设置补上状态与入场过渡', () => {
    expect(contactsView).toContain('class="press flex items-center gap-1 rounded-lg border border-line')
    expect(contactsView).toContain('class="animate-rise-in mt-1 w-full rounded-md')
    expect(accountSettings).toContain('<Transition name="fade" mode="out-in">')
    expect(accountSettings).toContain('class="animate-rise-in text-[12px] text-success"')
    expect(serverSettings).toContain('v-for="(server, index) in servers.servers"')
    expect(serverSettings).toContain('class="stagger-rise flex items-center gap-2.5 rounded-lg border px-3 py-2.5 transition-colors"')
    expect(serverSettings).toContain('class="animate-rise-in mt-3 rounded-lg bg-surface-2 px-3 py-2"')
  })

  it('连接器之外的设置列表也错峰入场', () => {
    expect(webSearchSettings).toContain('class="stagger-rise relative z-10 flex flex-col items-start gap-2 rounded-lg border p-3')
    expect(webSearchSettings).not.toContain('class="press stagger-rise flex flex-col')
    expect(webSearchSettings).toContain('class="animate-rise-in space-y-3 rounded-lg border border-line bg-surface-2 p-3"')
    expect(imBridgeSettings).toContain('v-for="(row, index) in connections"')
    expect(imBridgeSettings).toContain('class="stagger-rise rounded-lg border transition-colors"')
    expect(mcpSkillSettings).toContain('v-for="(server, index) in servers"')
    expect(mcpSkillSettings).toContain('v-for="(skill, index) in skills"')
    expect(mcpSkillSettings).toContain('class="stagger-rise rounded-lg border border-line bg-surface-2 p-3"')
    expect(modeSettingsPanel).toContain('class="stagger-rise flex items-start gap-1.5 text-[11.5px]')
  })

  it('表情面板切换与格子悬停有弹性反馈', () => {
    expect(styles).toMatch(/\.tile-tap\s*\{[^}]*var\(--ease-page\)/)
    expect(styles).toMatch(/\.tile-tap:hover\s*\{[^}]*scale\(1\.08\)/)
    expect(styles).toMatch(/\.tile-tap:active\s*\{[^}]*scale\(0\.9\)/)
    expect(messageInput).toContain('class="animate-rise-in grid grid-cols-8 gap-1 p-2"')
    expect(messageInput).toContain('class="tile-tap grid h-8 w-8 place-items-center rounded-md')
    expect(messageInput).toContain('class="tile-tap grid aspect-square place-items-center rounded-lg')
  })
})

describe('列表滑动选中高亮与其他补全', () => {
  it('会话列表选中高亮独立成层，跟着激活会话滑动，配色复用选中样式设置', () => {
    expect(styles).toMatch(/\.conv-indicator\s*\{[^}]*var\(--ease-spring-firm\)/)
    expect(styles).toMatch(/\.conv-indicator--static\s*\{[^}]*transition: none/)
    expect(conversationList).toContain('ref="listEl"')
    expect(conversationList).toContain('class="conv-indicator"')
    expect(conversationList).toContain('measureActiveIndicator')
    expect(conversationList).toContain(`querySelector<HTMLElement>('[aria-current="true"]')`)
    expect(conversationList).toContain("ui.conversationActiveStyle === 'accent' ? 'bg-accent' : 'bg-selected'")
    expect(conversationItem).toContain("props.active ? 'conv-row-active' : 'hover:bg-surface-2'")
    expect(conversationItem).not.toContain("'bg-selected'")
  })

  it('角色编辑左侧目录与设置目录也用同款滑动高亮块', () => {
    expect(personaEditorView).toContain('ref="personaNavEl"')
    expect(personaEditorView).toContain('class="conv-indicator bg-surface-2"')
    expect(personaEditorView).toContain(`:data-active="activeSection === section.id ? 'true' : 'false'"`)
    expect(settingsView).toContain('ref="settingsNavEl"')
    expect(settingsView).toContain('class="conv-indicator bg-surface shadow-sm"')
    expect(settingsView).toContain(`:data-active="activeSection === key ? 'true' : 'false'"`)
  })

  it('会话设置折叠区入场、标题栏按钮与搜索高亮有过渡', () => {
    expect(conversationSettingsView).toContain('class="animate-rise-in border-t border-line px-4 pb-4 pt-3"')
    expect(titleBar).toContain('press grid h-full w-11 place-items-center')
    expect(searchDialog).toContain('text-left transition-colors hover:bg-surface-2')
  })
})

describe('服务商滑动切换与窗口档位缓动', () => {
  it('网络搜索与语音的服务商卡片用独立高亮层滑动，点击不再缩放弹一下', () => {
    expect(styles).toMatch(/\.pick-indicator\s*\{[^}]*var\(--ease-spring-firm\)/)
    expect(styles).toMatch(/\.pick-indicator--static\s*\{[^}]*transition: none/)
    expect(styles).toContain('border: 1px solid var(--accent)')
    expect(webSearchSettings).toContain('useSlidingIndicator')
    expect(webSearchSettings).toContain('ref="pickerEl"')
    expect(webSearchSettings).toContain('class="pick-indicator"')
    expect(webSearchSettings).toContain(`:data-active="selectedProvider === card.id ? 'true' : 'false'"`)
    expect(webSearchSettings).toContain("'border-transparent bg-transparent'")
    expect(voiceSettings).toContain('useSlidingIndicator')
    expect(voiceSettings).toContain('ref="pickerEl"')
    expect(voiceSettings).toContain('class="pick-indicator"')
    expect(voiceSettings).toContain(`:data-active="form.provider === card.id ? 'true' : 'false'"`)
    expect(voiceSettings).toContain("'border-transparent bg-transparent'")
  })

  it('窗口档位进度条缓动，圆钮与档位节点也有过渡', () => {
    expect(styles).toMatch(/\.preset-thumb\s*\{[^}]*left 320ms var\(--ease-page\)/)
    expect(styles).toMatch(/\.preset-thumb:hover\s*\{[^}]*scale: 1\.06/)
    expect(styles).toMatch(/\.preset-thumb:active\s*\{[^}]*scale: 1\.12/)
    expect(styles).not.toContain('.slider-live')
    expect(styles).toMatch(/\.preset-dot\s*\{[^}]*scale 260ms var\(--ease-spring-soft\)/)
    expect(styles).toMatch(/\.preset-dot--on\s*\{[^}]*scale: 1\.5/)
    expect(presetSlider).toContain('preset-thumb block rounded-full')
    expect(presetSlider).toContain('preset-dot absolute top-1/2')
    expect(presetSlider).toContain('preset-dot--on bg-white/85')
    expect(presetSlider).not.toContain('slider-live')
  })
})

describe('补全剩余动效缺口', () => {
  it('调试行、链接与设置里的条件区块有入场过渡', () => {
    expect(decisionStrip).toContain('class="animate-fade-in mx-4 my-0.5 flex items-baseline')
    expect(linkInline).toContain(':key="title" class="animate-fade-in truncate"')
    expect(linkInline).toContain('hover:underline hover:opacity-90')
    expect(imageGenerationSettings).toContain('class="animate-rise-in space-y-3 rounded-lg border border-line bg-surface-2 p-3"')
    expect(imageGenerationSettings).toContain('class="animate-rise-in text-[11px] leading-relaxed text-muted"')
    expect(notificationSettings).toContain('class="animate-rise-in flex items-center gap-2 pb-2"')
    expect(notificationSettings).toContain('class="animate-rise-in pb-2 text-[12px] text-danger"')
    expect(proactiveSettings).toContain('class="animate-rise-in rounded-lg bg-surface-2 p-3 text-[12px] text-text"')
    expect(proactiveSettings).toContain('class="animate-rise-in grid grid-cols-1 gap-3 border-t border-line pt-3 sm:grid-cols-2"')
  })

  it('角色编辑的条件区与兴趣标签、分区、密码切换与引导页光晕也有动效', () => {
    expect(personaEditor).toContain('class="animate-rise-in mt-2 text-[11px] leading-relaxed text-muted"')
    expect(personaEditor).toContain('class="animate-rise-in mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2"')
    expect(personaEditor).toContain('v-for="(item, index) in interests"')
    expect(personaEditor).toContain('class="stagger-rise flex items-center gap-1 rounded-md bg-accent/12')
    expect(personaSection).toContain('class="enter-rise scroll-mt-6"')
    expect(textInput).toContain('class="press mr-1.5 rounded-md px-1.5 py-0.5 text-[11px] text-muted transition-colors')
    expect(bareLayout).toContain('bare-glow pointer-events-none absolute -top-24 -left-24')
    expect(bareLayout).toContain('bare-glow bare-glow--late pointer-events-none absolute -right-24 -bottom-24')
    expect(styles).toMatch(/\.bare-glow\s*\{[^}]*neno-bare-glow 16s ease-in-out infinite alternate/)
    expect(styles).toMatch(/@keyframes neno-bare-glow[\s\S]*translate3d\(18px, 14px, 0\) scale\(1\.08\)/)
  })
})
