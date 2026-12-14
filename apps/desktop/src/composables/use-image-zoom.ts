import { computed, ref, type CSSProperties, type Ref } from 'vue'

/** 图片缩放的最小与最大倍率 */
export const ZOOM_MIN = 0.5
export const ZOOM_MAX = 8

interface Point {
  x: number
  y: number
}

export interface ImageZoomOptions {
  /** 预览图片元素，用于把指针坐标换算到图片布局坐标系 */
  imageRef?: Ref<HTMLElement | null>
}

/** 图片预览的缩放与平移：滚轮、双指捏合以指针为锚点，放大后可拖拽 */
export function useImageZoom(options: ImageZoomOptions = {}) {
  const scale = ref(1)
  const offsetX = ref(0)
  const offsetY = ref(0)
  const dragging = ref(false)

  const pointers = new Map<number, Point>()
  let pinchDistance = 0
  let lastPan: Point | null = null
  let lastTapAt = 0
  let lastTap: Point | null = null

  const style = computed<CSSProperties>(() => ({
    transform: `translate3d(${offsetX.value}px, ${offsetY.value}px, 0) scale(${scale.value})`,
    transformOrigin: 'center center',
    touchAction: 'none',
    userSelect: 'none',
    cursor: dragging.value ? 'grabbing' : scale.value > 1.001 ? 'grab' : 'zoom-in',
  }))

  /** 图片未应用变换时的中心在屏幕上的位置 */
  function layoutCenter(): Point {
    const el = options.imageRef?.value
    if (!el || typeof el.getBoundingClientRect !== 'function') return { x: 0, y: 0 }
    const rect = el.getBoundingClientRect()
    return {
      x: rect.left + rect.width / 2 - offsetX.value,
      y: rect.top + rect.height / 2 - offsetY.value,
    }
  }

  /** 限制平移范围，避免图片被拖出视口 */
  function clampPan(): void {
    const el = options.imageRef?.value
    if (!el || typeof el.getBoundingClientRect !== 'function') return
    const rect = el.getBoundingClientRect()
    const limitX = rect.width / 2 + 24
    const limitY = rect.height / 2 + 24
    offsetX.value = Math.max(-limitX, Math.min(limitX, offsetX.value))
    offsetY.value = Math.max(-limitY, Math.min(limitY, offsetY.value))
  }

  /** 把变换复位到原始比例与位置 */
  function resetTransform(): void {
    scale.value = 1
    offsetX.value = 0
    offsetY.value = 0
    dragging.value = false
    lastPan = null
    pinchDistance = 0
    lastTapAt = 0
    lastTap = null
  }

  function reset(): void {
    resetTransform()
    pointers.clear()
  }

  /** 以指针所在位置为锚点缩放，锚点下的图片内容保持不动 */
  function zoomAt(clientX: number, clientY: number, factor: number): void {
    const next = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, scale.value * factor))
    if (next === scale.value) return
    const center = layoutCenter()
    const px = clientX - center.x
    const py = clientY - center.y
    const ratio = next / scale.value
    offsetX.value = px * (1 - ratio) + ratio * offsetX.value
    offsetY.value = py * (1 - ratio) + ratio * offsetY.value
    scale.value = next
    clampPan()
  }

  /** 鼠标滚轮缩放，按 deltaMode 归一化滚动距离 */
  function onWheel(event: WheelEvent): void {
    event.preventDefault()
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? window.innerHeight : 1
    const delta = event.deltaY * unit
    zoomAt(event.clientX, event.clientY, Math.exp(-delta * 0.002))
  }

  function trackedPoints(): Point[] {
    return [...pointers.values()]
  }

  function pinchMetrics(): { distance: number; center: Point } | null {
    const points = trackedPoints()
    if (points.length < 2) return null
    const [a, b] = points
    return {
      distance: Math.hypot(a.x - b.x, a.y - b.y),
      center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
    }
  }

  function onPointerDown(event: PointerEvent): void {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
    options.imageRef?.value?.setPointerCapture?.(event.pointerId)

    if (pointers.size >= 2) {
      pinchDistance = pinchMetrics()?.distance ?? 0
      lastPan = null
      dragging.value = false
      return
    }

    const now = Date.now()
    if (event.pointerType === 'touch' && lastTap) {
      const moved = Math.hypot(event.clientX - lastTap.x, event.clientY - lastTap.y)
      if (now - lastTapAt < 300 && moved < 24) {
        resetTransform()
        return
      }
    }
    lastTapAt = now
    lastTap = { x: event.clientX, y: event.clientY }
    lastPan = { x: event.clientX, y: event.clientY }
    dragging.value = scale.value > 1
  }

  function onPointerMove(event: PointerEvent): void {
    if (!pointers.has(event.pointerId)) return
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY })

    const metrics = pinchMetrics()
    if (metrics) {
      if (pinchDistance > 0 && metrics.distance > 0) {
        zoomAt(metrics.center.x, metrics.center.y, metrics.distance / pinchDistance)
      }
      pinchDistance = metrics.distance
      return
    }

    if (!lastPan || scale.value <= 1) return
    offsetX.value += event.clientX - lastPan.x
    offsetY.value += event.clientY - lastPan.y
    lastPan = { x: event.clientX, y: event.clientY }
    dragging.value = true
    clampPan()
  }

  function onPointerUp(event: PointerEvent): void {
    pointers.delete(event.pointerId)
    if (pointers.size === 0) {
      dragging.value = false
      lastPan = null
      pinchDistance = 0
      return
    }
    pinchDistance = pinchMetrics()?.distance ?? 0
    const first = trackedPoints()[0]
    lastPan = first ? { ...first } : null
  }

  return {
    scale,
    offsetX,
    offsetY,
    dragging,
    style,
    reset,
    resetTransform,
    zoomAt,
    onWheel,
    onPointerDown,
    onPointerMove,
    onPointerUp,
  }
}
