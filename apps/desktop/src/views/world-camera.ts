export interface MapLocationBox {
  x: number
  y: number
  w: number
  h: number
}

export interface CameraView {
  /** 目标地点中心的用户坐标 */
  x: number
  y: number
  scale: number
}

/** 地图的 viewBox 尺寸，镜头换算与 SVG 保持同一套坐标 */
export const MAP_VIEW = { width: 1000, height: 860 }
/** 聚焦地点时的放大倍率：够看清名字与在场的人，又不至于把邻居裁掉 */
export const MAP_FOCUS_SCALE = 1.6

/**
 * 计算镜头：把选中的地点移到 viewBox 中心并放大。
 * 返回的 `transform` 直接写给 `.map-camera`，CSS 负责过渡。
 */
export function cameraFor(location: MapLocationBox | null): CameraView {
  if (!location) return { x: MAP_VIEW.width / 2, y: MAP_VIEW.height / 2, scale: 1 }
  return { x: location.x + location.w / 2, y: location.y + location.h / 2, scale: MAP_FOCUS_SCALE }
}

/** 把镜头中心与倍率换算成 `translate(...) scale(...)`：先把中心点移到视口中心，再围绕它缩放 */
export function cameraTransform(camera: CameraView): string {
  const tx = MAP_VIEW.width / 2 - camera.x * camera.scale
  const ty = MAP_VIEW.height / 2 - camera.y * camera.scale
  return `translate(${tx}px, ${ty}px) scale(${camera.scale})`
}
