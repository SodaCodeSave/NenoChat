export const RESIZE_HIDE_THRESHOLD = 32
export const RESIZE_REVEAL_THRESHOLD = 48
export const RESIZE_COLLAPSE_THRESHOLD = 160
export const RESIZE_EXPAND_THRESHOLD = 176
export const RESIZE_MAX_WIDTH = 360

/** Keep the width under the pointer during a drag, switching modes at thresholds. */
export function resolveDraggedWidth(rawWidth: number, currentWidth: number): number {
  const width = Math.max(0, Math.min(RESIZE_MAX_WIDTH, rawWidth))
  if (currentWidth === 0) {
    if (width <= RESIZE_REVEAL_THRESHOLD) return 0
    return width < RESIZE_EXPAND_THRESHOLD ? 72 : Math.max(RESIZE_EXPAND_THRESHOLD, width)
  }
  if (currentWidth <= 72) {
    if (width < RESIZE_HIDE_THRESHOLD) return 0
    return width < RESIZE_EXPAND_THRESHOLD ? 72 : Math.max(RESIZE_EXPAND_THRESHOLD, width)
  }
  if (width < RESIZE_HIDE_THRESHOLD) return 0
  return width < RESIZE_COLLAPSE_THRESHOLD ? 72 : Math.max(RESIZE_COLLAPSE_THRESHOLD, width)
}
