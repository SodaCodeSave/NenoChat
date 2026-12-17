<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import Icon from '@/components/ui/Icon.vue'
import IconButton from '@/components/ui/IconButton.vue'
import Badge from '@/components/ui/Badge.vue'
import Skeleton from '@/components/ui/Skeleton.vue'
import ConfirmDialog from '@/components/ui/form/ConfirmDialog.vue'
import ConversationItem from './ConversationItem.vue'
import {
  RESIZE_COLLAPSE_THRESHOLD,
  RESIZE_EXPAND_THRESHOLD,
  resolveDraggedWidth,
} from './conversation-list-width'
import { aiApi } from '@/api/ai'
import { useConversationsStore } from '@/stores/conversations'
import { useMessagesStore } from '@/stores/messages'
import { useUiStore, type ConversationFilter } from '@/stores/ui'
import { useConversationTitle } from '@/composables/conversation'
import { conversationApi, type ConversationSummary } from '@/api/endpoints'
import { copyToClipboard } from '@/api/error-display'
import { useFlipReorder } from '@/composables/flip'

const router = useRouter()
const conversations = useConversationsStore()
const messages = useMessagesStore()
const ui = useUiStore()
const titleOf = useConversationTitle()

/** 分组标题上的未读汇总，入口角标之外再给一层细分 */
function unreadOf(items: Array<{ unreadCount?: number | null }>): number {
  return items.reduce((sum, item) => sum + (item.unreadCount ?? 0), 0)
}

const props = defineProps<{ mobile?: boolean; visible?: boolean }>()
/** 非聊天页不去卸载组件，只把列宽压到 0，路由切换与手动收起共用同一段滑动过渡 */
const hiddenByRoute = computed(() => props.visible === false && !props.mobile)
const hidden = computed(() => !props.mobile && (hiddenByRoute.value || ui.conversationListHidden))
const slidOut = computed(() => !props.mobile && (hiddenByRoute.value || ui.conversationListWidth === 0))
const listWidth = computed(() => {
  if (props.mobile) return undefined
  if (hiddenByRoute.value) return { width: '0px' }
  return { width: `${ui.conversationListWidth}px` }
})
const isResizing = ref(false)

/** 列表筛选：全部 / 只看未读，跟着本机记忆 */
const filterOptions: { value: ConversationFilter; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'unread', label: '未读' },
]

const keyword = ref('')
/** 桌面端筛选高亮底：按当前选中按钮矩形滑动 */
const filterBarEl = ref<HTMLElement | null>(null)
const filterReady = ref(false)
const filterThumb = ref({ left: 0, top: 0, width: 0, height: 0 })
let filterObserver: ResizeObserver | null = null

const filterThumbStyle = computed(() => ({
  width: `${filterThumb.value.width}px`,
  height: `${filterThumb.value.height}px`,
  transform: `translate(${filterThumb.value.left}px, ${filterThumb.value.top}px)`,
}))

function measureFilter(): void {
  const active = filterBarEl.value?.querySelector<HTMLElement>('[aria-selected="true"]')
  if (!active) return
  filterThumb.value = {
    left: active.offsetLeft,
    top: active.offsetTop,
    width: active.offsetWidth,
    height: active.offsetHeight,
  }
}

/** 列表滚动容器：重排时按它量每行的旧位置 */
const scrollerEl = ref<HTMLElement | null>(null)
const menu = ref<{ id: string; x: number; y: number } | null>(null)
const pendingDelete = ref<ConversationSummary | null>(null)
const deleting = ref(false)
const deleteOpen = computed({
  get: () => pendingDelete.value !== null,
  set: (value: boolean) => {
    if (!value) pendingDelete.value = null
  },
})
/** 长按弹出面板后，抬手产生的合成 click 不能立刻把面板关掉 */
let menuOpenedAt = 0
/** 手机端底部面板收起动画：先滑下去再卸载 */
const menuClosing = ref(false)
let menuCloseTimer = 0

function dismissMenu(): void {
  if (!menu.value || menuClosing.value) return
  menuClosing.value = true
  window.clearTimeout(menuCloseTimer)
  menuCloseTimer = window.setTimeout(() => {
    menu.value = null
    menuClosing.value = false
  }, 160)
}

const filtered = computed(() => {
  const q = keyword.value.trim().toLowerCase()
  const unreadOnly = ui.conversationFilter === 'unread'
  return conversations.ordered.filter((c) => {
    // 只看未读时先过一遍未读，再按关键词收窄，两段条件互不干扰
    if (unreadOnly && !(c.unreadCount ?? 0)) return false
    if (!q) return true
    return titleOf(c).toLowerCase().includes(q)
  })
})

/** 全部未读数：筛选条上的角标，0 时不显示 */
const unreadTotal = computed(() => unreadOf(conversations.ordered))

watch(
  () => [ui.conversationFilter, unreadTotal.value, ui.conversationListWidth] as const,
  async () => {
    await nextTick()
    measureFilter()
  },
  { immediate: true },
)

const pinnedAi = computed(() => filtered.value.filter((c) => c.type === 'ai' && c.pinnedAt))
const aiRest = computed(() => filtered.value.filter((c) => c.type === 'ai' && !c.pinnedAt))
const groups = computed(() => filtered.value.filter((c) => c.type === 'group'))
const directs = computed(() => filtered.value.filter((c) => c.type === 'direct'))

/**
 * 列表分组：顺序固定为置顶 → AI → 群聊 → 私聊，空组不渲染。
 * 折叠状态按 key 记在偏好里，换设备前先跟着本机走（分组习惯是设备级的）。
 */
const listSections = computed(() =>
  [
    { key: 'pinned', label: '置顶', items: pinnedAi.value },
    { key: 'ai', label: ui.roleplayEnabled ? 'AI 角色' : '最近对话', items: aiRest.value },
    { key: 'groups', label: '群聊', items: groups.value },
    { key: 'directs', label: '私聊', items: directs.value },
  ].filter((section) => section.items.length > 0),
)

/** 当前渲染的会话 id 顺序：顺序或成员变化时触发重排过渡 */
const listedIds = computed(() =>
  listSections.value.flatMap((section) => section.items.map((item) => item.id)),
)
useFlipReorder(scrollerEl, () => listedIds.value)

const menuTarget = computed(() => (menu.value ? conversations.byId.get(menu.value.id) : null))
/** Agent 模式下每条助手对话都可以删；角色扮演模式保持原样，只允许删真人私聊 */
const canDeleteTarget = computed(() => {
  const target = menuTarget.value
  if (!target) return false
  return target.type === 'direct' || (target.type === 'ai' && !ui.roleplayEnabled)
})

/** 空列表文案：区分「搜不到」「没有未读」与「真的一条都没有」 */
const emptyText = computed(() => {
  if (keyword.value.trim()) return '没有匹配的会话'
  if (ui.conversationFilter === 'unread') return '没有未读会话'
  return ui.roleplayEnabled ? '还没有会话，创建 AI 角色开始聊天吧' : '还没有会话，点上面的「新对话」开始'
})

function open(id: string): void {
  void router.push(`/c/${id}`)
  ui.drawerOpen = false
}

function openMenu(payload: { id: string; x: number; y: number }): void {
  window.clearTimeout(menuCloseTimer)
  menuClosing.value = false
  menuOpenedAt = Date.now()
  menu.value = payload
}

function closeMenu(): void {
  if (Date.now() - menuOpenedAt < 350) return
  dismissMenu()
}

async function handlePin(): Promise<void> {
  const target = menuTarget.value
  if (!target) return
  await conversations.pin(target.id, !target.pinnedAt)
  dismissMenu()
}

async function handleMarkRead(): Promise<void> {
  const target = menuTarget.value
  if (!target) return
  const last = messages.lastMessageOf(target.id)
  await conversations.markRead(target.id, last?.seq ?? 0)
  dismissMenu()
}

function copyName(): void {
  const target = menuTarget.value
  if (!target) return
  void copyToClipboard(titleOf(target))
  dismissMenu()
}

function askDeleteDirect(): void {
  const target = menuTarget.value
  if (!target || !canDeleteTarget.value) return
  pendingDelete.value = target
  dismissMenu()
}

async function confirmDeleteDirect(): Promise<void> {
  const target = pendingDelete.value
  if (!target || deleting.value) return
  deleting.value = true
  try {
    await conversationApi.deleteForMe(target.id)
    await conversations.removeForever(target.id)
    await messages.removeConversation(target.id)
    pendingDelete.value = null
  } finally {
    deleting.value = false
  }
}

function createPersona(): void {
  void router.push('/persona/new')
}

/**
 * Agent 模式下的「新对话」：直接开一条空会话并进去。
 * 服务端会复用还没说过话的那条，连点几次不会堆出一串空行。
 */
const creatingChat = ref(false)
async function createChat(): Promise<void> {
  if (creatingChat.value) return
  creatingChat.value = true
  try {
    const result = await aiApi.openConversation({ fresh: true })
    await conversations.refresh()
    open(result.conversation.id)
  } catch {
    /* 没配模型时服务端会拒绝，用户去设置里补 */
  } finally {
    creatingChat.value = false
  }
}

let resizeStartX = 0
let resizeStartWidth = 0
let latestRawWidth = 0
let resizePointerId: number | null = null
let previousUserSelect = ''
const collapsed = computed(
  () =>
    !props.mobile &&
    (ui.conversationListCollapsed ||
      (isResizing.value && ui.conversationListWidth > 0 && ui.conversationListWidth < RESIZE_COLLAPSE_THRESHOLD)),
)

/* 会话列表选中高亮：整块跟着激活项滑动，和侧栏导航同款 */
const listEl = ref<HTMLElement | null>(null)
const activeIndicator = reactive({ visible: false, ready: false, x: 0, y: 0, w: 0, h: 0 })
let listObserver: ResizeObserver | null = null

const activeIndicatorClass = computed(() =>
  ui.conversationActiveStyle === 'accent' ? 'bg-accent' : 'bg-selected',
)
const activeIndicatorStyle = computed(() => ({
  width: `${activeIndicator.w}px`,
  height: `${activeIndicator.h}px`,
  transform: `translate3d(${activeIndicator.x}px, ${activeIndicator.y}px, 0)`,
}))
const foldedKey = computed(() =>
  ['pinned', 'ai', 'groups', 'directs']
    .map((key) => (ui.isListSectionCollapsed(key) ? '1' : '0'))
    .join(''),
)

function measureActiveIndicator(): void {
  // 手机端列表只在主页出现，进来时没有正在查看的会话，不显示选中遮罩
  if (props.mobile) {
    activeIndicator.visible = false
    return
  }
  const container = listEl.value
  const active = container?.querySelector<HTMLElement>('[aria-current="true"]')
  if (!container || !active) {
    activeIndicator.visible = false
    return
  }
  // 用 offset 而不是 getBoundingClientRect：重排 FLIP 动画期间的 transform 不该影响落点
  if (active.offsetWidth === 0 || active.offsetHeight === 0) {
    activeIndicator.visible = false
    return
  }
  activeIndicator.x = active.offsetLeft
  activeIndicator.y = active.offsetTop
  activeIndicator.w = active.offsetWidth
  activeIndicator.h = active.offsetHeight
  activeIndicator.visible = true
}

watch(
  () =>
    [
      conversations.activeId,
      listedIds.value.join(','),
      keyword.value,
      foldedKey.value,
      collapsed.value,
    ] as const,
  async () => {
    await nextTick()
    measureActiveIndicator()
  },
)

function onResizeMove(event: PointerEvent): void {
  if (event.pointerId !== resizePointerId) return
  const rawWidth = resizeStartWidth + event.clientX - resizeStartX
  latestRawWidth = rawWidth
  // Change modes as soon as the pointer crosses a threshold, without a width
  // transition fighting the pointer. Text and header content still animate.
  ui.setConversationListWidth(rawWidth, false)
}

function finishResize(event?: PointerEvent): void {
  if (resizePointerId === null) return
  if (event && event.pointerId !== resizePointerId) return
  if (event) latestRawWidth = resizeStartWidth + event.clientX - resizeStartX
  const finalWidth = resolveDraggedWidth(latestRawWidth, resizeStartWidth)
  window.removeEventListener('pointermove', onResizeMove)
  window.removeEventListener('pointerup', finishResize)
  window.removeEventListener('pointercancel', finishResize)
  document.body.style.userSelect = previousUserSelect
  resizePointerId = null
  isResizing.value = false
  // Let the browser apply the transition after drag tracking is disabled.
  requestAnimationFrame(() => ui.setConversationListWidth(finalWidth))
}

function startResize(event: PointerEvent): void {
  if (props.mobile || event.button !== 0) return
  event.preventDefault()
  resizeStartX = event.clientX
  resizeStartWidth = ui.conversationListWidth
  latestRawWidth = ui.conversationListWidth
  resizePointerId = event.pointerId
  isResizing.value = true
  previousUserSelect = document.body.style.userSelect
  document.body.style.userSelect = 'none'
  window.addEventListener('pointermove', onResizeMove)
  window.addEventListener('pointerup', finishResize)
  window.addEventListener('pointercancel', finishResize)
}

function resizeWithKeyboard(delta: -1 | 1): void {
  const currentWidth = ui.conversationListWidth
  if (currentWidth === 0) return
  if (currentWidth < RESIZE_COLLAPSE_THRESHOLD) {
    ui.setConversationListWidth(delta < 0 ? 0 : RESIZE_EXPAND_THRESHOLD)
    return
  }
  ui.setConversationListWidth(resolveDraggedWidth(currentWidth + delta * 16, currentWidth))
}

/** 点到菜单外或页面滚动时收起右键 / 长按菜单 */
function close(): void {
  if (menu.value) closeMenu()
}

onMounted(() => {
  window.addEventListener('click', close)
  window.addEventListener('scroll', close, true)
  requestAnimationFrame(() => {
    measureActiveIndicator()
    activeIndicator.ready = true
    measureFilter()
    filterReady.value = true
  })
  if (typeof ResizeObserver !== 'undefined') {
    if (filterBarEl.value) {
      filterObserver = new ResizeObserver(() => measureFilter())
      filterObserver.observe(filterBarEl.value)
    }
    if (listEl.value) {
      listObserver = new ResizeObserver(() => measureActiveIndicator())
      listObserver.observe(listEl.value)
    }
  }
})

// 组件被 MainLayout 条件挂载，监听不摘会随每次挂载泄漏一对
onBeforeUnmount(() => {
  window.removeEventListener('click', close)
  window.removeEventListener('scroll', close, true)
  window.clearTimeout(menuCloseTimer)
  filterObserver?.disconnect()
  filterObserver = null
  listObserver?.disconnect()
  listObserver = null
  finishResize()
})
</script>

<template>
  <aside
    class="relative flex min-w-0 shrink-0 flex-col overflow-hidden bg-surface-2"
    :class="[
      props.mobile ? 'w-full flex-1' : !hiddenByRoute && ui.conversationListWidth > 0 ? 'border-r border-line' : '',
      isResizing ? 'transition-none' : 'transition-[width] duration-[350ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none',
    ]"
    :style="listWidth"
    :aria-hidden="hidden"
    :inert="hidden"
  >
    <div
      class="sidebar-slide flex min-h-0 flex-1 flex-col"
      :class="slidOut ? '-translate-x-8 opacity-0' : 'translate-x-0 opacity-100'"
      :aria-hidden="slidOut"
      :inert="slidOut"
    >
    <!-- 手机端：标题 + 全宽搜索，单栏列表铺满屏幕 -->
    <header
      v-if="props.mobile"
      class="shrink-0 px-4 pb-2 pt-[calc(0.75rem+var(--safe-top))]"
    >
      <div class="mb-2 flex items-center justify-between">
        <h1 class="text-[21px] font-semibold text-text-strong">
          {{ ui.roleplayEnabled ? '消息' : '对话' }}
        </h1>
        <div class="flex items-center gap-1">
          <IconButton icon="search" label="全局搜索" :size="19" @click="ui.commandOpen = true" />
          <IconButton
            v-if="ui.roleplayEnabled"
            icon="plus"
            label="创建 AI 角色"
            :size="20"
            @click="createPersona"
          />
        </div>
      </div>
      <button
        v-if="!ui.roleplayEnabled"
        type="button"
        class="mb-2 flex h-10 w-full items-center justify-center gap-1.5 rounded-xl bg-accent text-[14px] font-medium text-accent-text active:opacity-90 disabled:opacity-50"
        :disabled="creatingChat"
        @click="createChat"
      >
        <Icon name="plus" :size="16" />
        新对话
      </button>
      <div class="relative">
        <span class="absolute top-1/2 left-2.5 -translate-y-1/2 text-muted">
          <Icon name="search" :size="16" />
        </span>
        <input
          v-model="keyword"
          type="search"
          placeholder="搜索会话"
          class="field-shell h-10 w-full rounded-xl pl-9 pr-2 text-[14px] outline-none placeholder:text-muted"
        />
      </div>

      <div class="mt-2 flex items-center gap-1" role="tablist" aria-label="会话筛选">
        <button
          v-for="option in filterOptions"
          :key="option.value"
          type="button"
          role="tab"
          :aria-selected="ui.conversationFilter === option.value"
          class="flex h-7 items-center gap-1 rounded-full px-3 text-[12.5px] transition-colors"
          :class="
            ui.conversationFilter === option.value
              ? 'bg-accent text-accent-text'
              : 'bg-surface-3 text-muted active:bg-surface-2'
          "
          @click="ui.setConversationFilter(option.value)"
        >
          {{ option.label }}
          <span
            v-if="option.value === 'unread' && unreadTotal > 0"
            class="rounded-full px-1 text-[10px] leading-4"
            :class="ui.conversationFilter === 'unread' ? 'bg-accent-text/20' : 'bg-accent text-accent-text'"
          >
            {{ unreadTotal > 99 ? '99+' : unreadTotal }}
          </span>
        </button>
      </div>
    </header>

    <!-- 桌面端：搜索栏与新建 -->
    <header
      v-else
      class="relative w-full min-w-0 shrink-0 overflow-hidden"
      :class="[
        collapsed ? 'max-h-12' : 'max-h-40',
        'transition-[max-height] duration-[350ms] ease-in-out motion-reduce:transition-none',
      ]"
    >
      <div
        class="w-full min-w-0 px-3 pt-3 pb-2"
        :class="[
          collapsed ? 'pointer-events-none -translate-x-2 opacity-0' : 'translate-x-0 opacity-100',
          'transition-[opacity,transform] duration-[350ms] ease-in-out motion-reduce:transition-none',
        ]"
        :aria-hidden="collapsed"
        :inert="collapsed"
      >
        <div class="flex items-center gap-1.5">
          <div class="relative min-w-0 flex-1">
            <span class="absolute top-1/2 left-2.5 -translate-y-1/2 text-muted">
              <Icon name="search" :size="15" />
            </span>
            <input
              v-model="keyword"
              type="search"
              placeholder="搜索会话"
              class="field-shell h-8 w-full rounded-lg pl-8 pr-2 text-[13px] outline-none placeholder:text-muted"
            />
          </div>
          <IconButton icon="search" label="全局搜索（Ctrl+K）" :size="17" @click="ui.commandOpen = true" />
          <IconButton
            v-if="ui.roleplayEnabled"
            icon="plus"
            label="创建 AI 角色"
            :size="18"
            @click="createPersona"
          />
        </div>
        <button
          v-if="!ui.roleplayEnabled"
          type="button"
          class="mt-2 flex h-8 w-full items-center justify-center gap-1.5 rounded-lg bg-accent text-[12.5px] font-medium text-accent-text transition-opacity hover:opacity-90 disabled:opacity-50"
          :disabled="creatingChat"
          @click="createChat"
        >
          <Icon name="plus" :size="14" />
          新对话
        </button>

        <div ref="filterBarEl" class="relative mt-1.5 flex items-center gap-0.5 rounded-lg bg-surface p-0.5" role="tablist" aria-label="会话筛选">
          <span
            class="filter-thumb"
            :class="{ 'filter-thumb--static': !filterReady }"
            :style="filterThumbStyle"
            aria-hidden="true"
          />
          <button
            v-for="option in filterOptions"
            :key="option.value"
            type="button"
            role="tab"
            :aria-selected="ui.conversationFilter === option.value"
            class="press relative z-10 flex h-6 flex-1 items-center justify-center gap-1 rounded-md whitespace-nowrap text-[11.5px] transition-colors"
            :class="
              ui.conversationFilter === option.value
                ? 'font-medium text-text-strong'
                : 'text-muted hover:text-text'
            "
            @click="ui.setConversationFilter(option.value)"
          >
            {{ option.label }}
            <span
              v-if="option.value === 'unread' && unreadTotal > 0"
              class="rounded-full bg-accent px-1 text-[10px] leading-4 text-accent-text"
            >
              {{ unreadTotal > 99 ? '99+' : unreadTotal }}
            </span>
          </button>
        </div>
      </div>

      <div
        class="absolute top-0 left-0 flex h-12 w-[72px] items-center justify-center"
        :class="[
          collapsed ? 'translate-x-0 opacity-100' : 'pointer-events-none -translate-x-2 opacity-0',
          'transition-[opacity,transform] duration-[350ms] ease-in-out motion-reduce:transition-none',
        ]"
        :aria-hidden="!collapsed"
        :inert="!collapsed"
      >
        <IconButton icon="search" label="全局搜索（Ctrl+K）" :size="17" @click="ui.commandOpen = true" />
      </div>
    </header>

    <div
      v-if="!props.mobile && !hidden"
      role="separator"
      tabindex="0"
      aria-orientation="vertical"
      aria-label="调整会话列表宽度"
      :aria-valuenow="ui.conversationListWidth"
      aria-valuemin="0"
      aria-valuemax="360"
      class="group absolute top-0 right-0 z-10 h-full w-1.5 touch-none cursor-col-resize focus-visible:outline-none"
      @pointerdown="startResize"
      @keydown.left.prevent="resizeWithKeyboard(-1)"
      @keydown.right.prevent="resizeWithKeyboard(1)"
    >
      <span class="absolute top-0 right-0 h-full w-px bg-line transition-colors group-hover:bg-accent group-focus-visible:bg-accent" />
    </div>

    <div
      ref="scrollerEl"
      class="scroll-area flex-1 overflow-x-hidden pb-3"
      :class="props.mobile ? 'px-2 pb-[calc(var(--mobile-tab-h)+var(--safe-bottom)+0.75rem)]' : 'px-2'"
    >
      <div ref="listEl" class="relative">
      <span
        v-if="activeIndicator.visible"
        class="conv-indicator"
        :class="[activeIndicatorClass, { 'conv-indicator--static': !activeIndicator.ready }]"
        :style="activeIndicatorStyle"
        aria-hidden="true"
      />
      <!-- 首次加载：先用骨架屏占位，数据到了直接替换，避免整列空白 -->
      <div
        v-if="conversations.loading && conversations.ordered.length === 0"
        class="space-y-1 px-1 pt-2"
        aria-hidden="true"
      >
        <div v-for="index in 6" :key="index" class="flex items-center justify-center gap-2.5 px-1.5 py-2">
          <Skeleton circle width="40px" height="40px" />
          <div v-if="!collapsed" class="min-w-0 flex-1 space-y-1.5">
            <Skeleton :width="`${46 + (index % 3) * 12}%`" height="11px" />
            <Skeleton :width="`${68 - (index % 4) * 9}%`" height="10px" />
          </div>
        </div>
      </div>

      <section v-for="section in listSections" :key="section.key" class="mb-1">
        <button
          v-if="!collapsed"
          type="button"
          class="flex w-full items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium tracking-wide text-muted transition-colors hover:text-text"
          :aria-expanded="!ui.isListSectionCollapsed(section.key)"
          @click="ui.toggleListSection(section.key)"
        >
          <Icon
            name="chevronRight"
            :size="10"
            class="shrink-0 transition-transform"
            :class="ui.isListSectionCollapsed(section.key) ? '' : 'rotate-90'"
          />
          {{ section.label }}
          <span v-if="unreadOf(section.items) > 0" class="ml-auto">
            <Badge :count="unreadOf(section.items)" tone="muted" />
          </span>
        </button>
        <!-- 分组折叠：grid 行高 0fr → 1fr 过渡，不靠 JS 量高度 -->
        <div
          class="grid transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none"
          :class="collapsed || !ui.isListSectionCollapsed(section.key) ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'"
        >
          <div class="min-h-0 overflow-hidden">
            <ConversationItem
              v-for="item in section.items"
              :key="item.id"
              :data-flip-id="item.id"
              :conversation="item"
              :active="!props.mobile && item.id === conversations.activeId"
              :collapsed="collapsed"
              @select="open"
              @context="openMenu"
            />
          </div>
        </div>
      </section>

      <div v-if="filtered.length === 0" class="mt-5 flex flex-col items-center gap-2 px-2 text-center text-muted">
        <Icon name="message" :size="20" class="opacity-40" :title="emptyText" />
        <p v-if="!collapsed" class="text-[13px]">{{ emptyText }}</p>
      </div>
      </div>
    </div>
    </div>

    <!-- 右键 / 长按菜单 -->
    <Teleport to="body">
      <template v-if="menu">
        <!-- 手机端：底部操作面板，比坐标浮层更好点 -->
        <div
          v-if="ui.isMobile"
          class="fixed inset-0 z-50 bg-[var(--scrim)] transition-opacity duration-150"
          :class="menuClosing ? 'pointer-events-none opacity-0' : 'animate-fade-in'"
          @click="closeMenu"
        >
          <div
            class="absolute inset-x-0 bottom-0 overflow-hidden rounded-t-2xl border-t border-line bg-surface pb-[var(--safe-bottom)] transition-transform duration-150"
            :class="menuClosing ? 'pointer-events-none translate-y-full' : 'animate-sheet-up'"
            @click.stop
          >
            <p class="truncate border-b border-line px-4 py-3 text-center text-[12px] text-muted">
              {{ menuTarget ? titleOf(menuTarget) : '' }}
            </p>
            <button
              type="button"
              class="press sheet-item flex w-full items-center gap-3 px-4 py-3.5 text-left text-[15px] text-text active:bg-surface-2"
              :style="{ '--sheet-i': 0 }"
              @click="handlePin"
            >
              <Icon name="pin" :size="17" />
              {{ menuTarget?.pinnedAt ? '取消置顶' : '置顶会话' }}
            </button>
            <button
              type="button"
              class="press sheet-item flex w-full items-center gap-3 px-4 py-3.5 text-left text-[15px] text-text active:bg-surface-2"
              :style="{ '--sheet-i': 1 }"
              @click="copyName"
            >
              <Icon name="copy" :size="17" />
              复制会话名称
            </button>
            <button
              type="button"
              class="press sheet-item flex w-full items-center gap-3 px-4 py-3.5 text-left text-[15px] text-text active:bg-surface-2"
              :style="{ '--sheet-i': 2 }"
              @click="handleMarkRead"
            >
              <Icon name="check" :size="17" />
              标为已读
            </button>
            <button
              v-if="canDeleteTarget"
              type="button"
              class="press sheet-item flex w-full items-center gap-3 px-4 py-3.5 text-left text-[15px] text-danger active:bg-surface-2"
              :style="{ '--sheet-i': 3 }"
              @click="askDeleteDirect"
            >
              <Icon name="trash" :size="17" />
              删除对话
            </button>
            <button
              type="button"
              class="press sheet-item w-full border-t border-line py-3.5 text-[15px] text-muted active:bg-surface-2"
              :style="{ '--sheet-i': 4 }"
              @click="dismissMenu"
            >
              取消
            </button>
          </div>
        </div>

        <div
          v-else
          class="pop-in fixed z-50 min-w-[168px] origin-top-left overflow-hidden rounded-xl border border-line bg-surface py-1 shadow-[var(--shadow-soft)]"
          :style="{ left: `${menu.x}px`, top: `${menu.y}px` }"
          @click.stop
        >
          <button
            type="button"
            class="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13px] hover:bg-surface-2"
            @click="handlePin"
          >
            <Icon name="pin" :size="14" />
            {{ menuTarget?.pinnedAt ? '取消置顶' : '置顶会话' }}
          </button>
          <button
            type="button"
            class="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13px] hover:bg-surface-2"
            @click="copyName"
          >
            <Icon name="copy" :size="14" />
            复制会话名称
          </button>
          <button
            type="button"
            class="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13px] hover:bg-surface-2"
            @click="handleMarkRead"
          >
            <Icon name="check" :size="14" />
            标为已读
          </button>
          <button
            v-if="canDeleteTarget"
            type="button"
            class="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13px] text-danger hover:bg-surface-2"
            @click="askDeleteDirect"
          >
            <Icon name="trash" :size="14" />
            删除对话
          </button>
        </div>
      </template>
    </Teleport>

    <ConfirmDialog
      v-model:open="deleteOpen"
      title="删除这个对话？"
      description="只会从你的会话列表移除并清除本地聊天记录，对方的历史不受影响。"
      confirm-text="删除对话"
      :loading="deleting"
      @confirm="confirmDeleteDirect"
    />
  </aside>
</template>
