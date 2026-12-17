<script setup lang="ts">
import { ref, watch } from 'vue'

const props = withDefaults(
  defineProps<{
    count?: number
    tone?: 'accent' | 'mention' | 'muted'
    dot?: boolean
  }>(),
  { count: 0, tone: 'accent', dot: false },
)

/** 数字变化时换一次 key 重放回弹，首次渲染不弹 */
const bump = ref(0)
watch(
  () => props.count,
  (next, prev) => {
    if (next === prev) return
    bump.value += 1
  },
)
</script>

<template>
  <span
    v-if="dot"
    class="inline-block h-2 w-2 rounded-full"
    :class="tone === 'mention' ? 'bg-mention' : tone === 'muted' ? 'bg-muted' : 'bg-accent'"
  />
  <span
    v-else-if="count > 0"
    :key="bump"
    class="inline-grid min-w-[18px] place-items-center rounded-full px-1.5 text-[11px] leading-[18px] font-medium"
    :class="[
      tone === 'mention' ? 'bg-mention text-accent-text' : tone === 'muted' ? 'bg-muted text-white' : 'bg-accent text-accent-text',
      bump > 0 ? 'badge-bump' : '',
    ]"
  >
    {{ count > 99 ? '99+' : count }}
  </span>
</template>
