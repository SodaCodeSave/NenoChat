/** Limit map markers to a single row inside the location; the roster carries the rest. */
export function layoutActors<T>(actors: T[], location: { x: number; y: number; w: number; h: number }) {
  const step = 48
  const count = Math.min(actors.length, 4, Math.max(1, Math.floor(location.w / step)))
  const centerX = Math.max(24, Math.min(976, location.x + location.w / 2))
  const centerY = Math.max(24, Math.min(836, location.y + location.h / 2))
  const left = Math.max(24, Math.min(976 - (count - 1) * step, centerX - (count - 1) * step / 2))
  return { markers: actors.slice(0, count).map((actor, i) => ({ actor, x: left + i * step, y: centerY })), overflow: actors.length - count }
}
