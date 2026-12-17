<script setup lang="ts">
import Icon from '../Icon.vue'
import { useSettingsStatusStore } from '@/stores/settings-status'

const status = useSettingsStatusStore()
</script>

<template>
  <Transition
    enter-active-class="transition duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]"
    leave-active-class="transition duration-150 ease-in"
    enter-from-class="opacity-0 translate-y-1"
    leave-to-class="opacity-0"
  >
    <div
      v-if="status.saving || status.failure || status.saved"
      class="pointer-events-none absolute inset-x-0 bottom-3 z-20 flex justify-center px-4"
    >
      <div
        class="pointer-events-auto flex max-w-full items-center gap-2 rounded-full px-3 py-1.5 text-[12px] shadow-[var(--field-shadow)]"
        :class="status.failure ? 'bg-[var(--field-bg)] text-danger' : 'bg-[var(--field-bg)] text-muted'"
        role="status"
        aria-live="polite"
      >
        <template v-if="status.failure">
          <Icon name="close" :size="12" class="shrink-0" />
          <span class="min-w-0 truncate">{{ status.failure.message }}</span>
          <button
            v-if="status.failure.retry"
            type="button"
            class="shrink-0 underline underline-offset-2 hover:text-text-strong"
            @click="status.retry()"
          >
            重试
          </button>
          <button
            type="button"
            class="grid h-4 w-4 shrink-0 place-items-center rounded-full text-muted hover:text-text"
            aria-label="关闭提示"
            @click="status.dismiss()"
          >
            <Icon name="close" :size="10" />
          </button>
        </template>
        <template v-else-if="status.saving">
          <span class="h-2.5 w-2.5 shrink-0 animate-spin rounded-full border border-current border-t-transparent" />
          <span class="shrink-0">保存中…</span>
        </template>
        <template v-else>
          <Icon name="check" :size="12" class="shrink-0 text-success" />
          <span class="shrink-0">已保存</span>
        </template>
      </div>
    </div>
  </Transition>
</template>
