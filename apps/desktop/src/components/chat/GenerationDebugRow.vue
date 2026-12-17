<script setup lang="ts">
import { computed, ref } from 'vue'
import type { AiGenerationDebug } from '@nenochat/shared'
import Icon from '@/components/ui/Icon.vue'
import {
  formatDuration,
  formatPercent,
  formatTokens,
  generationDebugText,
  oneLineError,
} from './debug-labels'

/**
 * 整轮 AI 回复的调试行：一个 generationId 只渲染一条，挂在最后一个分条之后。
 * 单行显示摘要，点击展开看模型/服务商/耗时/首字延迟/工具调用，并可一键复制。
 */
const props = defineProps<{
  debug: AiGenerationDebug
}>()

const expanded = ref(false)
const copied = ref(false)
let copyTimer = 0

const summary = computed(() => {
  const d = props.debug
  const parts = [
    d.personaName ?? 'AI',
    d.model ?? '未知模型',
    `输入 ${formatTokens(d.promptTokens)} · 输出 ${formatTokens(d.completionTokens)}`,
    `缓存 ${formatPercent(d.hitRate)}`,
    `耗时 ${formatDuration(d.elapsedMs)}`,
    `首字 ${formatDuration(d.firstTokenMs)}`,
  ]
  return parts.join(' · ')
})

/** 折叠时优先显示错误摘要：工具失败原文优先，其次整轮错误 */
const errorSummary = computed(() => {
  const failed = props.debug.toolCalls.find((call) => call.status === 'error' && call.detail)
  return oneLineError(failed?.detail ?? props.debug.error, 60)
})

async function copy(): Promise<void> {
  try {
    await navigator.clipboard.writeText(generationDebugText(props.debug))
    copied.value = true
    if (copyTimer) window.clearTimeout(copyTimer)
    copyTimer = window.setTimeout(() => (copied.value = false), 1500)
  } catch {
    /* 剪贴板不可用时静默失败 */
  }
}
</script>

<template>
  <div class="mx-4 my-0.5 text-[11px] leading-relaxed text-muted/80">
    <div class="flex items-start gap-1.5">
      <span class="shrink-0 rounded bg-surface-2 px-1 font-mono text-[10px] text-muted">debug</span>
      <button
        type="button"
        class="min-w-0 flex-1 text-left hover:text-text"
        :title="expanded ? '收起' : '展开调试详情'"
        @click="expanded = !expanded"
      >
        <span v-if="errorSummary" class="text-danger">{{ errorSummary }} · </span>
        <span class="truncate">{{ summary }}</span>
        <Icon
          name="chevronRight"
          :size="12"
          class="ml-1 inline-block align-[-1px] transition-transform duration-200"
          :class="expanded ? 'rotate-90' : ''"
        />
      </button>
      <button
        type="button"
        class="shrink-0 rounded p-0.5 text-muted transition-colors hover:bg-surface-2 hover:text-text"
        :class="copied ? 'copy-pop' : ''"
        :title="copied ? '已复制' : '复制调试信息'"
        @click="copy"
      >
        <Icon :name="copied ? 'check' : 'copy'" :size="12" />
      </button>
    </div>

    <div
      class="grid transition-[grid-template-rows] duration-200 ease-out"
      :class="expanded ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'"
      :aria-hidden="!expanded"
    >
      <div class="overflow-hidden">
        <div class="mt-1 space-y-1 rounded bg-surface-2/50 px-2 py-1.5">
      <div class="flex flex-wrap gap-x-4 gap-y-0.5 font-mono text-[10px]">
        <span>服务商 {{ debug.providerName ?? '-' }}</span>
        <span>模型 {{ debug.model ?? '-' }}</span>
        <span>角色 {{ debug.personaName ?? '-' }}</span>
        <span>状态 {{ debug.status }}</span>
        <span>调用 {{ debug.calls }} 次</span>
        <span>输入 {{ formatTokens(debug.promptTokens) }}</span>
        <span>输出 {{ formatTokens(debug.completionTokens) }}</span>
        <span>缓存命中 {{ formatPercent(debug.hitRate) }}</span>
        <span>总耗时 {{ formatDuration(debug.elapsedMs) }}</span>
        <span>首字延迟 {{ formatDuration(debug.firstTokenMs) }}</span>
      </div>

      <template v-if="debug.toolCalls.length > 0">
        <p class="text-muted/60">工具调用</p>
        <ul class="space-y-0.5">
          <li
            v-for="(call, i) in debug.toolCalls"
            :key="`${call.name}-${i}`"
            class="space-y-0.5 break-all font-mono text-[10px]"
          >
            <div class="flex items-start gap-1">
              <Icon name="wrench" :size="11" class="mt-0.5 shrink-0" />
              <span class="shrink-0" :class="call.status === 'error' ? 'text-danger' : ''">
                {{ call.name }}{{ call.status === 'error' ? '（失败）' : '' }}
              </span>
              <span v-if="call.args" class="min-w-0 text-muted/60">{{ call.args }}</span>
            </div>
            <div
              v-if="call.detail"
              class="ml-4 whitespace-pre-wrap break-all rounded bg-surface-2/60 px-1.5 py-1 text-danger/90"
            >
              {{ call.detail }}
            </div>
          </li>
        </ul>
      </template>
        </div>
      </div>
    </div>
  </div>
</template>
