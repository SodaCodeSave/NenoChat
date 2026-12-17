<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ToggleGroupItem, ToggleGroupRoot } from 'reka-ui'
import Icon from '../Icon.vue'
import type { IconName } from '../icons'

export interface SegmentedOption {
  value: string | number
  label: string
  icon?: IconName
  disabled?: boolean
}

const props = withDefaults(
  defineProps<{
    options: SegmentedOption[]
    full?: boolean
    size?: 'sm' | 'md'
    ariaLabel?: string
  }>(),
  { full: false, size: 'md', ariaLabel: '' },
)

const model = defineModel<string | number>({ default: '' })

/** 选中块：单独一层浅色底，按当前按钮矩形滑动过去 */
const rootEl = ref<HTMLElement | null>(null)
const thumbReady = ref(false)
const thumb = ref({ left: 0, top: 0, width: 0, height: 0 })
let observer: ResizeObserver | null = null

const thumbStyle = computed(() => ({
  width: `${thumb.value.width}px`,
  height: `${thumb.value.height}px`,
  transform: `translate(${thumb.value.left}px, ${thumb.value.top}px)`,
}))

function measure(): void {
  const active = rootEl.value?.querySelector<HTMLElement>('[data-state="on"]')
  if (!active) return
  thumb.value = {
    left: active.offsetLeft,
    top: active.offsetTop,
    width: active.offsetWidth,
    height: active.offsetHeight,
  }
}

watch(
  () => [model.value, props.options.length, props.size] as const,
  async () => {
    await nextTick()
    measure()
  },
  { immediate: true },
)

onMounted(() => {
  requestAnimationFrame(() => {
    measure()
    thumbReady.value = true
  })
  if (typeof ResizeObserver !== 'undefined' && rootEl.value) {
    observer = new ResizeObserver(() => measure())
    observer.observe(rootEl.value)
  }
})

onBeforeUnmount(() => {
  observer?.disconnect()
  observer = null
})
</script>

<template>
  <div ref="rootEl" :class="full ? 'block w-full' : 'inline-flex'">
    <ToggleGroupRoot
      type="single"
      :model-value="model"
      :aria-label="ariaLabel || undefined"
      :class="[
        'relative inline-flex items-center gap-0.5 rounded-lg border border-line bg-surface-2 p-0.5',
        full ? 'flex w-full' : '',
      ]"
      @update:model-value="
        (value) => {
          if (value !== undefined && value !== null && value !== '') model = value as string | number
        }
      "
    >
      <span
        class="segmented-thumb"
        :class="{ 'segmented-thumb--static': !thumbReady }"
        :style="thumbStyle"
        aria-hidden="true"
      />
      <ToggleGroupItem
        v-for="option in options"
        :key="String(option.value)"
        :value="option.value"
        :disabled="option.disabled"
        :class="[
          'relative z-10 flex flex-1 items-center justify-center rounded-[6px] font-medium text-muted outline-none transition-colors hover:text-text focus-visible:ring-2 focus-visible:ring-accent/20 disabled:cursor-not-allowed disabled:opacity-40 data-[state=on]:text-text-strong',
          $slots.preview
            ? 'h-auto min-h-[60px] flex-col gap-1 px-0.5 py-1.5 text-[11px]'
            : size === 'sm'
              ? 'h-6 flex-row gap-1.5 px-2 text-[12px]'
              : 'h-7 flex-row gap-1.5 px-2.5 text-[13px]',
        ]"
      >
        <slot name="preview" :option="option" />
        <Icon v-if="option.icon" :name="option.icon" :size="size === 'sm' ? 12 : 13" />
        {{ option.label }}
      </ToggleGroupItem>
    </ToggleGroupRoot>
  </div>
</template>
