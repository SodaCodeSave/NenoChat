import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import { onAppForegroundChange } from '@/platform/system-notification'
import { syncFromServer } from '@/app/workspace'
import { useAuthStore } from './auth'

/** 退避序列：连不上时最长 30 秒一轮，网络恢复后一轮就能自愈 */
const BACKOFF_STEPS = [1000, 2000, 4000, 8000, 15000, 30000]

/**
 * 离线态下的登录恢复。
 * 进入离线态就开始按退避无限重试，只有登录成功或服务端确认凭证失效才停；
 * 应用回到前台时立刻补一次，不必等退避定时器。
 */
export const useRecoveryStore = defineStore('recovery', () => {
  const active = ref(false)
  const attempt = ref(0)
  const lastError = ref<string | null>(null)

  let timer: ReturnType<typeof setTimeout> | null = null
  let initialized = false
  let ticking = false

  function clearTimer(): void {
    if (timer) clearTimeout(timer)
    timer = null
  }

  function schedule(): void {
    clearTimer()
    const step = BACKOFF_STEPS[Math.min(attempt.value, BACKOFF_STEPS.length - 1)]!
    timer = setTimeout(() => {
      timer = null
      void tick()
    }, step)
  }

  function stop(): void {
    active.value = false
    clearTimer()
  }

  async function tick(): Promise<void> {
    if (ticking) return
    const auth = useAuthStore()
    if (!auth.isOffline) {
      stop()
      return
    }

    ticking = true
    try {
      const verdict = await auth.recoverSession()
      if (verdict === 'ok') {
        attempt.value = 0
        lastError.value = null
        stop()
        // 登录态已恢复：补齐列表、预载消息并接上实时通道
        syncFromServer()
        return
      }
      if (verdict === 'auth') {
        // 凭证确实失效：清会话后回登录页，不再空转重试
        stop()
        return
      }
      attempt.value += 1
      lastError.value = auth.restoreError
      schedule()
    } finally {
      ticking = false
    }
  }

  /** 用户点「立即重试」：不等退避，马上来一轮 */
  async function retryNow(): Promise<void> {
    if (!useAuthStore().isOffline) return
    clearTimer()
    active.value = true
    await tick()
  }

  function init(): void {
    if (initialized) return
    initialized = true

    watch(
      () => useAuthStore().isOffline,
      (offline) => {
        if (!offline) {
          stop()
          return
        }
        if (active.value) return
        active.value = true
        attempt.value = 0
        schedule()
      },
      { immediate: true },
    )

    // 手机退到后台后定时器会被系统冻结，回前台立刻补一次
    onAppForegroundChange((foreground) => {
      if (foreground && useAuthStore().isOffline) void retryNow()
    })
  }

  return { active, attempt, lastError, init, stop, retryNow }
})
