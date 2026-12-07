import { computed, ref } from 'vue'
import { defineStore } from 'pinia'

/**
 * 设置页统一保存状态。
 * 开关与分段控件即时保存，成功不打扰、失败必须显性可见并可重试。
 */
export const useSettingsStatusStore = defineStore('settings-status', () => {
  const pending = ref(0)
  const failure = ref<{ message: string; retry: (() => void) | null } | null>(null)
  const savedAt = ref(0)

  let savedTimer = 0

  const saving = computed(() => pending.value > 0)
  const saved = computed(() => savedAt.value > 0)

  function clearSavedTimer(): void {
    if (savedTimer) {
      window.clearTimeout(savedTimer)
      savedTimer = 0
    }
  }

  function begin(): void {
    pending.value += 1
    savedAt.value = 0
    clearSavedTimer()
  }

  function end(): void {
    pending.value = Math.max(0, pending.value - 1)
  }

  function succeed(): void {
    end()
    failure.value = null
    savedAt.value = Date.now()
    clearSavedTimer()
    savedTimer = window.setTimeout(() => {
      savedAt.value = 0
      savedTimer = 0
    }, 1200)
  }

  function fail(message: string, retry?: () => void): void {
    end()
    savedAt.value = 0
    clearSavedTimer()
    failure.value = { message, retry: retry ?? null }
  }

  function retry(): void {
    const run = failure.value?.retry ?? null
    failure.value = null
    run?.()
  }

  function dismiss(): void {
    failure.value = null
  }

  function reset(): void {
    clearSavedTimer()
    pending.value = 0
    failure.value = null
    savedAt.value = 0
  }

  return { pending, failure, savedAt, saving, saved, begin, end, succeed, fail, retry, dismiss, reset }
})
