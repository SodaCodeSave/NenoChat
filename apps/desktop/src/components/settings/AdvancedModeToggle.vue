<script setup lang="ts">
/**
 * 基础 / 高级 模式切换。
 * 高级模式才会露出「各项预算的原始数值」这类细调项，
 * 多个设置卡片共用同一个持久化开关，因此状态由父组件持有。
 */
import { computed, nextTick, onMounted, ref, watch } from 'vue'

const props = defineProps<{ modelValue: boolean }>()

const emit = defineEmits<{ 'update:modelValue': [value: boolean] }>()

const MODES = [
  { value: false, label: '基础' },
  { value: true, label: '高级' },
] as const

/** 选中底块：单独一层，随当前按钮矩形滑动过去 */
const rootEl = ref<HTMLElement | null>(null)
const ready = ref(false)
const thumb = ref({ left: 0, top: 0, width: 0, height: 0 })

const thumbStyle = computed(() => ({
  width: `${thumb.value.width}px`,
  height: `${thumb.value.height}px`,
  transform: `translate(${thumb.value.left}px, ${thumb.value.top}px)`,
}))

function measure(): void {
  const active = rootEl.value?.querySelector<HTMLElement>('[data-active="true"]')
  if (!active) return
  thumb.value = {
    left: active.offsetLeft,
    top: active.offsetTop,
    width: active.offsetWidth,
    height: active.offsetHeight,
  }
}

watch(
  () => props.modelValue,
  async () => {
    await nextTick()
    measure()
  },
  { immediate: true },
)

onMounted(() => {
  requestAnimationFrame(() => {
    measure()
    ready.value = true
  })
})
</script>

<template>
  <div
    ref="rootEl"
    class="relative flex w-fit items-center gap-1 rounded-lg border border-line bg-surface-2 p-1"
    role="group"
    aria-label="显示模式"
  >
    <span
      class="segmented-thumb"
      :class="{ 'segmented-thumb--static': !ready }"
      :style="thumbStyle"
      aria-hidden="true"
    />
    <button
      v-for="mode in MODES"
      :key="String(mode.value)"
      type="button"
      class="relative z-10 rounded-md px-3 py-1 text-[12px] transition-colors"
      :class="
        props.modelValue === mode.value
          ? 'font-medium text-accent'
          : 'text-muted hover:text-text'
      "
      :data-active="props.modelValue === mode.value ? 'true' : 'false'"
      :aria-pressed="props.modelValue === mode.value"
      @click="emit('update:modelValue', mode.value)"
    >
      {{ mode.label }}
    </button>
  </div>
</template>
