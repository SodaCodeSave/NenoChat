<script setup lang="ts">
/**
 * 基础 / 高级 模式切换。
 * 高级模式才会露出「各项预算的原始数值」这类细调项，
 * 多个设置卡片共用同一个持久化开关，因此状态由父组件持有。
 */
defineProps<{ modelValue: boolean }>()

const emit = defineEmits<{ 'update:modelValue': [value: boolean] }>()

const MODES = [
  { value: false, label: '基础' },
  { value: true, label: '高级' },
] as const
</script>

<template>
  <div
    class="flex w-fit items-center gap-1 rounded-lg border border-line bg-surface-2 p-1"
    role="group"
    aria-label="显示模式"
  >
    <button
      v-for="mode in MODES"
      :key="String(mode.value)"
      type="button"
      class="rounded-md px-3 py-1 text-[12px] transition-colors"
      :class="
        modelValue === mode.value
          ? 'bg-accent/10 font-medium text-accent'
          : 'text-muted hover:text-text'
      "
      :aria-pressed="modelValue === mode.value"
      @click="emit('update:modelValue', mode.value)"
    >
      {{ mode.label }}
    </button>
  </div>
</template>
