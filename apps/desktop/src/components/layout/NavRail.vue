<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Avatar from '@/components/ui/Avatar.vue'
import Badge from '@/components/ui/Badge.vue'
import Icon from '@/components/ui/Icon.vue'
import type { IconName } from '@/components/ui/icons'
import { useAuthStore } from '@/stores/auth'
import { useContactsStore } from '@/stores/contacts'
import { useConversationsStore } from '@/stores/conversations'
import { useSyncStore } from '@/stores/sync'
import { useUiStore } from '@/stores/ui'
import { NENO_WORLD_NAME, NENO_WORLD_NAV_LINES } from '@/components/world/branding'

const ui = useUiStore()
const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const contacts = useContactsStore()
const conversations = useConversationsStore()
const sync = useSyncStore()

onMounted(() => {
  void contacts.load()
})

interface NavItem {
  key: 'messages' | 'contacts' | 'moments' | 'world'
  icon: IconName
  label: string
  to: string
  /** NenoWorld 是 Beta 功能：入口上挂角标，关掉开关后整项消失 */
  beta?: boolean
  /** 名字太长时分两行写，避免撑破 44px 的图标位 */
  lines?: readonly string[]
}

const BASE_ITEMS: NavItem[] = [
  { key: 'messages', icon: 'message', label: '消息', to: '/' },
  { key: 'contacts', icon: 'users', label: '通讯录', to: '/contacts' },
  { key: 'moments', icon: 'compass', label: '动态', to: '/moments' },
  { key: 'world', icon: 'globe', label: NENO_WORLD_NAME, to: '/world', beta: true, lines: NENO_WORLD_NAV_LINES },
]

/**
 * 关闭扮演后这里就是纯 Agent 客户端：会话列表本身就是主界面，
 * 通讯录（好友）与动态都属于角色玩法，整项退场，只留一个「对话」。
 */
const items = computed<NavItem[]>(() =>
  ui.roleplayEnabled ? BASE_ITEMS : [{ key: 'messages', icon: 'message', label: '对话', to: '/' }],
)

/**
 * 一级导航按偏好过滤，底部工具区与设置入口不受影响。
 * NenoWorld 是独立观察入口，不参与「消息/通讯录/动态」那套可见性开关，
 * 但它自己有总开关：关掉之后整个入口都不出现。
 * 动态属于扮演玩法，关掉扮演后一并消失。
 */
const visibleItems = computed(() =>
  items.value.filter((item) => {
    if (item.key === 'world') return ui.nenoWorldEnabled
    if (item.key === 'moments' && !ui.roleplayEnabled) return false
    return ui.visibleNav.includes(item.key)
  }),
)

/** 设置入口在底部工具区，和顶部三个菜单项共用同一套选中态 */
type RailKey = NavItem['key'] | 'settings'

const activeKey = computed<RailKey>(() => {
  if (route.path.startsWith('/contacts')) return 'contacts'
  if (route.path.startsWith('/moments')) return 'moments'
  if (route.path.startsWith('/world')) return 'world'
  // 角色设置是独立页面，但仍属于设置区，选中态跟着底部设置按钮走
  if (route.path.startsWith('/settings') || route.path.startsWith('/persona')) return 'settings'
  return 'messages'
})

/** 会话列表的收起按钮只在聊天区出现，其它页面本来就自动收起 */
const isChatArea = computed(() => route.name === 'home' || route.name === 'conversation')

const connectionTone = computed(() => {
  switch (sync.status) {
    case 'live':
      return { color: 'bg-success', label: '实时同步中' }
    case 'catching-up':
      return { color: 'bg-accent', label: '正在同步消息…' }
    case 'connecting':
      return { color: 'bg-muted', label: '正在连接…' }
    case 'offline':
      return { color: 'bg-danger', label: '离线，消息将在恢复后同步' }
    default:
      return { color: 'bg-muted', label: '未连接' }
  }
})

/* --------------------- 底部头像的账号信息小弹窗 --------------------- */

const profileOpen = ref(false)
const avatarButton = ref<HTMLElement | null>(null)
const popup = ref<HTMLElement | null>(null)
const popupStyle = ref<{ left: string; top: string }>({ left: '0px', top: '0px' })

/** 弹窗尺寸固定，JS 定位时按中心对齐头像 */
const POPUP_WIDTH = 176
const POPUP_HEIGHT = 128

function placePopup(): void {
  const rect = avatarButton.value?.getBoundingClientRect()
  if (!rect) return
  const half = POPUP_HEIGHT / 2
  const centerY = rect.top + rect.height / 2
  popupStyle.value = {
    left: `${Math.min(rect.right + 8, window.innerWidth - POPUP_WIDTH - 12)}px`,
    top: `${Math.min(Math.max(centerY - half, 12), window.innerHeight - POPUP_HEIGHT - 12)}px`,
  }
}

function toggleProfile(): void {
  if (!profileOpen.value) placePopup()
  profileOpen.value = !profileOpen.value
}

/** 弹窗里的搜索入口：关弹窗再开命令面板，和底部搜索按钮同一入口 */
function openSearch(): void {
  profileOpen.value = false
  ui.commandOpen = true
}

/** 弹窗里的设置入口 */
function openSettings(): void {
  profileOpen.value = false
  router.push('/settings')
}

/* --------------------- 选中指示器 --------------------- */

const navEl = ref<HTMLElement | null>(null)
const itemEls = new Map<string, HTMLElement>()
const indicator = reactive({ visible: false, ready: false, x: 0, y: 0, w: 0, h: 0 })
let navObserver: ResizeObserver | null = null

/** 按钮挂载/卸载时登记，指示器靠它量位置 */
function setItemEl(key: string, el: unknown): void {
  if (el instanceof HTMLElement) itemEls.set(key, el)
  else itemEls.delete(key)
}

function measureIndicator(): void {
  const el = itemEls.get(activeKey.value)
  if (!navEl.value || !el || el.offsetParent === null) {
    indicator.visible = false
    return
  }
  indicator.x = el.offsetLeft
  indicator.y = el.offsetTop
  indicator.w = el.offsetWidth
  indicator.h = el.offsetHeight
  indicator.visible = true
}

const indicatorStyle = computed(() => ({
  width: `${indicator.w}px`,
  height: `${indicator.h}px`,
  transform: `translate3d(${indicator.x}px, ${indicator.y}px, 0)`,
}))

watch(
  [
    activeKey,
    () => visibleItems.value.map((item) => item.key).join(','),
    () => ui.showNavLabels,
    () => ui.avatarPosition,
  ],
  () => {
    void nextTick(measureIndicator)
  },
)

function onDocumentPointerDown(event: PointerEvent): void {
  const target = event.target as Node
  // 点在头像按钮上时交给 click 切换，避免「关掉又立刻打开」
  if (avatarButton.value?.contains(target) || popup.value?.contains(target)) return
  profileOpen.value = false
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') profileOpen.value = false
}

watch(
  () => ui.avatarPosition,
  (next) => {
    if (next !== 'bottom') profileOpen.value = false
  },
)

onMounted(() => {
  document.addEventListener('pointerdown', onDocumentPointerDown)
  document.addEventListener('keydown', onKeydown)
  void nextTick(() => {
    measureIndicator()
    // 首帧量好位置后再开过渡，避免指示器从左上角滑到当前项
    requestAnimationFrame(() => {
      indicator.ready = true
    })
    navObserver = new ResizeObserver(measureIndicator)
    if (navEl.value) navObserver.observe(navEl.value)
  })
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocumentPointerDown)
  document.removeEventListener('keydown', onKeydown)
  navObserver?.disconnect()
  navObserver = null
})
</script>

<template>
  <nav
    ref="navEl"
    class="relative flex shrink-0 flex-col items-center gap-1 border-r border-line bg-rail py-3 transition-[width] duration-200 ease-out"
    :class="ui.showNavLabels ? 'w-[64px]' : 'w-[56px]'"
  >
    <!-- 选中态高亮块：独立一层跟着当前项滑动 -->
    <span
      v-if="indicator.visible"
      class="nav-indicator"
      :class="{ 'nav-indicator--static': !indicator.ready }"
      :style="indicatorStyle"
      aria-hidden="true"
    />
    <!-- 头像入口：位置可在设置里切换为顶部或底部 -->
    <button
      v-if="ui.avatarPosition === 'top'"
      type="button"
      class="press relative mb-2"
      title="我的账号"
      @click="router.push('/settings/account')"
    >
      <Avatar
        :name="auth.user?.displayName ?? '我'"
        :src="auth.user?.avatarUrl ?? null"
        :seed="auth.user?.id"
        :size="38"
        ring
      />
      <span
        class="absolute -right-0.5 -bottom-0.5 h-3 w-3 rounded-full border-2 border-rail"
        :class="connectionTone.color"
        :title="connectionTone.label"
      />
    </button>

    <button
      v-for="item in visibleItems"
      :key="item.key"
      :ref="(el) => setItemEl(item.key, el)"
      type="button"
      class="press group relative z-[1] flex h-11 w-11 flex-col items-center justify-center rounded-xl transition-colors"
      :class="
        activeKey === item.key
          ? 'text-accent'
          : 'text-muted hover:bg-rail-active hover:text-text'
      "
      :title="item.label"
      :aria-label="item.label"
      :aria-current="activeKey === item.key ? 'page' : undefined"
      @click="router.push(item.to)"
    >
      <Icon :name="item.icon" :size="20" :filled="activeKey === item.key" />
      <span
        v-if="ui.showNavLabels && item.lines"
        class="mt-0.5 flex flex-col items-center text-[9px] leading-[1.05]"
      >
        <span v-for="line in item.lines" :key="line">{{ line }}</span>
      </span>
      <span v-else-if="ui.showNavLabels" class="mt-0.5 text-[10px] leading-none">{{ item.label }}</span>

      <!-- Beta 角标：不是稳定功能，别让用户以为它在正式版里 -->
      <span
        v-if="item.beta"
        class="absolute top-0 right-0.5 rounded-full bg-accent-soft px-1 text-[8px] leading-[12px] font-semibold text-accent"
        aria-hidden="true"
      >
        β
      </span>

      <span
        v-if="item.key === 'messages' && conversations.totalUnread > 0"
        class="absolute -top-0.5 right-0.5"
      >
        <Badge :count="conversations.totalUnread" />
      </span>
      <span
        v-else-if="item.key === 'messages' && conversations.totalMentions > 0"
        class="absolute -top-0.5 right-0.5"
      >
        <Badge :count="conversations.totalMentions" tone="mention" />
      </span>
      <span
        v-else-if="item.key === 'contacts' && contacts.incomingCount > 0"
        class="absolute -top-0.5 right-0.5"
      >
        <Badge :count="contacts.incomingCount" tone="mention" />
      </span>
    </button>

    <div class="mt-auto flex flex-col items-center gap-1">
      <button
        v-if="isChatArea && (ui.conversationListWidth === 72 || ui.conversationListHidden)"
        type="button"
        class="press grid h-9 w-9 place-items-center rounded-xl text-accent transition-colors hover:bg-rail-active hover:text-text"
        :title="
          ui.conversationListHidden
            ? '显示会话列表'
            : ui.conversationListCollapsed
              ? '展开会话列表'
              : '收起会话列表'
        "
        :aria-label="
          ui.conversationListHidden
            ? '显示会话列表'
            : ui.conversationListCollapsed
              ? '展开会话列表'
              : '收起会话列表'
        "
        :aria-pressed="ui.conversationListWidth === 72 || ui.conversationListHidden"
        @click="ui.toggleConversationList()"
      >
        <Icon name="panelRight" :size="18" motion="slide-left" />
      </button>

      <!-- 头像在顶部时保留底部工具区图标 -->
      <template v-if="ui.avatarPosition === 'top'">
        <button
          type="button"
          class="press grid h-9 w-9 place-items-center rounded-xl text-muted transition-colors hover:bg-rail-active hover:text-text"
          title="搜索（Ctrl+K）"
          @click="ui.commandOpen = true"
        >
          <Icon name="search" :size="18" />
        </button>
        <button
          type="button"
          class="press grid h-9 w-9 place-items-center rounded-xl text-muted transition-colors hover:bg-rail-active hover:text-text"
          :title="ui.resolvedTheme === 'dark' ? '切换到浅色' : '切换到深色'"
          @click="ui.toggleTheme()"
        >
          <Icon :name="ui.resolvedTheme === 'dark' ? 'sun' : 'moon'" :size="18" />
        </button>
        <button
          :ref="(el) => setItemEl('settings', el)"
          type="button"
          class="press relative z-[1] grid h-9 w-9 place-items-center rounded-xl transition-colors"
          :class="
            activeKey === 'settings'
              ? 'text-accent'
              : 'text-muted hover:bg-rail-active hover:text-text'
          "
          title="设置"
          aria-label="设置"
          :aria-current="activeKey === 'settings' ? 'page' : undefined"
          @click="router.push('/settings')"
        >
          <Icon name="settings" :size="18" :filled="activeKey === 'settings'" />
        </button>
      </template>

      <!-- 头像在底部：点击弹账号信息小窗，替代搜索 / 主题 / 设置图标 -->
      <div v-else ref="avatarButton" class="relative mb-1">
        <button
          type="button"
          class="relative block"
          title="我的账号"
          :aria-expanded="profileOpen"
          @click="toggleProfile"
        >
          <Avatar
            :name="auth.user?.displayName ?? '我'"
            :src="auth.user?.avatarUrl ?? null"
            :seed="auth.user?.id"
            :size="38"
            ring
          />
          <span
            class="absolute -right-0.5 -bottom-0.5 h-3 w-3 rounded-full border-2 border-rail"
            :class="connectionTone.color"
            :title="connectionTone.label"
          />
        </button>
      </div>
    </div>

    <!-- 账号信息小窗：Teleport 到 body，避免被布局的 overflow-hidden 裁切 -->
    <Teleport to="body">
      <div
        v-if="profileOpen"
        ref="popup"
        class="animate-rise-in fixed z-50 w-[176px] rounded-xl bg-surface p-3 shadow-[var(--shadow-soft)]"
        :style="popupStyle"
      >
        <div class="flex items-center gap-2.5">
          <Avatar
            :name="auth.user?.displayName ?? '我'"
            :src="auth.user?.avatarUrl ?? null"
            :seed="auth.user?.id"
            :size="34"
          />
          <div class="min-w-0">
            <p class="truncate text-[13px] font-medium text-text-strong">
              {{ auth.user?.displayName ?? '我' }}
            </p>
            <p class="truncate font-mono text-[11px] text-muted">{{ auth.user?.id }}</p>
          </div>
        </div>

        <!-- 快捷入口：头像搬到底部后，搜索与设置从这里进 -->
        <button
          type="button"
          class="mt-2 flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] text-text transition-colors hover:bg-surface-2"
          @click="openSearch"
        >
          <Icon name="search" :size="14" class="text-muted" />
          搜索
          <span class="ml-auto text-[11px] text-muted">Ctrl+K</span>
        </button>
        <button
          type="button"
          class="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] text-text transition-colors hover:bg-surface-2"
          @click="openSettings"
        >
          <Icon name="settings" :size="14" class="text-muted" />
          设置
        </button>
      </div>
    </Teleport>
  </nav>
</template>
