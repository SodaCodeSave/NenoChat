<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'
import type { ConversationAttachmentGroup } from '@nenochat/shared'
import { messageApi } from '@/api/endpoints'
import { ApiError, resolveFileUrl } from '@/api/http'
import { formatHistoryDate } from '@/composables/history-search-preview'
import ErrorText from '@/components/ui/ErrorText.vue'
import Button from '@/components/ui/form/Button.vue'

const props = defineProps<{ conversationId: string; serverId?: string | null; userId?: string | null }>()
const emit = defineEmits<{ jump: [messageId: string] }>()
const groups = ref<ConversationAttachmentGroup[]>([])
const nextBefore = ref<number | null>(null)
const loading = ref(false)
const ready = ref(false)
const error = ref<unknown>(null)
const unsupported = ref(false)
const preview = ref<{ key: string; url: string; filename: string } | null>(null)
let pending: AbortController | null = null

function usableUrl(raw: string | null | undefined): string | null {
  const url = resolveFileUrl(raw)
  // 历史附件只使用服务器相对路径或 HTTP(S)，不把其他协议交给浏览器。
  return url && /^https?:\/\//i.test(url) ? url : null
}

async function load(): Promise<void> {
  if (loading.value || (ready.value && nextBefore.value === null)) return
  const controller = new AbortController()
  pending = controller
  loading.value = true
  error.value = null
  const cursor = nextBefore.value
  try {
    const page = await messageApi.attachments(props.conversationId, cursor ?? undefined, controller.signal)
    if (pending !== controller) return
    const seen = new Set(groups.value.map((row) => row.messageId))
    groups.value = [...groups.value, ...page.groups.filter((row) => !seen.has(row.messageId))]
    nextBefore.value = page.nextBefore
    ready.value = true
  } catch (e) {
    if (pending !== controller) return
    if (e instanceof ApiError && e.status === 404) unsupported.value = true
    else error.value = e
  } finally {
    if (pending === controller) {
      loading.value = false
      pending = null
    }
  }
}

watch(() => [props.conversationId, props.serverId, props.userId], () => {
  pending?.abort()
  pending = null
  loading.value = false
  ready.value = false
  error.value = null
  unsupported.value = false
  groups.value = []
  nextBefore.value = null
  preview.value = null
  void load()
}, { immediate: true, flush: 'sync' })

onBeforeUnmount(() => {
  pending?.abort()
  pending = null
})

function togglePreview(key: string, raw: string, filename: string): void {
  if (preview.value?.key === key) {
    preview.value = null
    return
  }
  const url = usableUrl(raw)
  if (url) preview.value = { key, url, filename }
}
</script>

<template>
  <div class="min-w-0 space-y-2 border-t border-line px-3 py-2.5 sm:px-4">
    <p v-if="unsupported" class="text-[12px] text-muted">服务端不支持图片与文件总览，请更新服务端。</p>
    <p v-else-if="error" role="alert" class="text-[12px] text-danger"><ErrorText :error="error" /></p>
    <p v-if="ready && !groups.length && nextBefore === null" class="text-[12px] text-muted">这个会话还没有图片或文件。</p>
    <ul v-if="groups.length" aria-label="历史图片与文件" class="min-w-0 divide-y divide-line">
      <li v-for="group in groups" :key="group.messageId" class="min-w-0 space-y-1 px-1 py-2">
        <div class="flex items-center justify-between gap-2">
          <span class="text-[11px] text-muted">{{ formatHistoryDate(group.createdAt) }}</span>
          <button type="button" class="shrink-0 rounded-md px-2 py-1.5 text-[12px] text-accent hover:bg-surface-3" @click="emit('jump', group.messageId)">跳到原消息</button>
        </div>
        <ul class="space-y-1">
          <li
            v-for="(attachment, index) in group.attachments"
            :key="attachment.id + ':' + index"
            class="min-w-0 rounded-lg bg-surface-2 px-2 py-1"
          >
            <div class="flex min-w-0 items-center gap-2">
              <span class="min-w-0 flex-1 truncate text-[13px] text-text" :title="attachment.filename">{{ attachment.filename }}</span>
              <button
                v-if="attachment.kind === 'image' && usableUrl(attachment.url)"
                type="button"
                class="shrink-0 rounded-md px-2 py-1.5 text-[12px] text-accent hover:bg-surface-3"
                :aria-expanded="preview?.key === group.messageId + ':' + index"
                @click="togglePreview(group.messageId + ':' + index, attachment.url, attachment.filename)"
              >{{ preview?.key === group.messageId + ':' + index ? '收起图片' : '预览图片' }}</button>
              <a
                v-else-if="usableUrl(attachment.url)"
                :href="usableUrl(attachment.url)!"
                target="_blank"
                rel="noopener noreferrer"
                class="shrink-0 rounded-md px-2 py-1.5 text-[12px] text-accent hover:bg-surface-3"
              >打开文件</a>
            </div>
            <img
              v-if="preview && preview.key === group.messageId + ':' + index"
              :src="preview.url"
              :alt="preview.filename"
              decoding="async"
              class="mx-auto my-2 max-h-[45dvh] max-w-full rounded-md object-contain"
            />
          </li>
        </ul>
      </li>
    </ul>
    <p v-if="loading" role="status" class="text-[12px] text-muted">正在加载…</p>
    <Button
      v-if="!loading && !unsupported && (error || nextBefore !== null)"
      :icon="error ? 'refresh' : 'chevronDown'"
      size="sm"
      @click="load"
    >{{ error ? '重试' : '加载更早的图片与文件' }}</Button>
  </div>
</template>
