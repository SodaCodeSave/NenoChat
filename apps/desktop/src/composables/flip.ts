import { nextTick, watch, type Ref } from 'vue'
import { prefersReducedMotion } from './motion'

/** 列表重排的位移时长与曲线，和 `--dur-reorder` / `--ease-page` 保持一致 */
export const FLIP_DURATION = 260
export const FLIP_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)'

/** 对比重排前后的顶部坐标，返回需要补位移动画的行 */
export function computeFlipMoves(
  before: ReadonlyMap<string, number>,
  after: ReadonlyMap<string, number>,
): Array<{ id: string; dy: number }> {
  const moves: Array<{ id: string; dy: number }> = []
  for (const [id, nextTop] of after) {
    const prevTop = before.get(id)
    if (prevTop === undefined) continue
    const dy = prevTop - nextTop
    if (Math.abs(dy) < 1) continue
    moves.push({ id, dy })
  }
  return moves
}

/**
 * 列表重排后补一段位移动画（FLIP）：DOM 更新前记旧位置，更新后从旧位置滑回新位置。
 * 列表项必须有 `data-flip-id`（可用 options.attr 改名）；减少动效或环境不支持 WAAPI 时跳过。
 */
export function useFlipReorder(
  container: Ref<HTMLElement | null>,
  ids: () => string[],
  options: { attr?: string } = {},
): void {
  const attr = options.attr ?? 'data-flip-id'

  function measure(): Map<string, { el: HTMLElement; top: number }> {
    const root = container.value
    const map = new Map<string, { el: HTMLElement; top: number }>()
    if (!root) return map
    root.querySelectorAll<HTMLElement>(`[${attr}]`).forEach((el) => {
      const id = el.getAttribute(attr)
      if (!id) return
      const rect = el.getBoundingClientRect()
      // 尚未布局（测试环境、display:none）的元素不参与
      if (rect.width === 0 && rect.height === 0) return
      map.set(id, { el, top: rect.top })
    })
    return map
  }

  // 默认 flush 为 pre：回调跑在 DOM 打补丁之前，量到的是旧位置
  watch(ids, async (next, prev) => {
    if (!prev || next.join('|') === prev.join('|')) return
    const before = measure()
    await nextTick()
    const root = container.value
    if (!root || before.size === 0 || prefersReducedMotion()) return
    if (typeof root.animate !== 'function') return

    const after = new Map<string, { el: HTMLElement; top: number }>()
    root.querySelectorAll<HTMLElement>(`[${attr}]`).forEach((el) => {
      const id = el.getAttribute(attr)
      if (!id) return
      const rect = el.getBoundingClientRect()
      if (rect.width === 0 && rect.height === 0) return
      after.set(id, { el, top: rect.top })
    })

    const beforeTops = new Map([...before].map(([id, entry]) => [id, entry.top] as const))
    const afterTops = new Map([...after].map(([id, entry]) => [id, entry.top] as const))
    for (const move of computeFlipMoves(beforeTops, afterTops)) {
      const el = before.get(move.id)?.el
      if (!el || !el.isConnected) continue
      el.animate(
        [{ transform: `translateY(${move.dy}px)` }, { transform: 'translateY(0)' }],
        { duration: FLIP_DURATION, easing: FLIP_EASING },
      )
    }
  })
}
