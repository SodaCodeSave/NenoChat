<script setup lang="ts">
import { computed } from 'vue'
import type { Message } from '@nenochat/shared'
import Avatar from '@/components/ui/Avatar.vue'
import Icon from '@/components/ui/Icon.vue'
import Dialog from '@/components/ui/form/Dialog.vue'
import { messagePreview } from '@/composables/conversation'

const props = defineProps<{
  messages: Message[]
  loading?: boolean
  /** 发送者展示名：与聊天列表共用同一套解析 */
  senderOf: (message: Message) => string
  avatarOf: (message: Message) => string | null
}>()

const emit = defineEmits<{
  (e: 'jump', id: string): void
  (e: 'unpin', id: string): void
}>()

const open = defineModel<boolean>('open', { default: false })

const count = computed(() => props.messages.length)

function timeOf(ts: number): string {
  const date = new Date(ts)
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

function jump(id: string): void {
  open.value = false
  emit('jump', id)
}
</script>

<template>
  <Dialog
    v-model:open="open"
    title="置顶消息"
    :description="count > 0 ? `${count} 条，点一条跳过去` : '这个会话还没有置顶消息'"
    width="lg"
  >
    <div v-if="loading" class="py-8 text-center text-[13px] text-muted">加载中…</div>
    <div v-else-if="count === 0" class="py-8 text-center text-[13px] text-muted">
      在消息右键菜单里选「置顶」，就会出现在这里
    </div>
    <ul v-else class="max-h-[52vh] divide-y divide-line overflow-y-auto scroll-area">
      <li
        v-for="(message, index) in messages"
        :key="message.id"
        class="stagger-rise group flex items-start gap-2.5 py-2.5"
        :style="{ '--i': index }"
      >
        <Avatar
          :name="senderOf(message)"
          :src="avatarOf(message)"
          :seed="message.senderId ?? message.id"
          :size="28"
          class="mt-0.5 shrink-0"
        />
        <button type="button" class="min-w-0 flex-1 text-left" @click="jump(message.id)">
          <div class="flex items-baseline gap-1.5">
            <span class="truncate text-[13px] font-medium text-text-strong">{{ senderOf(message) }}</span>
            <span class="shrink-0 text-[11px] text-muted">{{ timeOf(message.createdAt) }}</span>
          </div>
          <p class="mt-0.5 line-clamp-3 text-[12.5px] leading-relaxed break-words text-text">
            {{ messagePreview(message) }}
          </p>
        </button>
        <button
          type="button"
          class="shrink-0 rounded-md p-1.5 text-muted opacity-0 transition-opacity hover:bg-surface-3 hover:text-text focus-visible:opacity-100 group-hover:opacity-100"
          title="取消置顶"
          aria-label="取消置顶"
          @click="emit('unpin', message.id)"
        >
          <Icon name="pin" :size="14" />
        </button>
      </li>
    </ul>
  </Dialog>
</template>
