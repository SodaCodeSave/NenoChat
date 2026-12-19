import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import { ThemeMode, type UserSettings, type UserSettingsPatch } from '@nenochat/shared'
import { useMediaQuery } from '@vueuse/core'
import { settingsApi } from '@/api/endpoints'
import { configureTimeFormat } from '@/composables/time-format'
import {
  accentVariants,
  normalizeHex,
  surfaceTints,
  type AccentVariants,
  type SurfaceTints,
} from '@/platform/bg-accent'

const THEME_KEY = 'nenochat.theme'
const ACCENT_KEY = 'nenochat.accent'
const ACCENT_MANUAL_KEY = 'nenochat.accentManual'
const MESSAGE_STYLE_KEY = 'nenochat.messageStyle'
/** 气泡样式下按发送方区分的显示开关（气泡 / 头像 / ID 头部） */
const MESSAGE_DISPLAY_KEY = 'nenochat.messageDisplay'
const INPUT_STYLE_KEY = 'nenochat.inputStyle'
const LINK_DISPLAY_KEY = 'nenochat.linkDisplay'
const SEND_KEY_KEY = 'nenochat.sendKey'
const REDUCE_MOTION_KEY = 'nenochat.reduceMotion'
/** 图标悬浮回弹的幅度与时长，纯本地偏好 */
const ICON_MOTION_AMOUNT_KEY = 'nenochat.iconMotionAmount'
const ICON_MOTION_DURATION_KEY = 'nenochat.iconMotionDuration'
const THINKING_ANIMATION_KEY = 'nenochat.showThinkingAnimation'
const THINKING_ANIMATION_STYLE_KEY = 'nenochat.thinkingAnimationStyle'
const CONVERSATION_LIST_KEY = 'nenochat.conversationListCollapsed'
const CONVERSATION_LIST_WIDTH_KEY = 'nenochat.conversationListWidth'
const CONVERSATION_LIST_COLLAPSED_WIDTH = 72
const CONVERSATION_LIST_MIN_EXPANDED_WIDTH = 160
const CONVERSATION_LIST_DEFAULT_WIDTH = 320
const CONVERSATION_LIST_MAX_WIDTH = 360
const CONVERSATION_ACTIVE_STYLE_KEY = 'nenochat.conversationActiveStyle'
const NAV_LABELS_KEY = 'nenochat.showNavLabels'
const NAV_VISIBILITY_KEY = 'nenochat.visibleNav'
const FONT_PRESET_KEY = 'nenochat.fontPreset'
const FONT_CUSTOM_KEY = 'nenochat.fontCustom'
/** 消息正文字号倍率（真值跟账号走，本地只做镜像） */
const FONT_SCALE_KEY = 'nenochat.fontScale'
/** 界面密度（真值跟账号走，本地只做镜像） */
const DENSITY_KEY = 'nenochat.density'
/** 聊天阅读列宽，纯本地偏好 */
const CHAT_COL_WIDTH_KEY = 'nenochat.chatColWidth'
/** 时间显示格式，纯本地偏好 */
const TIME_FORMAT_KEY = 'nenochat.timeFormat'
/** 桌面端成员栏的开合状态，跨会话记住 */
const MEMBERS_PANEL_KEY = 'nenochat.membersPanelOpen'
/** 会话列表筛选：全部 / 仅未读 */
const CONVERSATION_FILTER_KEY = 'nenochat.conversationFilter'
/** 会话列表被折叠的分组标题 */
const LIST_SECTIONS_KEY = 'nenochat.collapsedListSections'
const CONNECTOR_HINTS_KEY = 'nenochat.showConnectorHints'
const AI_BADGE_KEY = 'nenochat.showAiBadge'
const AI_MARKDOWN_KEY = 'nenochat.aiMarkdown'
const CHAT_BG_URL_KEY = 'nenochat.chatBgUrl'
const CHAT_BG_ACCENT_KEY = 'nenochat.chatBgAccent'
const ACCENT_FOLLOW_BG_KEY = 'nenochat.accentFollowBg'
const AVATAR_POSITION_KEY = 'nenochat.avatarPosition'
/** NenoWorld（Beta）总开关的本地镜像；真值在服务端 user_settings */
const NENO_WORLD_KEY = 'nenochat.nenoWorldEnabled'
/** 角色扮演总开关的本地镜像；真值在服务端 user_settings */
const ROLEPLAY_KEY = 'nenochat.roleplayEnabled'
/** 世界行为细分开关的本地镜像；真值同样在服务端 */
const WORLD_BEHAVIOR_KEY = 'nenochat.worldBehavior'
/** 引导弹窗是否看过；纯本地，换设备会再看一次 */
const NENO_WORLD_INTRO_KEY = 'nenochat.nenoWorldIntroSeen'
/** 启动落点的本地镜像；真值在服务端 user_settings，首屏离线也能按上次落点跳转 */
const STARTUP_TARGET_KEY = 'nenochat.startupTarget'

/** 世界行为开关：世界服务按这份配置决定「开着的时候怎么做」 */
export interface WorldBehaviorFlags {
  /** AI 按作息自主走动 */
  routines: boolean
  /** 离开工作地点只暂停、窗口走完按整班发薪 */
  fullShiftWage: boolean
  /** 事件表按保留期自动清理 */
  eventCleanup: boolean
  /** 规则驱动的 NPC 顾客 */
  npcCustomers: boolean
  /** 对话落成可被听见的事件，并在相遇时转述 */
  gossip: boolean
  /** AI 会饿会困，会自己找吃的、回家睡 */
  needs: boolean
}

export type WorldBehaviorKey = keyof WorldBehaviorFlags

const WORLD_BEHAVIOR_DEFAULT: WorldBehaviorFlags = {
  routines: true,
  fullShiftWage: true,
  eventCleanup: true,
  npcCustomers: true,
  gossip: true,
  needs: true,
}

/** 行为开关 → 服务端字段名 */
const WORLD_BEHAVIOR_PATCH: Record<WorldBehaviorKey, string> = {
  routines: 'worldRoutinesEnabled',
  fullShiftWage: 'worldFullShiftWage',
  eventCleanup: 'worldEventCleanup',
  npcCustomers: 'worldNpcCustomers',
  gossip: 'worldGossip',
  needs: 'worldNeedsEnabled',
}

function readMirroredWorldBehavior(): WorldBehaviorFlags {
  try {
    const raw = localStorage.getItem(WORLD_BEHAVIOR_KEY)
    if (!raw) return { ...WORLD_BEHAVIOR_DEFAULT }
    return { ...WORLD_BEHAVIOR_DEFAULT, ...(JSON.parse(raw) as Partial<WorldBehaviorFlags>) }
  } catch {
    // 镜像坏了按默认处理，别因为一行坏数据把手动关掉的功能又打开
    return { ...WORLD_BEHAVIOR_DEFAULT }
  }
}

/** 随背景(custom)与手动(manual)两档的派生变量都写进 <html> 内联 style */
const DERIVED_SUFFIXES = ['custom', 'manual'] as const
/** 染色变量名后缀与 SurfaceTints 字段一一对应，顺序与 index.css 一致 */
const TINT_KEYS = [
  'surface',
  'surface-2',
  'surface-3',
  'rail',
  'rail-active',
  'selected',
  'border',
  'field-ring',
] as const
const TINT_FIELDS = [
  'surface',
  'surface2',
  'surface3',
  'rail',
  'railActive',
  'selected',
  'border',
  'fieldRing',
] as const

function derivedVarNames(suffix: string): string[] {
  return [
    `--accent-${suffix}`,
    `--accent-soft-${suffix}`,
    `--accent-${suffix}-dark`,
    `--accent-soft-${suffix}-dark`,
    ...TINT_KEYS.map((key) => `--${key}-${suffix}`),
  ]
}
const ALL_DERIVED_VARS = DERIVED_SUFFIXES.flatMap(derivedVarNames)

/** 把派生配色与染色写进内联变量；suffix 决定落在随背景档还是手动档 */
function writeAccentVars(
  root: HTMLElement,
  suffix: string,
  variants: AccentVariants,
  tints: SurfaceTints | null,
): void {
  root.style.setProperty(`--accent-${suffix}`, variants.light)
  root.style.setProperty(`--accent-soft-${suffix}`, variants.softLight)
  root.style.setProperty(`--accent-${suffix}-dark`, variants.dark)
  root.style.setProperty(`--accent-soft-${suffix}-dark`, variants.softDark)
  if (tints) {
    TINT_KEYS.forEach((key, i) => root.style.setProperty(`--${key}-${suffix}`, tints[TINT_FIELDS[i]!]))
  }
}

export type NavSection = 'messages' | 'contacts' | 'moments' | 'settings'
export type MobileTab = 'messages' | 'contacts' | 'moments' | 'me'
/** 可自定义显示的一级导航；主页恒定保留，设置/我的不参与这项配置 */
export type PrimaryNavKey = 'messages' | 'contacts' | 'moments'
const PRIMARY_NAV_KEYS: readonly PrimaryNavKey[] = ['messages', 'contacts', 'moments']
export type RightPanel = 'none' | 'members' | 'memory' | 'detail'
/** 消息排版风格：discord 扁平流式，qq 气泡式（自己靠右，细分开关控制气泡/头像/ID） */
export type MessageStyle = 'discord' | 'qq'
/** 气泡样式的显示细分：按对方 / 我方分别控制气泡、头像与 ID 头部 */
export interface MessageDisplayFlags {
  /** 对方消息是否套气泡底色 */
  otherBubble: boolean
  /** 我方消息是否套主题色气泡 */
  ownBubble: boolean
  /** 对方消息是否显示头像 */
  otherAvatar: boolean
  /** 我方消息是否显示头像 */
  ownAvatar: boolean
  /** 对方消息是否显示头部信息（昵称、时间、置顶、已编辑） */
  otherId: boolean
  /** 我方消息是否显示头部信息（昵称、时间、「我」标、置顶、已编辑） */
  ownId: boolean
}
export type MessageDisplayKey = keyof MessageDisplayFlags
const MESSAGE_DISPLAY_DEFAULT: MessageDisplayFlags = {
  otherBubble: true,
  ownBubble: true,
  otherAvatar: true,
  ownAvatar: true,
  otherId: true,
  ownId: true,
}
const MESSAGE_DISPLAY_KEYS = Object.keys(MESSAGE_DISPLAY_DEFAULT) as MessageDisplayKey[]

/** 显示细分从 localStorage 读回：缺省或坏字段按开启处理，不把功能误关 */
function readMessageDisplay(raw: string | null): MessageDisplayFlags {
  if (!raw) return { ...MESSAGE_DISPLAY_DEFAULT }
  try {
    const parsed = JSON.parse(raw) as Partial<Record<MessageDisplayKey, unknown>>
    const next = { ...MESSAGE_DISPLAY_DEFAULT }
    for (const key of MESSAGE_DISPLAY_KEYS) {
      if (typeof parsed[key] === 'boolean') next[key] = parsed[key]
    }
    return next
  } catch {
    return { ...MESSAGE_DISPLAY_DEFAULT }
  }
}
/** 会话列表选中项的高亮方式：mask 灰底遮罩，accent 实心主题色底 */
export type ConversationActiveStyle = 'mask' | 'accent'
/** 输入样式：classic 多行工具条，capsule 胶囊单行并收起工具入口 */
export type InputStyle = 'classic' | 'capsule'
/** 链接展示样式：card 正文后追加信息卡片，logo 正文链接替换为 LOGO + 标题 */
export type LinkDisplay = 'card' | 'logo'
/** 侧边栏头像位置：top 导航栏顶部入口，bottom 底部工具区 */
export type AvatarPosition = 'top' | 'bottom'
/** 字体预设：sans 系统无衬线，serif 衬线（宋体系），kai 楷体，custom 用户自填 font-family */
export type FontPreset = 'sans' | 'serif' | 'kai' | 'custom'
/** AI 思考动画样式：波浪条、脉冲圆点、粒子汇聚、矩阵扫描 */
export type ThinkingAnimationStyle = 'wave' | 'dots' | 'particles' | 'matrix'
/** 消息正文字号档位：小 / 标准 / 大 / 特大，倍率写入 --chat-font-scale */
export type ChatFontScale = 0.9 | 1 | 1.12 | 1.25
/** 聊天阅读列宽：窄 640 / 标准 820 / 宽 1040 */
export type ChatColWidth = 'narrow' | 'normal' | 'wide'
/** 时间显示：24 小时制或中文 12 小时制 */
export type TimeFormat = '24h' | '12h'
/** 会话列表筛选：全部或只看未读 */
export type ConversationFilter = 'all' | 'unread'
/** 图标悬浮回弹的强度档位 */
export type IconMotionAmount = 'subtle' | 'normal' | 'bold'
/** 图标悬浮回弹的时长档位 */
export type IconMotionDuration = 'fast' | 'normal' | 'slow'

/** 幅度档位对应的缩放与旋转倍率；时长档位对应的毫秒数 */
const ICON_MOTION_AMOUNTS: readonly IconMotionAmount[] = ['subtle', 'normal', 'bold']
const ICON_MOTION_DURATIONS: readonly IconMotionDuration[] = ['fast', 'normal', 'slow']
const ICON_MOTION_AMOUNT_VARS: Record<IconMotionAmount, { pop: string; dip: string; turn: string; slide: string }> = {
  subtle: { pop: '1.08', dip: '0.92', turn: '5deg', slide: '3px' },
  normal: { pop: '1.18', dip: '0.82', turn: '10deg', slide: '5px' },
  bold: { pop: '1.28', dip: '0.72', turn: '15deg', slide: '8px' },
}
const ICON_MOTION_DURATION_MS: Record<IconMotionDuration, number> = {
  fast: 300,
  normal: 500,
  slow: 800,
}

const FONT_PRESETS: readonly FontPreset[] = ['sans', 'serif', 'kai', 'custom']
const THINKING_ANIMATION_STYLES: readonly ThinkingAnimationStyle[] = [
  'wave',
  'dots',
  'particles',
  'matrix',
]

function readFontPreset(raw: string | null): FontPreset {
  return FONT_PRESETS.includes(raw as FontPreset) ? (raw as FontPreset) : 'sans'
}

const INPUT_STYLES: readonly InputStyle[] = ['classic', 'capsule']

function readInputStyle(raw: string | null): InputStyle {
  return INPUT_STYLES.includes(raw as InputStyle) ? (raw as InputStyle) : 'classic'
}

const AVATAR_POSITIONS: readonly AvatarPosition[] = ['top', 'bottom']

function readAvatarPosition(raw: string | null): AvatarPosition {
  return AVATAR_POSITIONS.includes(raw as AvatarPosition) ? (raw as AvatarPosition) : 'top'
}

function readConversationListWidth(): number {
  const raw = localStorage.getItem(CONVERSATION_LIST_WIDTH_KEY)
  if (raw === null) {
    // 兼容旧版记录的「收起 / 展开」布尔偏好。
    return localStorage.getItem(CONVERSATION_LIST_KEY) === 'true'
      ? CONVERSATION_LIST_COLLAPSED_WIDTH
      : CONVERSATION_LIST_DEFAULT_WIDTH
  }
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed < 0) return CONVERSATION_LIST_DEFAULT_WIDTH
  const width = Math.round(Math.min(CONVERSATION_LIST_MAX_WIDTH, parsed))
  if (width <= 32) return 0
  if (width < CONVERSATION_LIST_MIN_EXPANDED_WIDTH) return CONVERSATION_LIST_COLLAPSED_WIDTH
  return width
}

/** 从本地偏好恢复可见导航：非法值剔除，主页恒定保留，顺序固定 */
function readVisibleNav(raw: string | null): PrimaryNavKey[] {
  try {
    const parsed: unknown = JSON.parse(raw ?? '')
    if (!Array.isArray(parsed)) return [...PRIMARY_NAV_KEYS]
    const picked = parsed.filter(
      (key): key is PrimaryNavKey => PRIMARY_NAV_KEYS.includes(key as PrimaryNavKey),
    )
    return PRIMARY_NAV_KEYS.filter((key) => key === 'messages' || picked.includes(key))
  } catch {
    return [...PRIMARY_NAV_KEYS]
  }
}

/** 枚举 localStorage 值的通用读取：不在候选内一律回落默认值 */
function readEnum<T extends string>(raw: string | null, candidates: readonly T[], fallback: T): T {
  return candidates.includes(raw as T) ? (raw as T) : fallback
}

/** 旧版「简洁对话」已并入 QQ 气泡：读到旧值按气泡样式处理 */
function readMessageStyle(raw: string | null): MessageStyle {
  if (raw === 'qq' || raw === 'simple') return 'qq'
  return 'discord'
}
const CONVERSATION_ACTIVE_STYLES: readonly ConversationActiveStyle[] = ['mask', 'accent']
const CHAT_FONT_SCALES: readonly ChatFontScale[] = [0.9, 1, 1.12, 1.25]
const CHAT_COL_WIDTHS: readonly ChatColWidth[] = ['narrow', 'normal', 'wide']
/** 列宽档位对应的像素值；写进 --chat-col 由聊天页消费 */
const CHAT_COL_PX: Record<ChatColWidth, string> = {
  narrow: '640px',
  normal: '820px',
  wide: '1040px',
}
const DENSITIES = ['cozy', 'compact'] as const

/** 字号从 localStorage 读回：只认档位内的值，其余按标准 1 处理 */
function readFontScale(raw: string | null): ChatFontScale {
  const value = Number(raw)
  return (CHAT_FONT_SCALES as readonly number[]).includes(value) ? (value as ChatFontScale) : 1
}

/** 服务端倍率吸附到最近的档位：老数据可能是 1.0 / 1.1 这类任意值 */
function nearestFontScale(value: number): ChatFontScale {
  if (!Number.isFinite(value)) return 1
  return CHAT_FONT_SCALES.reduce((best, candidate) =>
    Math.abs(candidate - value) < Math.abs(best - value) ? candidate : best,
  )
}

/** 会话列表被折叠的分组标题：坏数据一律当作全展开 */
function readCollapsedSections(raw: string | null): string[] {
  try {
    const parsed: unknown = JSON.parse(raw ?? '')
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

/** 自定义字族只剥掉会打断声明的字符，引号是合法写法（带空格的字体名必须加引号） */
function sanitizeFontFamily(raw: string): string {
  return raw.replace(/[\u0000-\u001f;{}<>]/g, '').trim()
}

/**
 * 纯界面状态：主题、密度、导航位置、抽屉开关。
 * 与服务器无关的设置同时写 localStorage，保证首屏不闪。
 */
export const useUiStore = defineStore('ui', () => {
  const prefersDark = useMediaQuery('(prefers-color-scheme: dark)')

  const theme = ref<ThemeMode>((localStorage.getItem(THEME_KEY) as ThemeMode) || ThemeMode.System)
  const accent = ref<string>(localStorage.getItem(ACCENT_KEY) || 'blue')
  /** 手动自定义主题色 HEX，data-accent='manual' 时派生两档配色与染色 */
  const accentManual = ref<string>(
    normalizeHex(localStorage.getItem(ACCENT_MANUAL_KEY) ?? '') ?? '#2f6bff',
  )
  /** 界面密度：cozy 舒适，compact 紧凑（收窄消息与会话列表行距） */
  const density = ref<'cozy' | 'compact'>(
    readEnum(localStorage.getItem(DENSITY_KEY), DENSITIES, 'cozy'),
  )
  /** 消息正文字号倍率，写进 --chat-font-scale 由 .msg-text 消费 */
  const fontScale = ref<ChatFontScale>(readFontScale(localStorage.getItem(FONT_SCALE_KEY)))
  /** 聊天阅读列宽，纯本地偏好 */
  const chatColWidth = ref<ChatColWidth>(
    readEnum(localStorage.getItem(CHAT_COL_WIDTH_KEY), CHAT_COL_WIDTHS, 'normal'),
  )
  /** 时间显示格式，纯本地偏好：聊天与列表的时间都跟着变 */
  const timeFormat = ref<TimeFormat>(
    localStorage.getItem(TIME_FORMAT_KEY) === '12h' ? '12h' : '24h',
  )
  /** 桌面端成员栏是否展开，跨会话记住 */
  const membersPanelOpen = ref(localStorage.getItem(MEMBERS_PANEL_KEY) !== 'false')
  /** 会话列表筛选：全部或只看未读 */
  const conversationFilter = ref<ConversationFilter>(
    localStorage.getItem(CONVERSATION_FILTER_KEY) === 'unread' ? 'unread' : 'all',
  )
  /** 会话列表被折叠的分组标题（置顶 / AI 角色 / 群聊 / 私聊） */
  const collapsedListSections = ref<string[]>(
    readCollapsedSections(localStorage.getItem(LIST_SECTIONS_KEY)),
  )
  const reduceMotion = ref(localStorage.getItem(REDUCE_MOTION_KEY) === 'true')
  /** 图标悬浮回弹的幅度与时长，纯本地偏好 */
  const iconMotionAmount = ref<IconMotionAmount>(
    readEnum(localStorage.getItem(ICON_MOTION_AMOUNT_KEY), ICON_MOTION_AMOUNTS, 'normal'),
  )
  const iconMotionDuration = ref<IconMotionDuration>(
    readEnum(localStorage.getItem(ICON_MOTION_DURATION_KEY), ICON_MOTION_DURATIONS, 'normal'),
  )
  /** 思考阶段是否显示动画，关闭后出字前不显示任何占位 */
  const showThinkingAnimation = ref(localStorage.getItem(THINKING_ANIMATION_KEY) !== 'false')
  /** 思考动画的样式，纯本地偏好 */
  const thinkingAnimationStyle = ref<ThinkingAnimationStyle>(
    readEnum(
      localStorage.getItem(THINKING_ANIMATION_STYLE_KEY),
      THINKING_ANIMATION_STYLES,
      'wave',
    ),
  )
  const sendKey = ref<'enter' | 'ctrl+enter'>(
    localStorage.getItem(SEND_KEY_KEY) === 'ctrl+enter' ? 'ctrl+enter' : 'enter',
  )
  /** 消息排版风格，纯本地偏好不进服务器设置 */
  const messageStyle = ref<MessageStyle>(
    readMessageStyle(localStorage.getItem(MESSAGE_STYLE_KEY)),
  )
  /** 气泡样式的显示细分：气泡 / 头像 / ID 分别按对方与我方控制 */
  const messageDisplay = ref<MessageDisplayFlags>(
    readMessageDisplay(localStorage.getItem(MESSAGE_DISPLAY_KEY)),
  )
  /** 会话列表选中态样式，纯本地偏好 */
  const conversationActiveStyle = ref<ConversationActiveStyle>(
    readEnum(
      localStorage.getItem(CONVERSATION_ACTIVE_STYLE_KEY),
      CONVERSATION_ACTIVE_STYLES,
      'mask',
    ),
  )
  /** 输入样式，纯本地偏好不进服务器设置 */
  const inputStyle = ref<InputStyle>(readInputStyle(localStorage.getItem(INPUT_STYLE_KEY)))
  /** 链接展示样式，纯本地偏好不进服务器设置 */
  const linkDisplay = ref<LinkDisplay>(
    localStorage.getItem(LINK_DISPLAY_KEY) === 'logo' ? 'logo' : 'card',
  )
  /** 界面字体预设，纯本地偏好 */
  const fontPreset = ref<FontPreset>(readFontPreset(localStorage.getItem(FONT_PRESET_KEY)))
  /** 自定义 font-family 列表，仅在预设选 custom 时生效 */
  const fontCustom = ref(localStorage.getItem(FONT_CUSTOM_KEY) ?? '')
  /** 桌面端会话列表宽度，包含 0px 隐藏与 72px 头像栏，纯本地偏好 */
  const conversationListWidth = ref(readConversationListWidth())
  const conversationListCollapsed = computed(
    () => conversationListWidth.value === CONVERSATION_LIST_COLLAPSED_WIDTH,
  )
  const conversationListHidden = computed(() => conversationListWidth.value === 0)
  /** 导航栏是否显示菜单文字，关闭后只留图标并把栏宽收窄 */
  const showNavLabels = ref(localStorage.getItem(NAV_LABELS_KEY) !== 'false')
  /** 一级导航的可见项，桌面侧栏与手机底栏共用这份偏好 */
  const visibleNav = ref<PrimaryNavKey[]>(readVisibleNav(localStorage.getItem(NAV_VISIBILITY_KEY)))
  /** 是否在消息里显示连接器动作提示（"已联网搜索"等小字），纯本地偏好 */
  const showConnectorHints = ref(localStorage.getItem(CONNECTOR_HINTS_KEY) !== 'false')
  /** 是否显示 AI 角标（会话列表、聊天标题、朋友圈、成员列表等处的 AI 标），纯本地偏好 */
  const showAiBadge = ref(localStorage.getItem(AI_BADGE_KEY) !== 'false')
  /** AI 消息正文是否按 Markdown 渲染，纯本地偏好，默认开启 */
  const aiMarkdown = ref(localStorage.getItem(AI_MARKDOWN_KEY) !== 'false')
  /** 侧边栏头像位置，纯本地偏好 */
  const avatarPosition = ref<AvatarPosition>(readAvatarPosition(localStorage.getItem(AVATAR_POSITION_KEY)))

  /**
   * 聊天背景图（服务端 /files/... 相对 URL）与随图提取的主色。
   * 真值在服务端 user_settings，localStorage 只做镜像保证重开首屏不闪；
   * 登录后由 applyServerBackground 以服务端值为准覆盖。
   */
  const chatBgUrl = ref<string | null>(localStorage.getItem(CHAT_BG_URL_KEY) || null)
  const chatBgAccent = ref<string | null>(normalizeHex(localStorage.getItem(CHAT_BG_ACCENT_KEY) ?? ''))
  /** 主题色是否跟随背景图；关闭后回退到手动选择的主题色 */
  const accentFollowBg = ref(localStorage.getItem(ACCENT_FOLLOW_BG_KEY) !== 'false')

  /**
   * 角色扮演是否开启。真值跟账号走，localStorage 只做镜像。
   * 关掉后这个客户端只做 Agent 对话：扮演规则、角色、表情包、动态与 NenoWorld 入口全部隐藏。
   */
  const roleplayEnabled = ref(localStorage.getItem(ROLEPLAY_KEY) !== 'false')

  /**
   * NenoWorld（Beta）是否开启。真值跟账号走（服务端 user_settings），
   * localStorage 只做镜像：首屏不闪、离线也能按上次的状态渲染导航。
   */
  const nenoWorldEnabled = ref(localStorage.getItem(NENO_WORLD_KEY) !== 'false')
  /** 世界行为细分开关的本地镜像 */
  const worldBehavior = ref<WorldBehaviorFlags>(readMirroredWorldBehavior())
  /** 第一次进 NenoWorld 页面要弹的引导有没有看过 */
  const nenoWorldIntroSeen = ref(localStorage.getItem(NENO_WORLD_INTRO_KEY) === 'true')
  /**
   * 启动落点：page:<键> 进一级页面、ai:<会话id> 进该 AI 私聊；null 沿用上次会话。
   * 真值跟账号走，localStorage 只做镜像：离线冷启动也能按上次落点跳。
   */
  const startupTarget = ref<string | null>(localStorage.getItem(STARTUP_TARGET_KEY))

  const navSection = ref<NavSection>('messages')
  const mobileTab = ref<MobileTab>('messages')
  const rightPanel = ref<RightPanel>('members')
  const drawerOpen = ref(false)
  const commandOpen = ref(false)

  const isMobile = useMediaQuery('(max-width: 767px)')
  const isTablet = useMediaQuery('(min-width: 768px) and (max-width: 1023px)')
  const isDesktop = useMediaQuery('(min-width: 1024px)')

  const resolvedTheme = computed<'light' | 'dark'>(() =>
    theme.value === ThemeMode.System ? (prefersDark.value ? 'dark' : 'light') : theme.value,
  )

  /** 待回写的外观偏好；连点色板时只在最后一次之后发一条 PATCH */
  let settingsPatchTimer: ReturnType<typeof setTimeout> | 0 = 0
  let pendingSettingsPatch: UserSettingsPatch = {}

  function queueSettingsPatch(patch: UserSettingsPatch): void {
    pendingSettingsPatch = { ...pendingSettingsPatch, ...patch }
    if (settingsPatchTimer) clearTimeout(settingsPatchTimer)
    settingsPatchTimer = setTimeout(() => {
      settingsPatchTimer = 0
      const body = pendingSettingsPatch
      pendingSettingsPatch = {}
      void settingsApi.update(body).catch(() => undefined)
    }, 300)
  }

  /** 外观切换走一次整页交叉淡变；浏览器不支持或关了动效就原地改 */
  function withAppearanceTransition(apply: () => void): void {
    const doc = document as Document & { startViewTransition?: (callback: () => void) => unknown }
    const mediaReduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (reduceMotion.value || mediaReduced || typeof doc.startViewTransition !== 'function') {
      apply()
      return
    }
    doc.startViewTransition(apply)
  }

  function applyTheme(): void {
    const root = document.documentElement
    root.classList.toggle('dark', resolvedTheme.value === 'dark')
    // 派生变量每次全清，切档后不会残留上一个来源的色值
    for (const name of ALL_DERIVED_VARS) root.style.removeProperty(name)

    // 主题色跟随背景：切到 custom 档，用提取主色派生；灰阶源图染色返回 null 时回落到中性底
    const bgAccent = accentFollowBg.value ? chatBgAccent.value : null
    const bgVariants = bgAccent ? accentVariants(bgAccent) : null
    if (bgVariants && bgAccent) {
      root.dataset.accent = 'custom'
      writeAccentVars(root, 'custom', bgVariants, surfaceTints(bgAccent))
    } else if (accent.value === 'manual') {
      // 手动档与随背景档共用派生算法，但走独立的 -manual 变量
      root.dataset.accent = 'manual'
      const variants = accentVariants(accentManual.value)
      if (variants) writeAccentVars(root, 'manual', variants, surfaceTints(accentManual.value))
    } else {
      root.dataset.accent = accent.value
    }
    root.dataset.reduceMotion = reduceMotion.value ? 'true' : 'false'
    const motionVars = ICON_MOTION_AMOUNT_VARS[iconMotionAmount.value]
    root.style.setProperty('--icon-pop', motionVars.pop)
    root.style.setProperty('--icon-dip', motionVars.dip)
    root.style.setProperty('--icon-turn', motionVars.turn)
    root.style.setProperty('--icon-slide', motionVars.slide)
    root.style.setProperty('--icon-motion-time', `${ICON_MOTION_DURATION_MS[iconMotionDuration.value]}ms`)
    root.dataset.font = fontPreset.value
    root.style.setProperty('--font-user', fontCustom.value)
    root.style.setProperty('--font-scale', String(fontScale.value))
    // 消息字号与密度：变量再由 index.css 的 .msg-text / [data-density] 消费
    root.style.setProperty('--chat-font-scale', String(fontScale.value))
    root.dataset.density = density.value
    root.style.setProperty('--chat-col', CHAT_COL_PX[chatColWidth.value])
    configureTimeFormat(timeFormat.value)
  }

  function setTheme(next: ThemeMode): void {
    withAppearanceTransition(() => {
      theme.value = next
      localStorage.setItem(THEME_KEY, next)
      applyTheme()
    })
    queueSettingsPatch({ theme: next })
  }

  function toggleTheme(): void {
    setTheme(resolvedTheme.value === 'dark' ? ThemeMode.Light : ThemeMode.Dark)
  }

  function setAccent(next: string): void {
    withAppearanceTransition(() => {
      accent.value = next
      localStorage.setItem(ACCENT_KEY, next)
      // 手动点主题色即明确要手动档：随背景开关自动关掉，否则选了不生效，容易被当成切换坏了
      if (accentFollowBg.value) {
        accentFollowBg.value = false
        localStorage.setItem(ACCENT_FOLLOW_BG_KEY, 'false')
      }
      applyTheme()
    })
    queueSettingsPatch({ accent: next })
  }

  function setAccentManual(next: string): void {
    const normalized = normalizeHex(next)
    if (!normalized) return
    // 取色器拖动时连续触发，整页淡变会跟不上手，直接即时生效
    accentManual.value = normalized
    localStorage.setItem(ACCENT_MANUAL_KEY, normalized)
    applyTheme()
  }

  function setConversationListCollapsed(next: boolean): void {
    setConversationListWidth(next ? CONVERSATION_LIST_COLLAPSED_WIDTH : CONVERSATION_LIST_DEFAULT_WIDTH)
  }

  function setConversationListWidth(next: number, persist = true): void {
    const width = Number.isFinite(next)
      ? Math.round(Math.max(0, Math.min(CONVERSATION_LIST_MAX_WIDTH, next)))
      : CONVERSATION_LIST_MAX_WIDTH
    conversationListWidth.value = width
    if (!persist) return
    localStorage.setItem(CONVERSATION_LIST_WIDTH_KEY, String(width))
    localStorage.setItem(
      CONVERSATION_LIST_KEY,
      String(width <= CONVERSATION_LIST_COLLAPSED_WIDTH),
    )
  }

  function setMessageStyle(next: MessageStyle): void {
    messageStyle.value = next
    localStorage.setItem(MESSAGE_STYLE_KEY, next)
  }

  /** 切换气泡样式下的单条显示开关 */
  function setMessageDisplay(key: MessageDisplayKey, next: boolean): void {
    messageDisplay.value = { ...messageDisplay.value, [key]: next }
    localStorage.setItem(MESSAGE_DISPLAY_KEY, JSON.stringify(messageDisplay.value))
  }

  function setConversationActiveStyle(next: ConversationActiveStyle): void {
    conversationActiveStyle.value = next
    localStorage.setItem(CONVERSATION_ACTIVE_STYLE_KEY, next)
  }

  function setInputStyle(next: InputStyle): void {
    inputStyle.value = next
    localStorage.setItem(INPUT_STYLE_KEY, next)
  }

  function setLinkDisplay(next: LinkDisplay): void {
    linkDisplay.value = next
    localStorage.setItem(LINK_DISPLAY_KEY, next)
  }

  function setSendKey(next: 'enter' | 'ctrl+enter'): void {
    sendKey.value = next
    localStorage.setItem(SEND_KEY_KEY, next)
    // 手机端没有 Ctrl 键，别用手机的选择覆盖桌面偏好
    if (!isMobile.value) queueSettingsPatch({ sendKey: next })
  }

  /** 界面密度：先本地生效再回写服务端，换设备登录跟着账号走 */
  function setDensity(next: 'cozy' | 'compact'): void {
    withAppearanceTransition(() => {
      density.value = next
      localStorage.setItem(DENSITY_KEY, next)
      applyTheme()
    })
    queueSettingsPatch({ density: next })
  }

  /** 消息字号：只影响正文阅读区，不改按钮与标签的字号 */
  function setFontScale(next: ChatFontScale): void {
    withAppearanceTransition(() => {
      fontScale.value = next
      localStorage.setItem(FONT_SCALE_KEY, String(next))
      applyTheme()
    })
    queueSettingsPatch({ fontScale: next })
  }

  function setChatColWidth(next: ChatColWidth): void {
    chatColWidth.value = next
    localStorage.setItem(CHAT_COL_WIDTH_KEY, next)
    applyTheme()
  }

  function setTimeFormat(next: TimeFormat): void {
    timeFormat.value = next
    localStorage.setItem(TIME_FORMAT_KEY, next)
    applyTheme()
  }

  function setConversationFilter(next: ConversationFilter): void {
    conversationFilter.value = next
    localStorage.setItem(CONVERSATION_FILTER_KEY, next)
  }

  function setMembersPanelOpen(next: boolean): void {
    membersPanelOpen.value = next
    localStorage.setItem(MEMBERS_PANEL_KEY, String(next))
  }

  function toggleMembersPanel(): void {
    setMembersPanelOpen(!membersPanelOpen.value)
  }

  /** 会话列表分组折叠：按标题记，没有分组的会话不受影响 */
  function toggleListSection(label: string): void {
    const picked = new Set(collapsedListSections.value)
    if (picked.has(label)) picked.delete(label)
    else picked.add(label)
    collapsedListSections.value = [...picked]
    localStorage.setItem(LIST_SECTIONS_KEY, JSON.stringify(collapsedListSections.value))
  }

  function isListSectionCollapsed(label: string): boolean {
    return collapsedListSections.value.includes(label)
  }

  function setReduceMotion(next: boolean): void {
    reduceMotion.value = next
    localStorage.setItem(REDUCE_MOTION_KEY, String(next))
    applyTheme()
    queueSettingsPatch({ reduceMotion: next })
  }

  function setIconMotionAmount(next: IconMotionAmount): void {
    iconMotionAmount.value = next
    localStorage.setItem(ICON_MOTION_AMOUNT_KEY, next)
    applyTheme()
  }

  function setIconMotionDuration(next: IconMotionDuration): void {
    iconMotionDuration.value = next
    localStorage.setItem(ICON_MOTION_DURATION_KEY, next)
    applyTheme()
  }

  function setShowThinkingAnimation(next: boolean): void {
    showThinkingAnimation.value = next
    localStorage.setItem(THINKING_ANIMATION_KEY, String(next))
  }

  function setThinkingAnimationStyle(next: ThinkingAnimationStyle): void {
    thinkingAnimationStyle.value = next
    localStorage.setItem(THINKING_ANIMATION_STYLE_KEY, next)
  }

  /** 只改本地镜像：服务端下发时用，避免回写触发一次多余的 PATCH */
  function mirrorNenoWorldEnabled(next: boolean): void {
    nenoWorldEnabled.value = next
    localStorage.setItem(NENO_WORLD_KEY, String(next))
  }

  /** 只改本地镜像：服务端下发时用 */
  function mirrorRoleplayEnabled(next: boolean): void {
    roleplayEnabled.value = next
    localStorage.setItem(ROLEPLAY_KEY, String(next))
  }

  /**
   * 开/关角色扮演。关掉是「整体切换」：不用逐项去关角色、表情包、动态，
   * 它们统一跟着这个开关走；关掉后 NenoWorld 也一起关，避免出现没有角色却还在跑世界的状态。
   * 返回的 Promise 等账号设置写成功才 resolve；失败时回滚本地镜像并抛出，
   * 否则客户端已经切到 Agent 界面而服务端还按角色扮演处理，后续接口会按错误模式解析。
   */
  async function setRoleplayEnabled(next: boolean): Promise<void> {
    const previousWorld = nenoWorldEnabled.value
    mirrorRoleplayEnabled(next)
    if (!next) mirrorNenoWorldEnabled(false)
    try {
      await settingsApi.update(
        next ? { roleplayEnabled: next } : { roleplayEnabled: next, nenoWorldEnabled: false },
      )
    } catch (e) {
      mirrorRoleplayEnabled(!next)
      if (!next) mirrorNenoWorldEnabled(previousWorld)
      throw e
    }
  }

  /** 只改本地镜像：服务端下发时用 */
  function mirrorWorldBehavior(next: WorldBehaviorFlags): void {
    worldBehavior.value = next
    localStorage.setItem(WORLD_BEHAVIOR_KEY, JSON.stringify(next))
  }

  /** 切一个世界行为开关：先本地生效，再异步写服务端 */
  function setWorldBehavior(key: WorldBehaviorKey, next: boolean): void {
    mirrorWorldBehavior({ ...worldBehavior.value, [key]: next })
    void settingsApi
      .update({ [WORLD_BEHAVIOR_PATCH[key]]: next } as Partial<UserSettings>)
      .catch(() => undefined)
  }

  /**
   * 开/关 NenoWorld。关掉是「彻底关」：导航入口隐藏、相关路由回首页，
   * 聊天里也不再注入世界状态（服务端读同一个开关）。
   */
  function setNenoWorldEnabled(next: boolean): void {
    mirrorNenoWorldEnabled(next)
    void settingsApi.update({ nenoWorldEnabled: next }).catch(() => undefined)
  }

  /**
   * 设置启动落点：本地先生效并落镜像，再异步写服务端。
   * null 表示清掉偏好，回退到「上次会话」。
   */
  function setStartupTarget(next: string | null): void {
    startupTarget.value = next
    if (next === null) localStorage.removeItem(STARTUP_TARGET_KEY)
    else localStorage.setItem(STARTUP_TARGET_KEY, next)
    void settingsApi.update({ startupTarget: next }).catch(() => undefined)
  }

  /** 只改本地镜像：服务端下发时用，避免回写触发一次多余的 PATCH */
  function mirrorStartupTarget(next: string | null): void {
    startupTarget.value = next
    if (next === null) localStorage.removeItem(STARTUP_TARGET_KEY)
    else localStorage.setItem(STARTUP_TARGET_KEY, next)
  }

  function markNenoWorldIntroSeen(): void {
    nenoWorldIntroSeen.value = true
    localStorage.setItem(NENO_WORLD_INTRO_KEY, 'true')
  }

  /** 设置页「重看引导」用：把标记清掉，下次进页面再弹 */
  function resetNenoWorldIntro(): void {
    nenoWorldIntroSeen.value = false
    localStorage.removeItem(NENO_WORLD_INTRO_KEY)
  }

  function setShowNavLabels(next: boolean): void {
    showNavLabels.value = next
    localStorage.setItem(NAV_LABELS_KEY, String(next))
  }

  /** 切换通讯录/动态的显示；主页不在入参内，始终可见 */
  function setNavVisible(key: Exclude<PrimaryNavKey, 'messages'>, visible: boolean): void {
    const picked = new Set(visibleNav.value)
    if (visible) picked.add(key)
    else picked.delete(key)
    visibleNav.value = PRIMARY_NAV_KEYS.filter((item) => item === 'messages' || picked.has(item))
    localStorage.setItem(NAV_VISIBILITY_KEY, JSON.stringify(visibleNav.value))
  }

  function isNavVisible(key: PrimaryNavKey): boolean {
    return visibleNav.value.includes(key)
  }

  function setFontPreset(next: FontPreset): void {
    fontPreset.value = next
    localStorage.setItem(FONT_PRESET_KEY, next)
    applyTheme()
  }

  function setFontCustom(next: string): void {
    fontCustom.value = sanitizeFontFamily(next)
    localStorage.setItem(FONT_CUSTOM_KEY, fontCustom.value)
    applyTheme()
  }

  function setShowConnectorHints(next: boolean): void {
    showConnectorHints.value = next
    localStorage.setItem(CONNECTOR_HINTS_KEY, String(next))
  }

  function setShowAiBadge(next: boolean): void {
    showAiBadge.value = next
    localStorage.setItem(AI_BADGE_KEY, String(next))
  }

  function setAiMarkdown(next: boolean): void {
    aiMarkdown.value = next
    localStorage.setItem(AI_MARKDOWN_KEY, String(next))
  }

  function setAvatarPosition(next: AvatarPosition): void {
    avatarPosition.value = next
    localStorage.setItem(AVATAR_POSITION_KEY, next)
  }

  /** 设置/清除聊天背景（null 表示清除），同步镜像到 localStorage 供下次启动免闪 */
  function setChatBackground(url: string | null, accentHex: string | null): void {
    chatBgUrl.value = url
    chatBgAccent.value = accentHex ? normalizeHex(accentHex) : null
    if (url) localStorage.setItem(CHAT_BG_URL_KEY, url)
    else localStorage.removeItem(CHAT_BG_URL_KEY)
    if (chatBgAccent.value) localStorage.setItem(CHAT_BG_ACCENT_KEY, chatBgAccent.value)
    else localStorage.removeItem(CHAT_BG_ACCENT_KEY)
    applyTheme()
  }

  function setAccentFollowBg(next: boolean): void {
    accentFollowBg.value = next
    localStorage.setItem(ACCENT_FOLLOW_BG_KEY, String(next))
    applyTheme()
  }

  /** 服务端下发的背景设置覆盖本地镜像（只碰背景字段，theme/accent 仍是纯本地偏好） */
  function applyServerBackground(settings: Pick<UserSettings, 'chatBgUrl' | 'chatBgAccent'>): void {
    setChatBackground(settings.chatBgUrl, settings.chatBgAccent)
  }

  /** 登出/切服务器时清掉上一账号的背景与落点，避免下一账号首屏串台 */
  function clearServerBackground(): void {
    setChatBackground(null, null)
    mirrorStartupTarget(null)
  }

  function toggleConversationList(): void {
    setConversationListCollapsed(!conversationListCollapsed.value)
  }

  /**
   * 服务端下发的设置覆盖本地镜像。
   * 这里一律直接赋值：服务端值再回写一次没有意义，还会多一次 PATCH。
   */
  function applyServerSettings(settings: UserSettings): void {
    theme.value = settings.theme
    accent.value = settings.accent
    density.value = settings.density === 'compact' ? 'compact' : 'cozy'
    // 服务端的倍率可能是任意历史值：吸附到最近的档位，别把字号渲染成 1.03 这种半档
    fontScale.value = nearestFontScale(settings.fontScale)
    localStorage.setItem(DENSITY_KEY, density.value)
    localStorage.setItem(FONT_SCALE_KEY, String(fontScale.value))
    // 手机上没有 Ctrl 键，发送方式只用本机选择，别被服务端的桌面偏好覆盖
    if (!isMobile.value) {
      sendKey.value = settings.sendKey
      localStorage.setItem(SEND_KEY_KEY, settings.sendKey)
    }
    reduceMotion.value = settings.reduceMotion
    localStorage.setItem(REDUCE_MOTION_KEY, String(settings.reduceMotion))
    // 老服务端可能没有这个字段：缺省按「开着」处理，别把功能误关
    mirrorRoleplayEnabled(settings.roleplayEnabled !== false)
    mirrorNenoWorldEnabled(settings.nenoWorldEnabled !== false)
    mirrorStartupTarget(settings.startupTarget ?? null)
    mirrorWorldBehavior({
      routines: settings.worldRoutinesEnabled !== false,
      fullShiftWage: settings.worldFullShiftWage !== false,
      eventCleanup: settings.worldEventCleanup !== false,
      npcCustomers: settings.worldNpcCustomers !== false,
      gossip: settings.worldGossip !== false,
      needs: settings.worldNeedsEnabled !== false,
    })
    localStorage.setItem(THEME_KEY, settings.theme)
    localStorage.setItem(ACCENT_KEY, settings.accent)
    applyTheme()
  }

  watch(prefersDark, () => {
    if (theme.value === ThemeMode.System) applyTheme()
  })

  applyTheme()

  return {
    theme,
    accent,
    accentManual,
    density,
    fontScale,
    chatColWidth,
    timeFormat,
    membersPanelOpen,
    conversationFilter,
    collapsedListSections,
    reduceMotion,
    iconMotionAmount,
    iconMotionDuration,
    showThinkingAnimation,
    thinkingAnimationStyle,
    sendKey,
    messageStyle,
    messageDisplay,
    conversationActiveStyle,
    inputStyle,
    linkDisplay,
    fontPreset,
    fontCustom,
    conversationListWidth,
    conversationListCollapsed,
    conversationListHidden,
    showNavLabels,
    visibleNav,
    showConnectorHints,
    showAiBadge,
    aiMarkdown,
    avatarPosition,
    chatBgUrl,
    chatBgAccent,
    accentFollowBg,
    roleplayEnabled,
    nenoWorldEnabled,
    worldBehavior,
    nenoWorldIntroSeen,
    startupTarget,
    navSection,
    mobileTab,
    rightPanel,
    drawerOpen,
    commandOpen,
    isMobile,
    isTablet,
    isDesktop,
    resolvedTheme,
    applyTheme,
    setTheme,
    toggleTheme,
    setAccent,
    setAccentManual,
    setMessageStyle,
    setMessageDisplay,
    setConversationActiveStyle,
    setInputStyle,
    setLinkDisplay,
    setFontPreset,
    setFontCustom,
    setSendKey,
    setDensity,
    setFontScale,
    setChatColWidth,
    setTimeFormat,
    setConversationFilter,
    setMembersPanelOpen,
    toggleMembersPanel,
    toggleListSection,
    isListSectionCollapsed,
    setReduceMotion,
    setIconMotionAmount,
    setIconMotionDuration,
    setShowThinkingAnimation,
    setThinkingAnimationStyle,
    setConversationListCollapsed,
    setConversationListWidth,
    toggleConversationList,
    setShowNavLabels,
    setNavVisible,
    isNavVisible,
    setShowConnectorHints,
    setShowAiBadge,
    setAiMarkdown,
    setAvatarPosition,
    setChatBackground,
    setAccentFollowBg,
    setNenoWorldEnabled,
    setRoleplayEnabled,
    setStartupTarget,
    mirrorStartupTarget,
    setWorldBehavior,
    markNenoWorldIntroSeen,
    resetNenoWorldIntro,
    applyServerBackground,
    clearServerBackground,
    applyServerSettings,
  }
})
