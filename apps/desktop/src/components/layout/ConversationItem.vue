<script setup lang="ts">
import { computed } from 'vue'
import Avatar from '@/components/ui/Avatar.vue'
import Badge from '@/components/ui/Badge.vue'
import Icon from '@/components/ui/Icon.vue'
import type { ConversationSummary } from '@/api/endpoints'
import {
  conversationAvatar,
  conversationSeed,
  formatListTime,
  useConversationTitle,
  messagePreview,
  messagePreviewFromSummary,
} from '@/composables/conversation'
import { hasDraft, makeDraftKey } from '@/composables/drafts'
import { useAuthStore } from '@/stores/auth'
import { useLongPress } from '@/composables/use-long-press'
import { useMessagesStore } from '@/stores/messages'
import { useConversationsStore } from '@/stores/conversations'
import { useUiStore } from '@/stores/ui'

const props = defineProps<{
  conversation: ConversationSummary
  active?: boolean
  collapsed?: boolean
}>()
const emit = defineEmits<{ (e: 'select', id: string): void; (e: 'context', payload: { id: string; x: number; y: number }): void }>()

const messages = useMessagesStore()
const conversations = useConversationsStore()
const ui = useUiStore()
const auth = useAuthStore()
const draft = computed(() => hasDraft(makeDraftKey(auth.draftOwner, props.conversation.id)))

const titleOf = useConversationTitle()
const title = computed(() => titleOf(props.conversation))
const preview = computed(() => {
  // 已加载的消息桶优先（实时最新），没加载则用列表接口带的摘要，启动时全部会话都有预览
  const last = messages.lastMessageOf(props.conversation.id)
  if (last) return messagePreview(last)
  const fromSummary = messagePreviewFromSummary(props.conversation.lastMessageSummary)
  if (fromSummary) return fromSummary
  return props.conversation.type === 'ai' ? '开始和 AI 聊天吧' : '还没有消息'
})

const isAi = computed(() => props.conversation.type === 'ai')
const pinned = computed(() => Boolean(props.conversation.pinnedAt))
const unread = computed(() => props.conversation.unreadCount ?? 0)
const mentions = computed(() => props.conversation.mentionCount ?? 0)
const accessibleLabel = computed(() => {
  const label = draft.value ? `${title.value}，有草稿` : title.value
  if (mentions.value > 0) return `${label}, ${mentions.value} 条提及`
  if (unread.value > 0) return `${label}, ${unread.value} 条未读`
  return label
})
/** 选中态是否用实心主题色底，决定内部文字与角标要反色 */
const activeAccent = computed(() => props.active && ui.conversationActiveStyle === 'accent')

function openContextMenu(event: MouseEvent): void {
  if (ui.isMobile) return
  event.preventDefault()
  emit('context', { id: props.conversation.id, x: event.clientX, y: event.clientY })
}

/* ------------------------- 手机端长按菜单 ------------------------- */

const press = useLongPress((x, y) => emit('context', { id: props.conversation.id, x, y }))

function onTouchStart(event: TouchEvent): void {
  if (!ui.isMobile) return
  press.onTouchStart(event)
}

function onTap(): void {
  // 长按已经弹出菜单，抬手时不要再触发进入会话
  if (press.consumeLongPressed()) return
  emit('select', props.conversation.id)
}

async function togglePin(event: MouseEvent): Promise<void> {
  event.stopPropagation()
  await conversations.pin(props.conversation.id, !pinned.value)
}
</script>

<template>
  <div
    role="button"
    tabindex="0"
    :aria-current="props.active ? 'true' : undefined"
    :aria-label="accessibleLabel"
    :title="props.collapsed ? accessibleLabel : undefined"
    class="press group relative flex w-full cursor-pointer items-center gap-2.5 overflow-hidden rounded-xl px-2 py-[var(--conv-row-gap)] transition-colors active:bg-surface-3"
    :class="props.active ? 'conv-row-active' : 'hover:bg-surface-2'"
    @click="onTap"
    @keydown.enter.self.prevent="onTap"
    @keydown.space.self.prevent="onTap"
    @touchstart.passive="onTouchStart"
    @touchmove.passive="press.onTouchMove"
    @touchend="press.onTouchEnd"
    @touchcancel="press.onTouchEnd"
    @contextmenu="openContextMenu"
  >
    <Avatar
      :name="title"
      :src="conversationAvatar(props.conversation)"
      :seed="conversationSeed(props.conversation)"
      :size="40"
      :square="props.conversation.type === 'group'"
    />

    <div
      class="pointer-events-none absolute top-1/2 right-2 left-[60px] min-w-0 -translate-y-1/2 ease-in-out transition-[opacity,transform] duration-[350ms] motion-reduce:transition-none"
      :class="props.collapsed ? '-translate-x-2 opacity-0' : 'translate-x-0 opacity-100'"
      :aria-hidden="Boolean(props.collapsed)"
    >
      <div class="flex items-center gap-1">
        <span
          class="truncate text-[13.5px] font-medium"
          :class="activeAccent ? 'text-accent-text' : 'text-text-strong'"
        >{{ title }}</span>
        <Icon
          v-if="isAi && ui.showAiBadge"
          name="sparkles"
          :size="12"
          :class="activeAccent ? 'text-accent-text' : 'text-mention'"
        />
        <Icon v-if="pinned" name="pin" :size="12" :class="activeAccent ? 'text-accent-text' : 'text-muted'" />
        <span
          class="ml-auto shrink-0 text-[11px]"
          :class="activeAccent ? 'text-accent-text' : 'text-muted'"
        >
          {{ formatListTime(props.conversation.lastMessageAt ?? props.conversation.updatedAt) }}
        </span>
      </div>
      <div class="mt-0.5 flex items-center gap-1">
        <span v-if="draft" class="shrink-0 text-[11px] font-medium" :class="activeAccent ? 'text-accent-text' : 'text-mention'">草稿</span>
        <span class="truncate text-[12px]" :class="activeAccent ? 'text-accent-text' : 'text-muted'">{{ preview }}</span>
        <span class="ml-auto flex shrink-0 items-center gap-1">
          <Badge v-if="mentions > 0" :count="mentions" :tone="activeAccent ? 'muted' : 'mention'" />
          <Badge v-else-if="unread > 0" :count="unread" :tone="activeAccent ? 'muted' : 'accent'" />
        </span>
      </div>
    </div>

    <span v-if="props.collapsed && (mentions > 0 || unread > 0)" class="absolute top-1 left-[38px]">
      <Badge dot :tone="mentions > 0 ? 'mention' : 'accent'" />
    </span>

    <span v-if="props.collapsed && draft" aria-hidden="true" class="absolute bottom-1 left-[38px] rounded-full bg-surface-2 p-0.5 text-mention">
      <Icon name="edit" :size="10" />
    </span>

    <button
      v-if="!ui.isMobile && !props.collapsed"
      type="button"
      class="press pointer-events-none absolute top-1.5 right-1.5 rounded-md bg-surface/80 p-1 text-muted opacity-0 backdrop-blur transition-opacity group-hover:pointer-events-auto group-hover:opacity-100 hover:text-text focus-visible:pointer-events-auto focus-visible:opacity-100"
      :title="pinned ? '取消置顶' : '置顶会话'"
      @click.stop="togglePin"
    >
      <Icon name="pin" :size="13" />
    </button>
  </div>
</template>
