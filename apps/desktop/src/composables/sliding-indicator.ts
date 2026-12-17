import { computed, nextTick, onBeforeUnmount, onMounted, reactive, watch, type Ref } from 'vue'

/**
 * 独立的滑动高亮层：按容器内匹配元素的实际矩形定位，
 * 选中项变化、容器尺寸变化或内容延迟挂载时都会重新测量。
 */
export function useSlidingIndicator(
  container: Ref<HTMLElement | null>,
  selector = '[data-active="true"]',
  watchSource?: () => unknown,
) {
  const state = reactive({ visible: false, ready: false, x: 0, y: 0, w: 0, h: 0 })
  let observer: ResizeObserver | null = null

  const style = computed(() => ({
    width: `${state.w}px`,
    height: `${state.h}px`,
    transform: `translate3d(${state.x}px, ${state.y}px, 0)`,
  }))

  function measure(): void {
    const root = container.value
    const active = root?.querySelector<HTMLElement>(selector)
    if (!root || !active || active.offsetWidth === 0) {
      state.visible = false
      return
    }
    state.x = active.offsetLeft
    state.y = active.offsetTop
    state.w = active.offsetWidth
    state.h = active.offsetHeight
    state.visible = true
  }

  function observe(): void {
    if (observer || typeof ResizeObserver === 'undefined' || !container.value) return
    observer = new ResizeObserver(() => measure())
    observer.observe(container.value)
  }

  onMounted(() => {
    observe()
    requestAnimationFrame(() => {
      measure()
      state.ready = true
    })
  })

  onBeforeUnmount(() => {
    observer?.disconnect()
    observer = null
  })

  watch(
    container,
    async () => {
      observe()
      await nextTick()
      measure()
    },
    { flush: 'post' },
  )

  if (watchSource) {
    watch(
      watchSource,
      async () => {
        await nextTick()
        observe()
        measure()
      },
      { immediate: true },
    )
  }

  return { state, style, measure }
}
