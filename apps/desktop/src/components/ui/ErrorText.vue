<script setup lang="ts">
import { computed, onUnmounted, ref } from 'vue'
import Icon from './Icon.vue'
import { copyToClipboard, describeError } from '@/api/error-display'

const props = withDefaults(
  defineProps<{
    error: unknown
    fallback?: string
  }>(),
  { fallback: undefined },
)

const view = computed(() => describeError(props.error, props.fallback))
const copied = ref(false)
let resetTimer: number | undefined

async function onCopy(): Promise<void> {
  if (!(await copyToClipboard(view.value.detail))) return
  copied.value = true
  window.clearTimeout(resetTimer)
  resetTimer = window.setTimeout(() => {
    copied.value = false
  }, 1500)
}

onUnmounted(() => window.clearTimeout(resetTimer))
</script>

<template>
  <span class="inline-flex min-w-0 items-start gap-1.5">
    <span class="min-w-0 flex-1">{{ view.text }}</span>
    <button
      type="button"
      class="mt-px inline-flex shrink-0 items-center rounded p-0.5 text-current opacity-60 transition-opacity hover:opacity-100"
      :class="copied ? 'copy-pop' : ''"
      :title="copied ? '已复制' : '复制详细错误信息'"
      :aria-label="copied ? '已复制' : '复制详细错误信息'"
      @click.stop.prevent="onCopy"
    >
      <Icon :name="copied ? 'check' : 'copy'" :size="12" />
    </button>
  </span>
</template>
