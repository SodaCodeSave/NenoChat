<script setup lang="ts">
import ErrorText from '@/components/ui/ErrorText.vue'
import Icon from '../Icon.vue'

withDefaults(
  defineProps<{
    label: string
    description?: string
    forId?: string
    disabled?: boolean
    danger?: boolean
    /** 控件较宽时改为上下堆叠，默认左右排布 */
    stacked?: boolean
    /** 保存失败时就地显示原因，配 retry 提供重试入口 */
    error?: string
    retry?: () => void
  }>(),
  {
    description: '',
    disabled: false,
    danger: false,
    stacked: false,
    error: '',
  },
)
</script>

<template>
  <div
    class="border-t border-line py-3.5 first:border-t-0 first:pt-0 last:pb-0"
    :class="[
      stacked ? 'block' : 'flex items-start justify-between gap-4',
      disabled ? 'opacity-60' : '',
    ]"
  >
    <div :class="stacked ? 'mb-2' : 'min-w-0 flex-1'">
      <label
        :for="forId"
        class="block text-[13px] font-medium"
        :class="danger ? 'text-danger' : 'text-text-strong'"
      >
        {{ label }}
      </label>
      <p v-if="description" class="mt-0.5 text-[12px] leading-relaxed text-muted">
        {{ description }}
      </p>
      <slot name="hint" />
      <p v-if="error" class="animate-rise-in mt-1 flex items-start gap-1.5 text-[12px] leading-relaxed text-danger">
        <Icon name="close" :size="11" class="mt-[3px] shrink-0" />
        <span class="min-w-0 flex-1"><ErrorText :error="error" /></span>
        <button
          v-if="retry"
          type="button"
          class="press shrink-0 font-medium underline underline-offset-2"
          @click="retry()"
        >
          重试
        </button>
      </p>
    </div>
    <div :class="stacked ? '' : 'flex shrink-0 items-center gap-2'">
      <slot />
    </div>
  </div>
</template>
