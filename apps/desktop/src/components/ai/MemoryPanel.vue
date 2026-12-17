<script setup lang="ts">
import ConfirmDialog from '@/components/ui/form/ConfirmDialog.vue'
import ErrorText from '@/components/ui/ErrorText.vue'
import { computed, onMounted, ref } from 'vue'
import Icon from '@/components/ui/Icon.vue'
import IconButton from '@/components/ui/IconButton.vue'
import { aiApi, type MemoryPanelResponse } from '@/api/ai'
import { MEMORY_KIND_LABELS, type AiMemoryItem, type AiTurnMemory } from '@nenochat/shared'

const props = defineProps<{ conversationId: string; messageId?: string; mobile?: boolean; embedded?: boolean }>()
const emit = defineEmits<{ close: []; 'show-all': [] }>()

const data = ref<MemoryPanelResponse | null>(null)
const turn = ref<AiTurnMemory | null>(null)
const items = computed(() =>
  props.messageId ? (turn.value?.status === 'used' ? turn.value.items : []) : (data.value?.items ?? []),
)
const loading = ref(true)
const error = ref<unknown>(null)
const editingId = ref<string | null>(null)
const editingText = ref('')
const pendingDeleteId = ref<string | null>(null)
const deleting = ref(false)
const actionError = ref<unknown>(null)
const deleteDialogOpen = computed<boolean>({
  get: () => pendingDeleteId.value !== null,
  set: (open) => {
    if (!open) pendingDeleteId.value = null
  },
})

const SCOPE_LABELS: Record<string, string> = {
  global: '所有角色都知道',
  persona: '这个角色记得',
  conversation: '只在这个会话里',
}

const groups = computed(() => {
  const buckets: Array<{ scope: string; label: string; items: AiMemoryItem[] }> = []
  for (const scope of ['global', 'persona', 'conversation']) {
    const list = items.value.filter((item) => item.scope === scope && item.status === 'active' && item.validTo == null)
    if (list.length > 0) buckets.push({ scope, label: SCOPE_LABELS[scope] ?? scope, items: list })
  }
  return buckets
})

async function load(): Promise<void> {
  loading.value = true
  error.value = null
  try {
    if (props.messageId) {
      turn.value = await aiApi.turnMemory(props.conversationId, props.messageId)
    } else {
      data.value = await aiApi.memory(props.conversationId)
    }
  } catch (e) {
    error.value = e instanceof Error ? e : '读取记忆失败'
  } finally {
    loading.value = false
  }
}

function askRemove(id: string): void {
  pendingDeleteId.value = id
  actionError.value = null
}

async function confirmRemove(): Promise<void> {
  const id = pendingDeleteId.value
  if (!id) return
  deleting.value = true
  actionError.value = null
  try {
    await aiApi.deleteMemoryItem(props.conversationId, id)
    if (data.value) data.value.items = data.value.items.filter((item) => item.id !== id)
    if (turn.value?.status === 'used') {
      turn.value.items = turn.value.items.filter((item) => item.id !== id)
      turn.value.hasUnavailableItems = true
    }
    pendingDeleteId.value = null
  } catch (e) {
    actionError.value = e instanceof Error ? e : '删除失败'
  } finally {
    deleting.value = false
  }
}

/** 置顶 = 把重要度拉到 1，检索时永远排在前面 */
async function togglePin(item: AiMemoryItem): Promise<void> {
  const next = item.importance >= 0.95 ? 0.5 : 1
  actionError.value = null
  try {
    await aiApi.updateMemoryItem(props.conversationId, item.id, { importance: next })
    const target = items.value.find((row) => row.id === item.id)
    if (target) target.importance = next
  } catch (e) {
    actionError.value = e instanceof Error ? e : '更新失败'
  }
}

function startEdit(item: AiMemoryItem): void {
  editingId.value = item.id
  editingText.value = item.content
}

async function saveEdit(item: AiMemoryItem): Promise<void> {
  const content = editingText.value.trim()
  if (!content) return
  actionError.value = null
  try {
    await aiApi.updateMemoryItem(props.conversationId, item.id, { content })
    const target = items.value.find((row) => row.id === item.id)
    if (target) target.content = content
    editingId.value = null
  } catch (e) {
    actionError.value = e instanceof Error ? e : '保存失败'
  }
}

function kindLabel(item: AiMemoryItem): string {
  return MEMORY_KIND_LABELS[item.kind] ?? '记忆'
}

onMounted(() => {
  void load()
})
</script>

<template>
  <aside
    class="flex flex-col bg-surface-2"
    :class="props.mobile || props.embedded ? 'w-full' : 'w-[280px] shrink-0 border-l border-line'"
  >
    <header
      class="flex items-center gap-1.5 border-b border-line"
      :class="
        props.embedded
          ? 'px-0 pt-0 pb-2'
          : props.mobile
            ? 'px-3 py-3 pt-[calc(0.75rem+var(--safe-top))]'
            : 'px-3 py-3'
      "
    >
      <Icon v-if="!props.embedded" name="memory" :size="15" class="text-mention" />
      <h2 v-if="!props.embedded" class="text-[13px] font-medium text-text">AI 记忆</h2>
      <span class="ml-auto" />
      <IconButton icon="refresh" label="刷新" :size="14" @click="load" />
      <IconButton v-if="!props.embedded" icon="close" label="关闭" :size="14" @click="emit('close')" />
    </header>

    <div
      class="scroll-area flex-1"
      :class="props.embedded ? '' : 'px-3 py-3 pb-[calc(0.75rem+var(--safe-bottom))]'"
    >
      <div v-if="props.messageId" class="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 class="text-[13px] font-medium text-text">本轮发给模型的记忆</h3>
        <button type="button" class="text-[12px] text-mention" @click="emit('show-all')">
          查看全部 AI 记忆
        </button>
      </div>
      <p v-if="props.messageId" class="mb-2 text-[12px] text-muted">这里只列出本轮发给模型的记忆条目，不代表模型采纳；长期画像和会话摘要不在这里。</p>
      <p v-if="loading" class="text-[12px] text-muted">读取中…</p>
      <p v-else-if="error" class="text-[12px] text-danger"><ErrorText :error="error" /></p>
      <p v-if="actionError" class="mb-2 text-[12px] text-danger"><ErrorText :error="actionError" /></p>

      <template v-if="!loading && !error">
        <template v-if="turn">
          <p v-if="turn.status === 'unrecorded'" class="text-[12px] text-muted">这条回复没有记忆使用记录。</p>
          <p v-else-if="turn.status === 'unused'" class="text-[12px] text-muted">本轮未使用 AI 记忆面板中的条目。</p>
          <template v-else>
            <p v-if="groups.length > 0" class="mb-2 text-[12px] text-muted">
              这些条目曾随本轮请求发送给模型，此处显示当前内容。
            </p>
            <p v-if="turn.hasUnavailableItems" class="mb-2 text-[12px] text-muted">
              本轮有已失效、已删除或无法访问的记忆条目。
            </p>
          </template>
        </template>

        <p v-if="data && !data.vectorEnabled" class="mb-3 rounded-lg bg-surface px-2 py-1.5 text-[11px] text-muted">
          未配置向量模型，记忆按关键词与重要度检索。
        </p>

        <section v-if="data?.profile" class="mb-4">
          <h3 class="mb-1.5 text-[11px] font-medium tracking-wide text-muted">长期画像</h3>
          <p class="rounded-lg bg-surface p-2 text-[12px] leading-[1.55] text-text">{{ data.profile }}</p>
        </section>

        <section v-if="data && data.summaries.length > 0" class="mb-4">
          <h3 class="mb-1.5 text-[11px] font-medium tracking-wide text-muted">近期回忆</h3>
          <div
            v-for="(summary, index) in data.summaries"
            :key="summary.id"
            class="stagger-rise mb-1.5 rounded-lg bg-surface p-2 text-[12px] leading-[1.55] text-text"
            :style="{ '--i': index }"
          >
            {{ summary.summary }}
          </div>
        </section>

        <section v-for="group in groups" :key="group.scope" class="mb-4">
          <h3 class="mb-1.5 text-[11px] font-medium tracking-wide text-muted">
            {{ group.label }}（{{ group.items.length }}）
          </h3>
          <div
            v-for="(item, index) in group.items"
            :key="item.id"
            class="group stagger-rise mb-1 rounded-lg bg-surface px-2 py-1.5"
            :style="{ '--i': index }"
          >
            <div class="flex items-start gap-1">
              <div class="min-w-0 flex-1">
                <p class="text-[11px] text-muted">
                  {{ kindLabel(item) }}
                  <span v-if="item.importance >= 0.95" class="ml-1 text-mention">已置顶</span>
                </p>
                <textarea
                  v-if="editingId === item.id"
                  v-model="editingText"
                  class="scroll-area mt-1 w-full resize-none rounded-md bg-surface-2 px-1.5 py-1 text-[12px] leading-[1.5] text-text outline-none ring-1 ring-line focus:ring-mention"
                  rows="3"
                  @keydown.enter.exact.prevent="saveEdit(item)"
                  @keydown.esc="editingId = null"
                />
                <p v-else class="text-[12px] leading-[1.5] text-text">{{ item.content }}</p>
              </div>
            </div>
            <div v-if="editingId === item.id" class="mt-1 flex justify-end gap-2 text-[11px]">
              <button type="button" class="text-muted hover:text-text" @click="editingId = null">取消</button>
              <button type="button" class="text-mention" @click="saveEdit(item)">保存</button>
            </div>
            <div v-else class="mt-0.5 flex justify-end gap-3 text-[11px]">
              <button type="button" class="text-muted hover:text-mention" @click="togglePin(item)">
                {{ item.importance >= 0.95 ? '取消置顶' : '置顶' }}
              </button>
              <button type="button" class="text-muted hover:text-text" @click="startEdit(item)">编辑</button>
              <button type="button" class="text-muted hover:text-danger" @click="askRemove(item.id)">忘记</button>
            </div>
          </div>
        </section>

        <p v-if="data && groups.length === 0 && !data.profile" class="text-[12px] text-muted">
          还没有记忆，聊得多一些会自动沉淀。
        </p>
      </template>
    </div>

    <ConfirmDialog
      v-model:open="deleteDialogOpen"
      title="忘记这条记忆？"
      description="AI 会忘掉这条内容，之后不会再拿它来回答问题。"
      confirm-text="确认忘记"
      :loading="deleting"
      @confirm="confirmRemove"
    >
      <p v-if="actionError" class="text-[12px] text-danger"><ErrorText :error="actionError" /></p>
    </ConfirmDialog>
  </aside>
</template>
