<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import type { SearchMessageHit } from '@nenochat/shared'
import Icon from '@/components/ui/Icon.vue'
import IconButton from '@/components/ui/IconButton.vue'
import { searchApi } from '@/api/search'
import { formatHistoryDate, historySearchPreview } from '@/composables/history-search-preview'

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
const nextBeforeSeq = ref<number | null>(null)
const loading = ref(false)
const error = ref<string | null>(null)
const activeIndex = ref(0)
const input = ref<HTMLInputElement | null>(null)
const resultList = ref<HTMLUListElement | null>(null)

/** 本次搜索是否已经定位过：决定回车是「跳到当前命中」还是「下一条」 */
const jumped = ref(false)

const ordered = computed(() =>
  [...hits.value].sort((a, b) => a.message.seq - b.message.seq),
)
const resultRows = computed(() => ordered.value.map((hit) => ({
  hit,
  date: formatHistoryDate(hit.message.createdAt),
  preview: historySearchPreview(hit.message.content, keyword.value),
})))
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
const canStepBack = computed(() => canStep.value && activeIndex.value > 0)
const canStepForward = computed(() => canStep.value && activeIndex.value + 1 < total.value)

watch([activeIndex, loading], () => {
  if (!loading.value) resultList.value?.querySelector<HTMLElement>('[aria-current=true]')?.scrollIntoView({ block: 'nearest' })
}, { flush: 'post' })

let debounceTimer = 0
let requestEpoch = 0

watch([keyword, () => props.conversationId, () => props.open], () => {
  const epoch = ++requestEpoch
  window.clearTimeout(debounceTimer)
  jumped.value = false
  const q = keyword.value.trim()
  hits.value = []
  nextBeforeSeq.value = null
  error.value = null
  if (!q || !props.open) {
    hits.value = []
    error.value = null
    loading.value = false
    return
  }
  loading.value = true
  debounceTimer = window.setTimeout(() => void run(q, epoch), 220)
})

async function run(q: string, epoch: number): Promise<void> {
  loading.value = true
  error.value = null
  try {
    const response = await searchApi.query(q, 'messages', 50, props.conversationId)
    // 关键词、会话或开关已变化，不允许旧结果覆盖当前面板。
    if (epoch !== requestEpoch) return
    hits.value = response.messages
    nextBeforeSeq.value = response.nextBeforeSeq ?? null
    // 搜索结果默认落在最新一条上，符合「找刚才那句话」的用法
    activeIndex.value = Math.max(0, response.messages.length - 1)
  } catch {
    if (epoch !== requestEpoch) return
    hits.value = []
    error.value = '搜索失败'
  } finally {
    if (epoch === requestEpoch) loading.value = false
  }
}

async function loadMore(): Promise<void> {
  const before = nextBeforeSeq.value
  if (before === null || loading.value) return
  const epoch = requestEpoch
  const selected = current.value?.message.id
  loading.value = true
  error.value = null
  try {
    const response = await searchApi.query(keyword.value.trim(), 'messages', 50, props.conversationId, before)
    if (epoch !== requestEpoch) return
    hits.value = [...hits.value, ...response.messages]
    nextBeforeSeq.value = response.nextBeforeSeq ?? null
    activeIndex.value = Math.max(0, ordered.value.findIndex((hit) => hit.message.id === selected))
  } catch {
    if (epoch === requestEpoch) error.value = '加载更多失败，请重试'
  } finally {
    if (epoch === requestEpoch) loading.value = false
  }
}

/** 上下切换命中；越界不绕圈，到端点就停 */
function step(delta: number): void {
  if (!canStep.value) return
  const next = activeIndex.value + delta
  if (next < 0 || next >= total.value) return
  chooseHit(next)
}

function chooseHit(index: number): void {
  if (!canStep.value || !ordered.value[index]) return
  activeIndex.value = index
  jumped.value = true
  jumpCurrent()
}

function jumpCurrent(): void {
  const hit = current.value
  if (hit) emit('jump', hit.message.id)
}

function onEnter(event: KeyboardEvent): void {
  if (event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  if (!canStep.value) return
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

onBeforeUnmount(() => {
  requestEpoch++
  window.clearTimeout(debounceTimer)
})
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
          :disabled="!canStepBack"
          class="disabled:opacity-40"
          @click="step(-1)"
        />
        <IconButton
          icon="chevronDown"
          label="下一条"
          :size="15"
          :disabled="!canStepForward"
          class="disabled:opacity-40"
          @click="step(1)"
        />
        <IconButton icon="close" label="关闭搜索" :size="15" @click="close" />
      </div>
      <button v-if="nextBeforeSeq !== null" type="button" class="mt-2 text-xs text-accent" :disabled="loading" @click="loadMore">
        加载更早的搜索结果（当前结果不完整）
      </button>
      <ul
        v-if="resultRows.length && !loading"
        ref="resultList"
        aria-label="搜索结果"
        class="mt-2 max-h-[min(28dvh,11rem)] space-y-0.5 overflow-y-auto overscroll-contain rounded-lg"
        @keydown.esc.prevent="close"
      >
        <li v-for="({ hit, date, preview }, index) in resultRows" :key="hit.message.id">
          <button
            type="button"
            :aria-current="activeIndex === index ? 'true' : undefined"
            class="w-full rounded-md px-2.5 py-1.5 text-left hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-accent"
            :class="activeIndex === index ? 'bg-surface-2' : ''"
            @click="chooseHit(index)"
          >
            <span class="flex items-baseline justify-between gap-2 text-[11px] text-muted">
              <span class="truncate">{{ hit.senderName || (hit.message.senderType === 'ai' ? 'AI' : '消息') }}</span>
              <span class="shrink-0">{{ date }}</span>
            </span>
            <span class="block break-words text-[12px] text-text"><span>{{ preview.before }}</span><mark v-if="preview.match" class="rounded-sm bg-accent-soft font-medium text-text">{{ preview.match }}</mark><span>{{ preview.after }}</span></span>
          </button>
        </li>
      </ul>
    </div>
  </Transition>
</template>
