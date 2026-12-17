<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import type { NenoAction } from '@nenochat/shared'
import Icon from '@/components/ui/Icon.vue'
import { applyNenoAction, describeNenoAction } from '@/composables/agent-actions'
import { agentApi } from '@/api/agent'
import { useAiStore } from '@/stores/ai'

const props = defineProps<{ actions: NenoAction[]; conversationId?: string }>()

const ai = useAiStore()

const router = useRouter()

/** 每条指令的执行结果：未点过时为 undefined */
const results = ref<Record<number, { ok: boolean; message: string }>>({})
const running = ref<number | null>(null)

const rows = computed(() =>
  props.actions.map((action, index) => ({ index, action, ...describeNenoAction(action) })),
)

/** 跳转与只读不产生状态变化，不需要回传 */
function shouldReport(action: NenoAction): boolean {
  return action.type !== 'navigate' && action.type !== 'read_settings'
}

function buttonLabel(action: NenoAction): string {
  if (action.type === 'navigate') return '打开'
  if (action.type === 'read_settings') return '查看'
  return '应用'
}

async function run(index: number, action: NenoAction): Promise<void> {
  if (running.value !== null || results.value[index]) return
  running.value = index
  const result = await applyNenoAction(action, router)
  results.value = { ...results.value, [index]: result }
  running.value = null

  // 结果回传：不落消息，直接作为下一轮输入，助手才知道刚才那步成没成
  const conversationId = props.conversationId
  if (conversationId && shouldReport(action)) {
    ai.markServerTurn(conversationId)
    void agentApi
      .reportActionResult(conversationId, [
        { type: action.type, ok: result.ok, message: result.message },
      ])
      .catch(() => {
        // 回传没成功就收起等待态，别让气泡一直转
        ai.applyServerDone({ generationId: 'agent-result-abort', conversationId })
      })
  }
}
</script>

<template>
  <div class="mt-1.5 space-y-1">
    <div
      v-for="row in rows"
      :key="row.index"
      class="stagger-rise rounded-lg bg-surface-2 px-2.5 py-1.5"
      :style="{ '--i': row.index }"
    >
      <div class="flex items-center gap-2">
        <div class="min-w-0 flex-1">
          <p class="truncate text-[12px] font-medium text-text-strong">{{ row.title }}</p>
          <p class="truncate text-[11px] text-muted">{{ row.detail }}</p>
        </div>
        <span
          v-if="results[row.index]"
          class="flex shrink-0 items-center gap-1 text-[11px]"
          :class="results[row.index]!.ok ? 'text-success' : 'text-danger'"
        >
          <Icon :name="results[row.index]!.ok ? 'check' : 'close'" :size="12" />
          {{ results[row.index]!.ok ? '已应用' : '失败' }}
        </span>
        <button
          v-else
          type="button"
          class="press shrink-0 rounded-md bg-accent px-2 py-1 text-[11px] font-medium text-accent-text disabled:opacity-50"
          :disabled="running !== null"
          @click="run(row.index, row.action)"
        >
          {{ buttonLabel(row.action) }}
        </button>
      </div>
      <p
        v-if="results[row.index]?.ok && ['read_settings'].includes(row.action.type)"
        class="mt-1 whitespace-pre-line text-[12px] leading-relaxed text-text"
      >
        {{ results[row.index]!.message }}
      </p>
      <p
        v-else-if="results[row.index] && !results[row.index]!.ok"
        class="mt-1 text-[11px] text-danger"
      >
        {{ results[row.index]!.message }}
      </p>
    </div>
  </div>
</template>
