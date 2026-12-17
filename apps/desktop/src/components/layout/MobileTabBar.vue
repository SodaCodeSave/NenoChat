<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Icon from '@/components/ui/Icon.vue'
import Badge from '@/components/ui/Badge.vue'
import type { IconName } from '@/components/ui/icons'
import { useConversationsStore } from '@/stores/conversations'
import { useUiStore, type PrimaryNavKey } from '@/stores/ui'

const route = useRoute()
const router = useRouter()
const ui = useUiStore()
const conversations = useConversationsStore()

const BASE_TABS: Array<{
  key: 'messages' | 'contacts' | 'moments' | 'me'
  navKey: PrimaryNavKey | null
  icon: IconName
  label: string
  to: string
}> = [
  { key: 'messages', navKey: 'messages', icon: 'message', label: '消息', to: '/' },
  { key: 'contacts', navKey: 'contacts', icon: 'users', label: '通讯录', to: '/contacts' },
  { key: 'moments', navKey: 'moments', icon: 'compass', label: '动态', to: '/moments' },
  { key: 'me', navKey: null, icon: 'user', label: '我的', to: '/settings' },
]

/** 关闭扮演后只有「对话」与「我的」：通讯录与动态都属于角色玩法 */
const tabs = computed(() =>
  ui.roleplayEnabled ? BASE_TABS : [{ ...BASE_TABS[0], label: '对话' }, BASE_TABS[3]],
)

/** 我的（设置入口）固定显示，其余导航项跟随共用偏好；动态只在扮演开着时出现 */
const visibleTabs = computed(() =>
  tabs.value.filter((tab) => {
    if (tab.navKey === null) return true
    if (tab.navKey === 'moments' && !ui.roleplayEnabled) return false
    return ui.visibleNav.includes(tab.navKey)
  }),
)

const active = computed(() => {
  if (route.path.startsWith('/contacts')) return 'contacts'
  if (route.path.startsWith('/moments')) return 'moments'
  if (route.path.startsWith('/settings') || route.path.startsWith('/persona')) return 'me'
  return 'messages'
})

function go(tab: { key: string; to: string }): void {
  ui.mobileTab = tab.key as typeof ui.mobileTab
  void router.push(tab.to)
}

/* 选中指示条：按底栏等分宽度换算位置，只动 transform */
const indicatorReady = ref(false)
onMounted(() => {
  requestAnimationFrame(() => {
    indicatorReady.value = true
  })
})
const activeIndex = computed(() =>
  Math.max(0, visibleTabs.value.findIndex((tab) => tab.key === active.value)),
)
const indicatorStyle = computed(() => ({
  width: `${100 / Math.max(1, visibleTabs.value.length)}%`,
  transform: `translateX(${activeIndex.value * 100}%)`,
}))
/** 选中位高亮底：同一份宽度比例，略微内缩避免贴边 */
const pillStyle = computed(() => ({
  width: `${100 / Math.max(1, visibleTabs.value.length)}%`,
  transform: `translateX(${activeIndex.value * 100}%) scale(0.86)`,
}))
</script>

<template>
  <nav
    class="fixed inset-x-0 bottom-0 z-30 flex border-t border-line bg-surface/95 pb-[var(--safe-bottom)] backdrop-blur"
  >
    <span
      class="tab-indicator"
      :class="{ 'tab-indicator--static': !indicatorReady }"
      :style="indicatorStyle"
      aria-hidden="true"
    />
    <span
      class="tab-pill"
      :class="{ 'tab-pill--static': !indicatorReady }"
      :style="pillStyle"
      aria-hidden="true"
    />
    <button
      v-for="tab in visibleTabs"
      :key="tab.key"
      type="button"
      class="tab-btn relative flex h-[var(--mobile-tab-h)] flex-1 flex-col items-center justify-center transition-colors active:bg-surface-2"
      :class="[active === tab.key ? 'text-accent' : 'text-muted', ui.showNavLabels ? 'gap-0.5' : '']"
      :aria-label="tab.label"
      :aria-current="active === tab.key ? 'page' : undefined"
      @click="go(tab)"
    >
      <!-- 角标跟着图标走：隐藏文字后图标居中，固定偏移会飘 -->
      <span class="tab-icon relative grid place-items-center">
        <Icon
          :name="tab.icon"
          :size="ui.showNavLabels ? 21 : 23"
          :filled="active === tab.key"
        />
        <span
          v-if="tab.key === 'messages' && conversations.totalUnread > 0"
          class="absolute -top-1.5 -right-2.5"
        >
          <Badge :count="conversations.totalUnread" />
        </span>
      </span>
      <span v-if="ui.showNavLabels" class="tab-label text-[11px] leading-none">{{ tab.label }}</span>
    </button>
  </nav>
</template>
