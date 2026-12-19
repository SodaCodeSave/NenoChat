<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Avatar from '@/components/ui/Avatar.vue'
import Icon from '@/components/ui/Icon.vue'
import type { IconName } from '@/components/ui/icons'
import TextInput from '@/components/ui/form/TextInput.vue'
import SettingsSaveBar from '@/components/ui/form/SettingsSaveBar.vue'
import AccountSettings from '@/components/settings/sections/AccountSettings.vue'
import AppearanceSettings from '@/components/settings/sections/AppearanceSettings.vue'
import ServerSettings from '@/components/settings/sections/ServerSettings.vue'
import MobilePairing from '@/components/settings/sections/MobilePairing.vue'
import AboutSettings from '@/components/settings/sections/AboutSettings.vue'
import NenoWorldSettings from '@/components/settings/sections/NenoWorldSettings.vue'
import ModeSettings from '@/components/settings/sections/ModeSettings.vue'
import AiSettings from '@/components/settings/AiSettings.vue'
import UsageStatsSettings from '@/components/settings/UsageStatsSettings.vue'
import PersonaSettings from '@/components/settings/PersonaSettings.vue'
import ImBridgeSettings from '@/components/settings/ImBridgeSettings.vue'
import ConnectorSettings from '@/components/settings/ConnectorSettings.vue'
import WebSearchSettings from '@/components/settings/WebSearchSettings.vue'
import VoiceSettings from '@/components/settings/VoiceSettings.vue'
import McpSkillSettings from '@/components/settings/McpSkillSettings.vue'
import ImageGenerationSettings from '@/components/settings/ImageGenerationSettings.vue'
import StickerSettings from '@/components/settings/StickerSettings.vue'
import NotificationSettings from '@/components/settings/NotificationSettings.vue'
import StorageSettings from '@/components/settings/StorageSettings.vue'
import { useAuthStore } from '@/stores/auth'
import { useServersStore } from '@/stores/servers'
import { useUiStore } from '@/stores/ui'
import { useSettingsStatusStore } from '@/stores/settings-status'
import { smoothScrollBehavior } from '@/composables/motion'

type SectionKey =
  | 'account'
  | 'appearance'
  | 'notification'
  | 'server'
  | 'mobile'
  | 'ai'
  | 'usage-stats'
  | 'persona'
  | 'connectors'
  | 'im'
  | 'webSearch'
  | 'voice'
  | 'mcpSkill'
  | 'imageGeneration'
  | 'stickers'
  | 'nenoWorld'
  | 'mode'
  | 'storage'
  | 'about'

interface SettingsAnchor {
  id: string
  label: string
  keywords?: string
  icon: IconName
}

interface SettingsSection {
  key: SectionKey
  label: string
  icon: IconName
  description: string
  anchors: SettingsAnchor[]
}

/** 只在扮演开着时才有意义的分区：关掉扮演后连入口都不该出现 */
const ROLEPLAY_ONLY_SECTIONS = new Set<SectionKey>(['persona', 'stickers', 'nenoWorld'])

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const servers = useServersStore()
const ui = useUiStore()
const settingsStatus = useSettingsStatusStore()

const allSections: SettingsSection[] = [
  {
    key: 'account',
    label: '账号',
    icon: 'user',
    description: '管理个人资料、账号信息与登录状态',
    anchors: [
      { id: 'profile', label: '个人资料', keywords: '昵称 头像 签名 资料', icon: 'user' },
      { id: 'account-info', label: '账号信息', keywords: '用户名 id', icon: 'hash' },
      { id: 'danger', label: '危险操作', keywords: '退出登录 登出', icon: 'logout' },
    ],
  },
  {
    key: 'appearance',
    label: '外观',
    icon: 'sun',
    description: '启动页面、主题、主题色与聊天输入偏好',
    anchors: [
      { id: 'startup', label: '启动页面', keywords: '打开软件 默认 进入 首页 AI 私聊 会话', icon: 'arrowUp' },
      { id: 'theme', label: '主题', keywords: '深色 浅色 系统 主题色 颜色 claude', icon: 'sun' },
      { id: 'font', label: '字体', keywords: '衬线 宋体 楷体 无衬线 自定义 字族', icon: 'textAa' },
      { id: 'reading', label: '阅读与时间', keywords: '字号 大小 密度 紧凑 间距 行距 列宽 宽度 时间 24小时 12小时 上午 下午', icon: 'clock' },
      { id: 'sidebar', label: '侧边栏', keywords: '导航栏 菜单 文字 图标 收窄 隐藏', icon: 'panelRight' },
      { id: 'background', label: '聊天背景', keywords: '背景 壁纸 背景图 主题色 随背景', icon: 'palette' },
      { id: 'input', label: '聊天与输入', keywords: '发送 快捷键 enter', icon: 'comment' },
      { id: 'shortcuts', label: '键盘快捷键', keywords: '快捷键 键盘 组合键 搜索 esc enter', icon: 'command' },
      { id: 'motion', label: '动效', keywords: '动画 减少动效', icon: 'sparkles' },
    ],
  },
  {
    key: 'notification',
    label: '通知',
    icon: 'bell',
    description: '系统通知、声音与免打扰',
    anchors: [],
  },
  {
    key: 'server',
    label: '服务器',
    icon: 'server',
    description: '连接、切换与移除自建服务端',
    anchors: [
      { id: 'current', label: '已连接的服务器', keywords: '切换 地址', icon: 'server' },
      { id: 'add', label: '添加服务器', keywords: '新增 连接', icon: 'plus' },
    ],
  },
  {
    key: 'mobile',
    label: '手机接入',
    icon: 'smartphone',
    description: '开个二维码，让手机连上这台电脑的数据',
    anchors: [{ id: 'mobile-access', label: '手机接入', keywords: '二维码 扫码 局域网 手机 配对', icon: 'smartphone' }],
  },
  {
    key: 'ai',
    label: 'AI 模型',
    icon: 'sparkles',
    description: '服务商、模型与回复方式',
    anchors: [
      { id: 'providers', label: '服务商', keywords: '模型 api key 端点 余额 识图 上下文窗口', icon: 'key' },
      { id: 'defaultModels', label: '默认模型', keywords: '默认 主模型 识图 记忆 动态 高级 基础', icon: 'cpu' },
      { id: 'context', label: '上下文与输入', keywords: '上下文 窗口 预算 历史 省钱 提速', icon: 'memory' },
      { id: 'reply', label: '回复与调试', keywords: '流式 分段 调试 token', icon: 'message' },
    ],
  },
  {
    key: 'usage-stats',
    label: '用量统计',
    icon: 'chart',
    description: 'AI token 消耗：按角色、按模型、按功能与时间趋势',
    anchors: [
      { id: 'overview', label: '用量总览', keywords: 'token 统计 用量 消耗 图表 趋势', icon: 'chart' },
      { id: 'by-ai', label: '按 AI 统计', keywords: '角色 模型 token 排行', icon: 'brain' },
      { id: 'by-kind', label: '按功能统计', keywords: '功能 场景 对话 记忆 识图', icon: 'grid' },
    ],
  },
  {
    key: 'persona',
    label: '角色与互动',
    icon: 'users',
    description: 'AI 角色与主动消息、动态广场、群聊等自动互动',
    anchors: [
      { id: 'personas', label: 'AI 角色', keywords: '人设 角色卡 新建 编辑', icon: 'users' },
      { id: 'relationship', label: '关系系统', keywords: '关系 阶段 亲密度 恋人 好感', icon: 'heart' },
      { id: 'proactive', label: '自动互动', keywords: '主动消息 动态 群聊 概率 免打扰', icon: 'bell' },
    ],
  },
  {
    key: 'connectors',
    label: '连接器',
    icon: 'plug',
    description: '连接第三方数据源，让 AI 能总结视频、查询天气',
    anchors: [
      { id: 'connectors', label: '连接器', keywords: 'b站 bilibili 天气 第三方 数据源', icon: 'plug' },
    ],
  },
  {
    key: 'im',
    label: '外部 IM',
    icon: 'at',
    description: '绑定 QQ / 微信私聊、选择角色并管理访客记忆',
    anchors: [
      { id: 'im-connections', label: '机器人连接', keywords: 'QQ 扫码 添加 启用 停用 NapCat WebSocket Webhook', icon: 'at' },
      { id: 'im-access', label: '接入与私聊', keywords: '会话 白名单 群 主人 配对 OpenID 绑定', icon: 'send' },
      { id: 'im-role', label: '访客角色与记忆', keywords: '人设 共享 事实 待审 记忆模式', icon: 'pin' },
      { id: 'im-events', label: '最近回复', keywords: '消息 回复 记录 状态 失败', icon: 'reply' },
    ],
  },
  {
    key: 'webSearch',
    label: '网络搜索',
    icon: 'compass',
    description: '配置联网搜索服务商，让 AI 检索最新网页资料',
    anchors: [
      { id: 'web-search', label: '网络搜索', keywords: '搜索 联网 deepseek tavily searxng 网页 实时 最新', icon: 'compass' },
    ],
  },
  {
    key: 'voice',
    label: '语音生成与识别',
    icon: 'volume',
    description: '配置语音合成与语音识别，让 AI 能发语音、听懂你说的话',
    anchors: [
      { id: 'voice', label: '语音生成与识别', keywords: '语音 声音 tts asr 朗读 识别 麦克风 火山 百炼 mimo', icon: 'volume' },
    ],
  },
  {
    key: 'mcpSkill',
    label: 'MCP & Skill',
    icon: 'memory',
    description: '接入 MCP 工具服务器与技能提示词包，扩展 AI 的能力',
    anchors: [
      { id: 'mcp', label: 'MCP 服务器', keywords: 'mcp 工具 function calling 外部扩展', icon: 'wrench' },
      { id: 'skills', label: '技能', keywords: 'skill 技能 提示词包 markdown', icon: 'book' },
    ],
  },
  {
    key: 'imageGeneration',
    label: '图像生成',
    icon: 'image',
    description: '配置图像生成 API，让模型能在对话里直接画图',
    anchors: [{ id: 'imageGeneration', label: '图像生成', keywords: '画图 生图 图片 绘插画 openai dalle gpt-image', icon: 'image' }],
  },
  {
    key: 'stickers',
    label: '表情包',
    icon: 'smile',
    description: '表情分组、上传与 AI 使用权限',
    anchors: [{ id: 'packs', label: '表情包分组', keywords: '表情 上传 导入 ai', icon: 'smile' }],
  },
  {
    key: 'storage',
    label: '存储与数据',
    icon: 'folder',
    description: '本机占用、缓存策略与备份导入导出',
    anchors: [
      { id: 'delete-data', label: '删除聊天记录与 AI 记忆', keywords: '清空 删除 聊天记录 记忆 忘记', icon: 'minus' },
      { id: 'usage', label: '占用总览', keywords: '空间 大小 统计', icon: 'gauge' },
      { id: 'cache', label: '附件缓存', keywords: '缓存 上限 过期 清理', icon: 'trash' },
      { id: 'mirror', label: '本地消息镜像', keywords: '清空 镜像 消息', icon: 'copy' },
      { id: 'export', label: '导出本机数据', keywords: '本机数据 本地镜像 备份 导出 json', icon: 'download' },
      { id: 'import', label: '导入本机数据', keywords: '本机数据 本地镜像 恢复 导入 json', icon: 'upload' },
    ],
  },
  {
    key: 'nenoWorld',
    label: 'NenoWorld',
    icon: 'globe',
    description: '一个跟着现实时间走的城市（Beta），可以在这里彻底关掉',
    anchors: [{ id: 'neno-world', label: 'NenoWorld 功能开关', keywords: 'world 世界 城市 beta 关闭 开启 引导', icon: 'globe' }],
  },
  {
    key: 'mode',
    label: '使用模式',
    icon: 'settings',
    description: '角色扮演 / Agent 对话，一键切换客户端形态',
    anchors: [{ id: 'mode', label: '角色扮演', keywords: 'rp 扮演 角色 agent 客户端 模式 关闭', icon: 'swap' }],
  },
  {
    key: 'about',
    label: '关于',
    icon: 'message',
    description: '版本信息与数据存储方式',
    anchors: [
      { id: 'version', label: '版本信息', keywords: '版本 客户端 服务端 更新 检查', icon: 'info' },
      { id: 'update-source', label: '更新源', keywords: '镜像 加速 github 测速 下载源', icon: 'refresh' },
      { id: 'storage-mode', label: '数据模式', keywords: 'sqlite 本地 离线', icon: 'database' },
    ],
  },
]

const groups: { label: string; keys: SectionKey[] }[] = [
  { label: '账号', keys: ['account', 'mode', 'appearance', 'notification'] },
  { label: '智能', keys: ['ai', 'usage-stats', 'persona', 'stickers', 'nenoWorld'] },
  { label: '能力扩展', keys: ['connectors', 'im', 'webSearch', 'voice', 'mcpSkill', 'imageGeneration'] },
  { label: '系统与服务', keys: ['server', 'mobile', 'storage', 'about'] },
]

const sectionComponents = {
  account: AccountSettings,
  appearance: AppearanceSettings,
  notification: NotificationSettings,
  server: ServerSettings,
  mobile: MobilePairing,
  ai: AiSettings,
  'usage-stats': UsageStatsSettings,
  persona: PersonaSettings,
  connectors: ConnectorSettings,
  im: ImBridgeSettings,
  webSearch: WebSearchSettings,
  voice: VoiceSettings,
  mcpSkill: McpSkillSettings,
  imageGeneration: ImageGenerationSettings,
  stickers: StickerSettings,
  nenoWorld: NenoWorldSettings,
  mode: ModeSettings,
  storage: StorageSettings,
  about: AboutSettings,
}

/** 一体版内置了服务端，没有可切换的服务器；联网版反过来没有手机接入入口 */
const sections = computed(() =>
  allSections.filter((section) => {
    if (section.key === 'mobile') return servers.integrated
    if (section.key === 'server') return !servers.integrated
    // 关闭扮演后，角色、表情包与 NenoWorld 这三块整体消失
    if (!ui.roleplayEnabled && ROLEPLAY_ONLY_SECTIONS.has(section.key)) return false
    return true
  }),
)

const visibleGroups = computed(() =>
  groups
    .map((group) => ({
      label: group.label,
      keys: group.keys.filter((key) => sections.value.some((section) => section.key === key)),
    }))
    .filter((group) => group.keys.length > 0),
)

const sectionMap = computed(
  () => new Map(sections.value.map((section) => [section.key, section] as const)),
)

const activeSection = ref<SectionKey>('account')
const activeAnchor = ref('')
const query = ref('')
const scrollEl = ref<HTMLElement | null>(null)

/** 路由里的 section 段：手机端靠它区分「分类列表」与「具体设置页」 */
const sectionParam = computed(() => (typeof route.params.section === 'string' ? route.params.section : ''))
/** 手机端两级结构：/settings 是分类列表，/settings/:section 才渲染设置内容 */
const mobileDetail = computed(() => ui.isMobile && sectionMap.value.has(sectionParam.value as SectionKey))

const currentMeta = computed(
  () => sectionMap.value.get(activeSection.value) ?? sections.value[0]!,
)
const currentComponent = computed(() => sectionComponents[activeSection.value])
const anchors = computed(() => currentMeta.value.anchors)
const hasQuery = computed(() => query.value.trim().length > 0)

/** 左侧设置目录选中底：独立一层跟着当前分区滑动 */
const settingsNavEl = ref<HTMLElement | null>(null)
const settingsIndicator = reactive({ visible: false, ready: false, x: 0, y: 0, w: 0, h: 0 })
let settingsObserver: ResizeObserver | null = null

const settingsIndicatorStyle = computed(() => ({
  width: `${settingsIndicator.w}px`,
  height: `${settingsIndicator.h}px`,
  transform: `translate3d(${settingsIndicator.x}px, ${settingsIndicator.y}px, 0)`,
}))

function measureSettingsNav(): void {
  const container = settingsNavEl.value
  const active = container?.querySelector<HTMLElement>('[data-active="true"]')
  if (!container || !active || hasQuery.value) {
    settingsIndicator.visible = false
    return
  }
  settingsIndicator.x = active.offsetLeft
  settingsIndicator.y = active.offsetTop
  settingsIndicator.w = active.offsetWidth
  settingsIndicator.h = active.offsetHeight
  settingsIndicator.visible = true
}

watch(
  [
    activeSection,
    query,
    () => visibleGroups.value.map((group) => group.keys.join(',')).join('|'),
  ],
  async () => {
    await nextTick()
    measureSettingsNav()
  },
)

onMounted(() => {
  requestAnimationFrame(() => {
    measureSettingsNav()
    settingsIndicator.ready = true
  })
  if (typeof ResizeObserver !== 'undefined' && settingsNavEl.value) {
    settingsObserver = new ResizeObserver(() => measureSettingsNav())
    settingsObserver.observe(settingsNavEl.value)
  }
})

function metaOf(key: SectionKey): SettingsSection {
  return sectionMap.value.get(key) ?? currentMeta.value
}

const searchResults = computed(() => {
  const keyword = query.value.trim().toLowerCase()
  if (!keyword) return []
  const results: { section: SettingsSection; anchor: SettingsAnchor | null }[] = []
  for (const section of sections.value) {
    const sectionHit = `${section.label} ${section.description}`
      .toLowerCase()
      .includes(keyword)
    if (sectionHit) results.push({ section, anchor: null })
    for (const anchor of section.anchors) {
      const text = `${anchor.label} ${anchor.keywords ?? ''} ${section.label}`.toLowerCase()
      if (text.includes(keyword)) results.push({ section, anchor })
    }
  }
  return results.slice(0, 12)
})

/** 手机端列表页只按分类过滤，点到哪一类就进哪一页 */
const mobileHits = computed(() => {
  const keyword = query.value.trim().toLowerCase()
  if (!keyword) return []
  return sections.value.filter((section) => {
    const text = [
      section.label,
      section.description,
      ...section.anchors.map((anchor) => `${anchor.label} ${anchor.keywords ?? ''}`),
    ]
      .join(' ')
      .toLowerCase()
    return text.includes(keyword)
  })
})

watch(
  () => route.params.section,
  (value) => {
    if (typeof value === 'string' && sectionMap.value.has(value as SectionKey)) {
      activeSection.value = value as SectionKey
      // 换分区时清掉上一页遗留的失败/已保存状态，避免误导
      settingsStatus.reset()
    }
  },
  { immediate: true },
)

// 会话设置可直接打开 AI 服务商卡片；桌面和手机共用当前滚动容器。
watch([() => route.hash, scrollEl], async ([hash, container]) => {
  if (!container || hash !== '#providers' || activeSection.value !== 'ai') return
  await nextTick()
  container.querySelector('#providers')?.scrollIntoView({ block: 'start' })
  activeAnchor.value = 'providers'
}, { flush: 'post' })

/** 滚动容器在列表页与内容页之间切换，监听要跟着搬家 */
watch(scrollEl, (current, previous) => {
  previous?.removeEventListener('scroll', onScroll)
  current?.addEventListener('scroll', onScroll, { passive: true })
})

onBeforeUnmount(() => {
  scrollEl.value?.removeEventListener('scroll', onScroll)
  settingsObserver?.disconnect()
  settingsObserver = null
})

/** 长页面用滚动位置点亮右侧子导航 */
function onScroll(): void {
  if (anchors.value.length === 0) return
  const containerTop = scrollEl.value?.getBoundingClientRect().top ?? 0
  let current = anchors.value[0]?.id ?? ''
  for (const anchor of anchors.value) {
    const element = document.getElementById(anchor.id)
    if (!element) continue
    if (element.getBoundingClientRect().top - containerTop <= 80) current = anchor.id
  }
  activeAnchor.value = current
}

/** 进入某一类设置：手机端会切到详情页，桌面端只换右侧内容 */
async function openSection(key: SectionKey): Promise<void> {
  query.value = ''
  activeAnchor.value = ''
  activeSection.value = key
  if (sectionParam.value !== key) await router.push(`/settings/${key}`)
  await nextTick()
  scrollEl.value?.scrollTo({ top: 0 })
}

/** 详情页返回：从列表进来的直接回退，深链进来的换成列表页 */
function backToList(): void {
  if (router.options.history.state.back) router.back()
  else void router.replace('/settings')
}

async function goToSection(key: SectionKey, anchorId = ''): Promise<void> {
  query.value = ''
  activeSection.value = key
  if (sectionParam.value !== key) await router.push(`/settings/${key}`)
  await nextTick()
  if (!anchorId) {
    scrollEl.value?.scrollTo({ top: 0 })
    return
  }
  const element = document.getElementById(anchorId)
  element?.scrollIntoView({ block: 'start', behavior: smoothScrollBehavior() })
  activeAnchor.value = anchorId
}

function submitSearch(): void {
  const first = searchResults.value[0]
  if (first) void goToSection(first.section.key, first.anchor?.id ?? '')
}
</script>

<template>
  <!-- 手机端一级页：设置分类列表 -->
  <div v-if="ui.isMobile && !mobileDetail" class="flex h-full min-h-0 flex-col bg-surface">
    <header class="shrink-0 border-b border-line px-4 pb-2.5 pt-[calc(0.5rem+var(--safe-top))]">
      <h1 class="text-[21px] font-semibold text-text-strong">设置</h1>
    </header>

    <div ref="scrollEl" class="scroll-area min-h-0 flex-1">
      <div class="px-4 pb-6 pt-3">
        <button
          type="button"
          class="mb-3 flex w-full items-center gap-3 rounded-xl bg-surface-2 px-3.5 py-3 text-left transition-colors active:bg-surface-3"
          @click="openSection('account')"
        >
          <Avatar
            :name="auth.user?.displayName ?? '我'"
            :src="auth.user?.avatarUrl ?? null"
            :seed="auth.user?.id"
            :size="44"
          />
          <span class="min-w-0 flex-1">
            <span class="block truncate text-[15px] font-semibold text-text-strong">
              {{ auth.user?.displayName ?? '未登录' }}
            </span>
            <span class="block truncate text-[12px] text-muted">@{{ auth.user?.username ?? '-' }}</span>
          </span>
          <Icon name="chevronRight" :size="16" class="shrink-0 text-muted" />
        </button>

        <div class="mb-3">
          <TextInput
            v-model="query"
            size="sm"
            icon="search"
            placeholder="搜索设置项，如 主题、通知、备份"
            autocomplete="off"
            spellcheck="false"
          >
            <template #suffix>
              <button
                v-if="hasQuery"
                type="button"
                class="mr-1 grid h-5 w-5 place-items-center rounded text-muted active:bg-surface-3"
                aria-label="清空搜索"
                @click="query = ''"
              >
                <Icon name="close" :size="11" />
              </button>
            </template>
          </TextInput>
        </div>

        <template v-if="hasQuery">
          <p class="px-1 pb-1.5 text-[11px] font-medium uppercase tracking-wide text-muted">搜索结果</p>
          <p
            v-if="mobileHits.length === 0"
            class="rounded-xl bg-surface-2 px-3.5 py-4 text-[13px] text-muted"
          >
            没有找到匹配的设置项
          </p>
          <div v-else class="overflow-hidden rounded-xl bg-surface-2">
            <button
              v-for="hit in mobileHits"
              :key="hit.key"
              type="button"
              class="flex w-full items-center gap-3 border-t border-line px-3.5 py-3 text-left transition-colors first:border-t-0 active:bg-surface-3"
              @click="openSection(hit.key)"
            >
              <span class="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-accent-soft text-accent">
                <Icon :name="hit.icon" :size="16" />
              </span>
              <span class="min-w-0 flex-1">
                <span class="block truncate text-[14px] text-text-strong">{{ hit.label }}</span>
                <span class="block truncate text-[12px] text-muted">{{ hit.description }}</span>
              </span>
              <Icon name="chevronRight" :size="15" class="shrink-0 text-muted" />
            </button>
          </div>
        </template>

        <template v-else>
          <div v-for="group in visibleGroups" :key="group.label" class="mb-3.5 last:mb-0">
            <p class="px-1 pb-1.5 text-[11px] font-medium uppercase tracking-wide text-muted">
              {{ group.label }}
            </p>
            <div class="overflow-hidden rounded-xl bg-surface-2">
              <button
                v-for="key in group.keys"
                :key="key"
                type="button"
                class="flex w-full items-center gap-3 border-t border-line px-3.5 py-3 text-left transition-colors first:border-t-0 active:bg-surface-3"
                @click="openSection(key)"
              >
                <span class="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-accent-soft text-accent">
                  <Icon :name="metaOf(key).icon" :size="16" />
                </span>
                <span class="min-w-0 flex-1">
                  <span class="block truncate text-[14px] text-text-strong">{{ metaOf(key).label }}</span>
                  <span class="block truncate text-[12px] text-muted">{{ metaOf(key).description }}</span>
                </span>
                <Icon name="chevronRight" :size="15" class="shrink-0 text-muted" />
              </button>
            </div>
          </div>
        </template>

      </div>
    </div>
  </div>

  <div v-else class="flex h-full min-h-0" :class="ui.isMobile ? 'flex-col' : ''">
    <!-- 桌面端：分类导航 -->
    <aside
      v-if="!ui.isMobile"
      class="flex w-[236px] shrink-0 flex-col border-r border-line bg-surface-2"
    >
      <div class="flex items-center gap-2.5 px-4 pb-3 pt-4">
        <Avatar
          :name="auth.user?.displayName ?? '我'"
          :src="auth.user?.avatarUrl ?? null"
          :seed="auth.user?.id"
          :size="34"
        />
        <div class="min-w-0">
          <p class="truncate text-[13px] font-semibold text-text-strong">
            {{ auth.user?.displayName ?? '未登录' }}
          </p>
          <p class="truncate text-[11px] text-muted">@{{ auth.user?.username ?? '-' }}</p>
        </div>
      </div>

      <div class="px-3 pb-2">
        <TextInput
          v-model="query"
          size="sm"
          icon="search"
          placeholder="搜索设置项"
          autocomplete="off"
          spellcheck="false"
          @keydown.enter="submitSearch"
        >
          <template #suffix>
            <button
              v-if="hasQuery"
              type="button"
              class="mr-1 grid h-5 w-5 place-items-center rounded text-muted hover:bg-surface-3 hover:text-text"
              aria-label="清空搜索"
              @click="query = ''"
            >
              <Icon name="close" :size="11" />
            </button>
          </template>
        </TextInput>
      </div>

      <nav ref="settingsNavEl" class="scroll-area relative min-h-0 flex-1 px-2 pb-3">
        <span
          v-if="!hasQuery && settingsIndicator.visible"
          class="conv-indicator bg-surface shadow-sm"
          :class="{ 'conv-indicator--static': !settingsIndicator.ready }"
          :style="settingsIndicatorStyle"
          aria-hidden="true"
        />
        <template v-if="hasQuery">
          <p class="px-2 pb-1 pt-2 text-[11px] font-medium uppercase tracking-wide text-muted">
            搜索结果
          </p>
          <p v-if="searchResults.length === 0" class="px-2 py-4 text-[12px] text-muted">
            没有找到匹配的设置项
          </p>
          <button
            v-for="(result, index) in searchResults"
            :key="`${result.section.key}-${result.anchor?.id ?? 'root'}-${index}`"
            type="button"
            class="press stagger-rise mb-0.5 flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-surface-3"
            :style="{ '--i': index }"
            @click="goToSection(result.section.key, result.anchor?.id ?? '')"
          >
            <Icon :name="result.section.icon" :size="14" class="shrink-0 text-muted" />
            <span class="min-w-0 flex-1 truncate text-[13px] text-text">
              {{ result.anchor?.label ?? result.section.label }}
            </span>
            <span class="shrink-0 text-[11px] text-muted">{{ result.section.label }}</span>
          </button>
        </template>

        <template v-else>
          <div v-for="group in visibleGroups" :key="group.label" class="mb-3 last:mb-0">
            <p class="px-2 pb-1 pt-2 text-[11px] font-medium uppercase tracking-wide text-muted">
              {{ group.label }}
            </p>
            <button
              v-for="key in group.keys"
              :key="key"
              type="button"
              class="press relative z-10 mb-0.5 flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] transition-colors"
              :class="
                activeSection === key
                  ? 'font-medium text-text-strong'
                  : 'text-muted hover:bg-surface-3 hover:text-text'
              "
              :data-active="activeSection === key ? 'true' : 'false'"
              @click="goToSection(key)"
            >
              <Icon
                :name="metaOf(key).icon"
                :size="15"
                :filled="activeSection === key"
                :class="activeSection === key ? 'text-accent' : ''"
              />
              {{ metaOf(key).label }}
            </button>
          </div>
        </template>
      </nav>
    </aside>

    <!-- 手机端二级页：返回 + 当前分类标题 -->
    <header
      v-else
      class="flex shrink-0 items-center gap-1.5 border-b border-line bg-surface px-2 pb-2 pt-[calc(0.5rem+var(--safe-top))]"
    >
      <button
        type="button"
        class="grid h-9 w-9 place-items-center rounded-lg text-text transition-colors active:bg-surface-2"
        aria-label="返回设置"
        @click="backToList"
      >
        <Icon name="arrowLeft" :size="20" />
      </button>
      <h1 class="min-w-0 flex-1 truncate text-[16px] font-semibold text-text-strong">
        {{ currentMeta.label }}
      </h1>
    </header>

    <div class="flex min-h-0 min-w-0 flex-1">
      <div class="relative flex min-h-0 min-w-0 flex-1">
        <div ref="scrollEl" class="scroll-area min-w-0 flex-1">
          <div
            class="mx-auto w-full max-w-[880px] px-4 pb-14 md:px-8"
            :class="ui.isMobile ? 'pt-3' : 'pt-6'"
          >
            <div v-if="!ui.isMobile" class="mb-4">
              <h2 class="text-[19px] font-semibold tracking-tight text-text-strong">
                {{ currentMeta.label }}
              </h2>
            </div>

            <!-- 分区切换：新内容轻微上浮淡入 -->
            <Transition name="section-swap">
              <component :is="currentComponent" :key="activeSection" />
            </Transition>
          </div>
        </div>

        <SettingsSaveBar />
      </div>

      <!-- 桌面宽屏：本页目录。1280 以下让位给正文，否则三栏把内容挤到 560px -->
      <aside
        v-if="!ui.isMobile && anchors.length > 2"
        class="hidden w-[168px] shrink-0 py-6 pr-5 xl:block"
      >
        <div class="sticky top-0">
          <p class="mb-2 px-2 text-[11px] font-medium uppercase tracking-wide text-muted">
            本页目录
          </p>
          <button
            v-for="anchor in anchors"
            :key="anchor.id"
            type="button"
            class="press mb-0.5 flex w-full items-center gap-1.5 rounded-md border-l-2 px-2 py-1 text-left text-[12px] transition-colors"
            :class="
              activeAnchor === anchor.id
                ? 'rounded-l-none border-accent bg-accent-soft/50 font-medium text-accent'
                : 'border-transparent text-muted hover:bg-surface-2 hover:text-text'
            "
            @click="goToSection(activeSection, anchor.id)"
          >
            <Icon
              :name="anchor.icon"
              :size="13"
              :filled="activeAnchor === anchor.id"
              class="shrink-0"
            />
            <span class="min-w-0 truncate">{{ anchor.label }}</span>
          </button>
        </div>
      </aside>
    </div>
  </div>
</template>
