import { ref } from 'vue'
import { imageGenerationApi } from '@/api/image-generation'

/** 网格揭示动画开关：跨组件共享，并与服务端设置保持同步 */
const enabled = ref(false)
let loaded = false
let pending: Promise<void> | null = null

export function useImageReveal() {
  function ensureLoaded(): Promise<void> {
    if (loaded) return Promise.resolve()
    if (pending) return pending
    pending = imageGenerationApi
      .load()
      .then((data) => {
        enabled.value = data.settings.revealAnimation
        loaded = true
      })
      .catch(() => {})
      .finally(() => {
        pending = null
      })
    return pending
  }

  function apply(value: boolean): void {
    enabled.value = value
    loaded = true
  }

  return { enabled, ensureLoaded, apply }
}
