<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useUiStore } from '@/stores/ui'
import { useConversationsStore } from '@/stores/conversations'
import { setAppBadge } from '@/platform/badge'
import NavRail from '@/components/layout/NavRail.vue'
import ConversationList from '@/components/layout/ConversationList.vue'
import MobileTabBar from '@/components/layout/MobileTabBar.vue'
import OfflineBanner from '@/components/layout/OfflineBanner.vue'
import SearchDialog from '@/components/layout/SearchDialog.vue'
import TitleBar from '@/components/layout/TitleBar.vue'

const ui = useUiStore()
const route = useRoute()
const router = useRouter()
const conversations = useConversationsStore()

// 未读总数同步到任务栏/底座角标；不支持的平台静默跳过
watch(
  () => conversations.totalUnread,
  (count) => {
    void setAppBadge(count)
  },
  { immediate: true },
)

const isConversation = computed(() => route.name === 'conversation')
/** 只有消息首页与具体会话属于聊天区，其它页面（设置、通讯录、动态）让内容占满宽度 */
const isChatArea = computed(() => route.name === 'home' || route.name === 'conversation')
/** 手机端：首页 = 会话列表全屏；进入会话/子页面后只显示内容区 */
const isMobileHome = computed(() => ui.isMobile && route.name === 'home')
const showList = computed(() =>
  ui.isMobile ? isMobileHome.value : isChatArea.value,
)
const showMain = computed(() => (ui.isMobile ? !isMobileHome.value : true))
/** 只在四个一级 Tab 页显示底栏，会话设置、角色设置等子页面保持沉浸 */
const tabVisible = computed(
  () =>
    ui.isMobile &&
    !isConversation.value &&
    route.name !== 'conversation-settings' &&
    route.name !== 'persona-editor' &&
    route.name !== 'persona-new',
)

/** Ctrl/Cmd+K 是聊天软件的通用搜索入口 */
function onKeydown(event: KeyboardEvent): void {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault()
    ui.commandOpen = !ui.commandOpen
    return
  }
  // Alt+↑/↓：在会话列表里上下跳一条，不用回到列表去点
  if (event.altKey && !event.ctrlKey && !event.metaKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
    const ordered = conversations.ordered
    if (ordered.length < 2) return
    event.preventDefault()
    const current =
      typeof route.params.conversationId === 'string' ? route.params.conversationId : ''
    const index = ordered.findIndex((item) => item.id === current)
    const step = event.key === 'ArrowDown' ? 1 : -1
    // 不在列表里（例如从设置页按快捷键）就从第一条开始，别做越界猜测
    const next = index < 0 ? 0 : (index + step + ordered.length) % ordered.length
    const target = ordered[next]
    if (target) void router.push(`/c/${target.id}`)
  }
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <div class="flex h-full w-full flex-col overflow-hidden bg-surface text-text">
    <TitleBar v-if="!ui.isMobile" :with-rail="true" />

    <div class="flex min-h-0 flex-1 flex-col overflow-hidden">
      <OfflineBanner />

      <div class="flex min-h-0 flex-1 overflow-hidden">
        <NavRail v-if="!ui.isMobile" />

        <ConversationList
          v-if="showList || !ui.isMobile"
          :mobile="ui.isMobile"
          :visible="showList"
        />

        <main
          v-if="showMain"
          class="relative flex min-w-0 flex-1 flex-col overflow-hidden transition-[padding-bottom] duration-200 ease-out"
          :class="tabVisible ? 'pb-[calc(var(--mobile-tab-h)+var(--safe-bottom))]' : ''"
        >
          <slot />
        </main>

        <Transition name="tabbar-drop">
          <MobileTabBar v-if="tabVisible" />
        </Transition>

        <SearchDialog />
      </div>
    </div>
  </div>
</template>
