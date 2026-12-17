<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import ErrorText from '@/components/ui/ErrorText.vue'
import Icon from '@/components/ui/Icon.vue'
import NewChatDialog from '@/components/layout/NewChatDialog.vue'
import { aiApi } from '@/api/ai'
import { useAuthStore } from '@/stores/auth'
import { useContactsStore } from '@/stores/contacts'
import { useConversationsStore } from '@/stores/conversations'
import { useServersStore } from '@/stores/servers'
import { useSyncStore } from '@/stores/sync'
import { useUiStore } from '@/stores/ui'

const router = useRouter()
const auth = useAuthStore()
const servers = useServersStore()
const conversations = useConversationsStore()
const contacts = useContactsStore()
const sync = useSyncStore()
const ui = useUiStore()

const dialogOpen = ref(false)
const opening = ref(false)
const openError = ref<unknown>(null)
const noContacts = computed(() => !contacts.loading && contacts.friends.length === 0)

/** 开一条新对话；服务端会复用还没说过话的那条，连点不会堆空会话 */
async function openNewChat(): Promise<void> {
  if (opening.value) return
  opening.value = true
  openError.value = null
  try {
    const result = await aiApi.openConversation({ fresh: true })
    await conversations.refresh()
    open(result.conversation.id)
  } catch (e) {
    // 没配模型/服务商时服务端会拒绝：把原因露出来，别让按钮点了没反应
    openError.value = e instanceof Error ? e : '无法打开新对话'
  } finally {
    opening.value = false
  }
}

const greeting = computed(() => {
  const hour = new Date().getHours()
  if (hour < 6) return '夜深了'
  if (hour < 12) return '早上好'
  if (hour < 18) return '下午好'
  return '晚上好'
})

const statusText = computed(() => {
  switch (sync.status) {
    case 'live':
      return '实时连接正常'
    case 'catching-up':
      return '正在补齐离线消息…'
    case 'connecting':
      return '正在建立连接…'
    case 'offline':
      return '当前离线，消息会在恢复后自动同步'
    default:
      return '尚未建立实时连接'
  }
})

function open(id: string): void {
  void router.push(`/c/${id}`)
}
</script>

<template>
  <div class="flex h-full flex-col">
    <header
      class="flex h-14 shrink-0 items-center gap-2 border-b border-line px-4"
      data-tauri-drag-region
    >
      <h1 class="text-[14px] font-semibold text-text-strong">
        {{ ui.roleplayEnabled ? '消息' : '对话' }}
      </h1>
      <span class="rounded bg-surface-2 px-1.5 py-0.5 text-[11px] text-muted">
        {{ servers.current?.name ?? '未连接' }}
      </span>
    </header>

    <div class="scroll-area flex-1 px-6 py-10">
      <div class="enter-rise mx-auto max-w-md text-center">
        <div
          class="mx-auto mb-4 grid h-16 w-16 place-items-center rounded-2xl bg-accent-soft text-accent"
        >
          <Icon name="message" :size="30" />
        </div>
        <h2 class="text-[18px] font-semibold text-text-strong">
          {{ greeting }}，{{ auth.user?.displayName ?? '朋友' }}
        </h2>
        <p class="mt-1 text-[13px] text-muted">{{ statusText }}</p>

        <div class="mt-6 grid gap-2" :class="ui.roleplayEnabled ? 'grid-cols-2' : 'grid-cols-1'">
          <button
            type="button"
            class="press stagger-rise flex flex-col items-start gap-1 rounded-xl bg-surface-2 p-3 text-left transition-colors hover:bg-surface-3"
            :style="{ '--i': 1 }"
            @click="dialogOpen = true"
          >
            <Icon name="plus" :size="16" class="text-accent" />
            <span class="text-[13px] font-medium text-text-strong">发起会话</span>
            <span class="text-[12px] text-muted">私聊或创建群聊</span>
          </button>
          <button
            v-if="ui.roleplayEnabled"
            type="button"
            class="press stagger-rise flex flex-col items-start gap-1 rounded-xl bg-surface-2 p-3 text-left transition-colors hover:bg-surface-3"
            :style="{ '--i': 2 }"
            @click="router.push('/contacts')"
          >
            <Icon name="users" :size="16" class="text-accent" />
            <span class="text-[13px] font-medium text-text-strong">通讯录</span>
            <span class="text-[12px] text-muted">搜索并添加好友</span>
          </button>
        </div>

        <!-- 关闭扮演后助手是唯一的 AI 入口，不管有没有好友都常显 -->
        <div v-if="!ui.roleplayEnabled" class="enter-rise mt-6 rounded-xl bg-surface-2 p-5 text-left">
          <div class="flex items-center gap-2">
            <Icon name="sparkles" :size="18" class="text-accent" />
            <p class="text-[13.5px] font-medium text-text-strong">新对话</p>
          </div>
          <p class="mt-1.5 text-[12px] text-muted">
            直接聊就行。每条对话有自己的上下文，记住的事则跟着你走，不分开
          </p>
          <button
            type="button"
            class="press mt-3 flex items-center gap-1 rounded-lg bg-accent px-3 py-1.5 text-[12px] font-medium text-accent-text hover:opacity-90 disabled:opacity-50"
            :disabled="opening"
            @click="openNewChat"
          >
            <Icon name="plus" :size="13" />
            {{ opening ? '正在打开…' : '开始新对话' }}
          </button>
          <p v-if="openError" class="mt-2 text-[12px] text-danger"><ErrorText :error="openError" /></p>
        </div>

        <div v-else-if="noContacts" class="enter-rise mt-6 rounded-xl bg-surface-2 p-5 text-left">
          <div class="flex items-center gap-2">
            <Icon name="sparkles" :size="18" class="text-accent" />
            <p class="text-[13.5px] font-medium text-text-strong">还没有联系人</p>
          </div>
          <p class="mt-1.5 text-[12px] text-muted">创建 AI 角色，立刻开始一段对话</p>
          <button
            type="button"
            class="press mt-3 flex items-center gap-1 rounded-lg bg-accent px-3 py-1.5 text-[12px] font-medium text-accent-text hover:opacity-90"
            @click="router.push('/persona/new')"
          >
            <Icon name="plus" :size="13" />
            创建 AI 角色
          </button>
        </div>

        <div v-if="conversations.ordered.length > 0" class="mt-6 text-left">
          <p class="mb-2 text-[11px] font-medium tracking-wide text-muted">最近会话</p>
          <button
            v-for="(item, index) in conversations.ordered.slice(0, 6)"
            :key="item.id"
            type="button"
            class="press stagger-rise mb-1 flex w-full items-center gap-2 rounded-lg bg-surface-2 px-3 py-2 text-left hover:bg-surface-3"
            :style="{ '--i': index + 2 }"
            @click="open(item.id)"
          >
            <Icon
              :name="item.type === 'ai' ? 'sparkles' : item.type === 'group' ? 'users' : 'message'"
              :size="14"
              class="text-muted"
            />
            <span class="min-w-0 flex-1 truncate text-[13px] text-text">
              {{ item.name ?? item.partnerName ?? '未命名会话' }}
            </span>
            <span v-if="(item.unreadCount ?? 0) > 0" class="text-[11px] text-accent">
              {{ item.unreadCount }}
            </span>
          </button>
        </div>

        <button
          type="button"
          class="press mt-6 text-[12px] text-muted underline-offset-2 hover:text-accent hover:underline"
          @click="router.push('/settings')"
        >
          打开设置
        </button>
      </div>
    </div>

    <NewChatDialog v-if="dialogOpen" @close="dialogOpen = false" @created="open" />
  </div>
</template>
