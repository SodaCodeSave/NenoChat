<script setup lang="ts">
import Icon from '@/components/ui/Icon.vue'

/** 输入框上方的 GalGame 快捷回复：点一下即发出，候选由服务端按对话生成 */
defineProps<{
  suggestions: string[]
  loading?: boolean
}>()

const emit = defineEmits<{
  (e: 'pick', text: string): void
}>()
</script>

<template>
  <Transition name="fade">
    <div v-if="suggestions.length > 0 || loading" class="px-3 pt-1.5">
      <div class="mb-1 flex items-center gap-1 text-[11px] text-muted">
        <Icon name="sparkles" :size="11" class="text-accent" />
        <span>GalGame 快捷回复</span>
      </div>
      <div class="flex flex-wrap gap-1.5">
        <template v-if="loading && suggestions.length === 0">
          <span
            v-for="index in 2"
            :key="`placeholder-${index}`"
            class="h-[26px] w-20 animate-pulse rounded-full bg-surface-2"
          />
        </template>
        <button
          v-for="(text, index) in suggestions"
          :key="text"
          type="button"
          class="press stagger-rise max-w-full truncate rounded-full border border-line bg-surface-2 px-3 py-[3px] text-[13px] text-text transition-colors hover:border-accent hover:bg-accent-soft hover:text-accent"
          :style="{ '--i': index }"
          :title="text"
          @click="emit('pick', text)"
        >
          {{ text }}
        </button>
      </div>
    </div>
  </Transition>
</template>
