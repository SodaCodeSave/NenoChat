export interface PopoverRect {
  left: number
  top: number
  width: number
  height: number
}

/**
 * 浮层从触发位置（光标 / 按钮）展开时用的 `transform-origin`。
 * 锚点落在浮层内取相对坐标，落在外面夹到最近的边，避免总是从中心缩放。
 */
export function popoverOrigin(anchorX: number, anchorY: number, rect: PopoverRect): string {
  const x = Math.round(Math.min(Math.max(anchorX - rect.left, 0), rect.width))
  const y = Math.round(Math.min(Math.max(anchorY - rect.top, 0), rect.height))
  return `${x}px ${y}px`
}
