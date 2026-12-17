<script setup lang="ts">
/**
 * 预设进度条：把一档一档的上限做成一根带节点的滑杆。
 * 上面写当前档位名与含义，下面是胶囊轨道——填充部分按主题色渐变，
 * 每个档位一个节点，拇指是一颗白色圆钮。
 * 手填过数值（没命中任何档位）时标题改显示「自定义」，拇指吸附到最接近的档。
 */
import { computed } from 'vue'
import { SliderRoot, SliderThumb, SliderTrack } from 'reka-ui'
import type { PresetStep } from '@/config/preset-steps'

const props = withDefaults(
  defineProps<{
    steps: PresetStep[]
    ariaLabel?: string
    /** 紧凑尺寸：设置卡片里成组出现的数值用它 */
    compact?: boolean
    /** 自定义数值的单位，命中不到档位时拼在数字后面 */
    unit?: string
    disabled?: boolean
  }>(),
  { ariaLabel: '', compact: false, unit: '', disabled: false },
)

const model = defineModel<string | number | null>({ required: true })

const stepCount = computed(() => props.steps.length)
const maxIndex = computed(() => Math.max(0, stepCount.value - 1))

/** 当前值正好等于某个档位时的下标，-1 说明是手填的自定义值 */
const matchedIndex = computed(() => props.steps.findIndex((step) => step.value === model.value))

/** 自定义值吸附到数值上最接近的档位；非数值档位（如「智能」）只在没有数值档时兜底 */
const thumbIndex = computed(() => {
  if (matchedIndex.value >= 0) return matchedIndex.value
  const numeric = props.steps
    .map((step, index) => ({ index, value: step.value }))
    .filter((item): item is { index: number; value: number } => typeof item.value === 'number')
  if (numeric.length === 0) return 0
  const current = typeof model.value === 'number' ? model.value : numeric[0].value
  return numeric.reduce((best, item) =>
    Math.abs(item.value - current) < Math.abs(best.value - current) ? item : best,
  ).index
})

const percent = computed(() => {
  if (maxIndex.value === 0) return 100
  return (thumbIndex.value / maxIndex.value) * 100
})

const activeStep = computed(() => props.steps[thumbIndex.value] ?? props.steps[0])

const title = computed(() => (matchedIndex.value >= 0 ? activeStep.value?.label ?? '' : '自定义'))

const caption = computed(() => {
  if (matchedIndex.value >= 0) return activeStep.value?.caption ?? ''
  const current = model.value === null ? '未设置' : `${model.value}${props.unit}`
  return `当前 ${current}`
})

/** 填充色随主题色走：左端实色，右端往白里提亮，深色主题下也不会糊成一团 */
const fillStyle = computed(() => ({
  backgroundColor: 'var(--accent)',
  backgroundImage:
    'linear-gradient(90deg, var(--accent) 0%, color-mix(in oklab, var(--accent) 72%, #ffffff) 100%)',
  clipPath: `inset(0 ${100 - percent.value}% 0 0 round 999px)`,
}))

function dotStyle(index: number): Record<string, string> {
  const position = maxIndex.value === 0 ? 0 : (index / maxIndex.value) * 100
  return { left: `${position}%` }
}

function onSlide(next: number[] | number | undefined): void {
  const index = Array.isArray(next) ? next[0] : next
  if (typeof index !== 'number') return
  const step = props.steps[index]
  if (!step) return
  model.value = step.value
}
</script>

<template>
  <div
    class="w-full rounded-xl bg-surface"
    :class="[compact ? 'px-2.5 pb-2 pt-2' : 'px-3.5 pb-3 pt-2.5', disabled ? 'opacity-50' : '']"
  >
    <div class="text-center">
      <p :key="title" class="animate-rise-in font-medium text-accent" :class="compact ? 'text-[13px]' : 'text-[15px]'">
        {{ title }}
      </p>
      <p
        v-if="caption"
        :key="caption"
        class="animate-rise-in truncate text-muted"
        :class="compact ? 'mt-0.5 text-[11px]' : 'mt-0.5 text-[12px]'"
      >
        {{ caption }}
      </p>
    </div>

    <SliderRoot
      :model-value="[thumbIndex]"
      :min="0"
      :max="maxIndex"
      :step="1"
      :disabled="disabled"
      :aria-label="ariaLabel || undefined"
      class="relative flex touch-none select-none items-center"
      :class="compact ? 'mt-1.5 h-8' : 'mt-2 h-10'"
      @update:model-value="onSlide"
    >
      <SliderTrack
        class="relative w-full grow overflow-hidden rounded-full bg-surface-3"
        :class="compact ? 'h-5' : 'h-7'"
      >
        <div class="slider-fill absolute inset-0" :style="fillStyle" />
        <span
          v-for="(step, index) in steps"
          :key="`${index}-${String(step.value)}`"
          class="preset-dot absolute top-1/2 h-[5px] w-[5px] -translate-x-1/2 -translate-y-1/2 rounded-full"
          :class="[
            index <= thumbIndex ? 'preset-dot--on bg-white/85' : 'bg-text/30',
          ]"
          :style="dotStyle(index)"
        />
      </SliderTrack>
      <SliderThumb
        class="preset-thumb block rounded-full border border-black/5 bg-white shadow-[0_1px_3px_rgb(0_0_0/0.18),0_4px_10px_rgb(0_0_0/0.12)] outline-none focus-visible:ring-2 focus-visible:ring-accent/30"
        :class="compact ? 'h-7 w-7' : 'h-9 w-9'"
        :aria-label="ariaLabel || undefined"
        :aria-valuetext="title"
      />
    </SliderRoot>
  </div>
</template>
