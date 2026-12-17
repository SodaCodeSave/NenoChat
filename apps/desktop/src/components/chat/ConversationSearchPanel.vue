<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import type { SearchMessageHit } from '@nenochat/shared'
import Icon from '@/components/ui/Icon.vue'
import IconButton from '@/components/ui/IconButton.vue'
import { searchApi } from '@/api/search'

/**
 * 会话内搜索：服务端 /search 带 conversationId 直接限定范围，
 * 命中结果按时间正序排，上一条/下一条就是「翻聊天记录」的方向。
 */
const props = defineProps<{
  open: boolean
  conversationId: string
}>()

const emit = defineEmits<{
  (e: 'jump', id: string): void
  (e: 'close'): void
}>()

const keyword = ref('')
const hits = ref<SearchMessageHit[]>([])
const loading = ref(false)
const error = ref<string | null>(null)
const activeIndex = ref(0)
const input = ref<HTMLInputElement | null>(null)

/** 本次搜索是否已经定位过：决定回车是「跳到当前命中」还是「下一条」 */
const jumped = ref(false)

const ordered = computed(() =>
  [...hits.value].sort((a, b) => a.message.seq - b.message.seq),
)
const total = computed(() => ordered.value.length)
const current = computed(() => ordered.value[activeIndex.value] ?? null)

const counter = computed(() => {
  if (loading.value) return '搜索中…'
  if (error.value) return error.value
  if (!keyword.value.trim()) return ''
  if (total.value === 0) return '没有匹配'
  return `${activeIndex.value + 1}/${total.value}`
})

const canStep = computed(() => total.value > 0 && !loading.value)

let debounceTimer = 0

watch(keyword, () => {
  window.clearTimeout(debounceTimer)
  jumped.value = false
  const q = keyword.value.trim()
  if (!q) {
    hits.value = []
    error.value = null
    loading.value = false
    return
  }
  debounceTimer = window.setTimeout(() => void run(q), 220)
})

async function run(q: string): Promise<void> {
  loading.value = true
  error.value = null
  try {
    const response = await searchApi.query(q, 'messages', 50, props.conversationId)
    // 输入已变就丢弃这次结果，别让旧结果盖掉新的
    if (keyword.value.trim() !== q) return
    hits.value = response.messages
    // 搜索结果默认落在最新一条上，符合「找刚才那句话」的用法
    activeIndex.value = Math.max(0, response.messages.length - 1)
  } catch {
    if (keyword.value.trim() !== q) return
    hits.value = []
    error.value = '搜索失败'
  } finally {
    loading.value = false
  }
}

/** 上下切换命中；越界不绕圈，到端点就停 */
function step(delta: number): void {
  if (!canStep.value) return
  const next = activeIndex.value + delta
  if (next < 0 || next >= total.value) return
  activeIndex.value = next
  jumped.value = true
  jumpCurrent()
}

function jumpCurrent(): void {
  const hit = current.value
  if (hit) emit('jump', hit.message.id)
}

function onEnter(event: KeyboardEvent): void {
  event.preventDefault()
  if (event.shiftKey) {
    step(-1)
    return
  }
  // 还没跳过就先去当前命中，已经定位过再往下一条
  if (!jumped.value) {
    jumped.value = true
    jumpCurrent()
    return
  }
  step(1)
}

function close(): void {
  emit('close')
}

watch(
  () => props.open,
  async (open) => {
    if (!open) {
      window.clearTimeout(debounceTimer)
      keyword.value = ''
      hits.value = []
      error.value = null
      activeIndex.value = 0
      jumped.value = false
      return
    }
    await nextTick()
    input.value?.focus()
    input.value?.select()
  },
)

onBeforeUnmount(() => window.clearTimeout(debounceTimer))
</script>

<template>
  <Transition name="search-drop">
    <div
      v-if="open"
      class="shrink-0 border-b border-line bg-surface px-3 py-2"
      role="search"
      aria-label="在此会话中搜索"
    >
      <div class="flex items-center gap-1.5 rounded-full bg-surface-2 px-3 py-1">
        <Icon name="search" :size="15" class="shrink-0 text-muted" />
        <input
          ref="input"
          v-model="keyword"
          type="search"
          class="min-w-0 flex-1 bg-transparent text-[13px] text-text placeholder:text-muted focus:outline-none"
          placeholder="在此会话中搜索"
          aria-label="搜索关键词"
          @keydown.enter="onEnter"
          @keydown.esc.prevent="close"
        />
        <span class="shrink-0 text-[11px] tabular-nums text-muted" role="status">{{ counter }}</span>
        <IconButton
          icon="arrowUp"
          label="上一条"
          :size="15"
          :disabled="!canStep"
          class="disabled:opacity-40"
          @click="step(-1)"
        />
        <IconButton
          icon="chevronDown"
          label="下一条"
          :size="15"
          :disabled="!canStep"
          class="disabled:opacity-40"
          @click="step(1)"
        />
        <IconButton icon="close" label="关闭搜索" :size="15" @click="close" />
      </div>
    </div>
  </Transition>
</template>
