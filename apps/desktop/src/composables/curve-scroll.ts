/**
 * 曲线滚动：自己用 rAF 插值写 scrollTop，而不是交给 el.scrollTo({ behavior: 'smooth' })。
 *
 * 原生平滑滚动的曲线和时长由浏览器决定，动画途中再次调用会从当前位置重新起跑，
 * 连续到达的新消息就表现为一顿一顿。这里用 ease-out 立方曲线，并且做到两点：
 * 1. 时长按剩余距离自适应，短距离不磨蹭、长距离不拖沓；
 * 2. 目标在中途变化时，按「当前速度」反解新时长，让接手的那一帧速度连续，看不到突兀的加减速。
 */

/** 目标位置：可传函数，逐帧求值以跟随正在长高的内容 */
type TargetSource = number | (() => number)

export interface CurveScrollOptions {
  /** 最短动画时长，位移更小时直接到位更干脆 */
  minDuration?: number
  /** 最长动画时长，远距离跳转不能拖到用户以为卡死 */
  maxDuration?: number
  /** 每像素追加的时长 */
  msPerPixel?: number
  /** 与目标的距离小于该值时视为到达 */
  tolerance?: number
  /** 目标变化小于该值时只挪落点，不重设起点 */
  drift?: number
  /** 到达终点 */
  onSettle?: () => void
  /** 主动中断（用户抢走滚动权） */
  onInterrupt?: () => void
}

export interface CurveScroller {
  /** 平滑滚到目标；动画中目标发生明显变化时会带着当前速度续跑 */
  to(target: TargetSource): void
  /** 只更新落点，不重设起点（内容在动画中持续长高时用） */
  update(target: TargetSource): void
  /** 立刻中断，把滚动权交还用户 */
  stop(): void
  /** 是否正在动画 */
  isActive(): boolean
  /** 卸载时清理帧 */
  destroy(): void
}

const DEFAULTS = {
  minDuration: 180,
  maxDuration: 620,
  msPerPixel: 0.3,
  tolerance: 0.5,
  drift: 16,
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/** ease-out 立方：起步快、收尾慢，长距离滚动不显得机械 */
export function easeOutCubic(t: number): number {
  return 1 - (1 - t) ** 3
}

/**
 * 动画时长：默认随距离线性增长；若手上还有速度，按 ease-out 起步斜率 3 反解，
 * 让新一段动画的起始速度正好接上旧的一段。
 */
export function curveDuration(
  distance: number,
  speed = 0,
  options: Pick<CurveScrollOptions, 'minDuration' | 'maxDuration' | 'msPerPixel'> = {},
): number {
  const min = options.minDuration ?? DEFAULTS.minDuration
  const max = options.maxDuration ?? DEFAULTS.maxDuration
  const msPerPixel = options.msPerPixel ?? DEFAULTS.msPerPixel
  // 速度单位是 px/ms；太小的速度没有接续价值，按距离算更稳
  if (speed > 0.02) return clamp((3 * distance) / speed, min, max)
  return clamp(160 + distance * msPerPixel, min, max)
}

export function createCurveScroller(
  resolveElement: () => HTMLElement | null,
  options: CurveScrollOptions = {},
): CurveScroller {
  const minDuration = options.minDuration ?? DEFAULTS.minDuration
  const maxDuration = options.maxDuration ?? DEFAULTS.maxDuration
  const msPerPixel = options.msPerPixel ?? DEFAULTS.msPerPixel
  const tolerance = options.tolerance ?? DEFAULTS.tolerance
  const drift = options.drift ?? DEFAULTS.drift

  let frame = 0
  let active = false
  let source: TargetSource = 0
  let from = 0
  let goal = 0
  let startedAt = 0
  let duration = 0
  /** 上一帧的落点与时间，用来求当前速度 */
  let lastPos = 0
  let lastAt = 0
  let speed = 0

  function clearFrame(): void {
    if (frame) cancelAnimationFrame(frame)
    frame = 0
  }

  function targetOf(el: HTMLElement): number {
    const raw = typeof source === 'function' ? source() : source
    return clamp(raw, 0, Math.max(0, el.scrollHeight - el.clientHeight))
  }

  function settle(): void {
    if (!active) return
    active = false
    speed = 0
    clearFrame()
    const el = resolveElement()
    if (el) el.scrollTop = goal
    options.onSettle?.()
  }

  function tick(now: number): void {
    frame = 0
    const el = resolveElement()
    if (!el || !active) {
      active = false
      return
    }

    // 逐帧重取落点：动画期间内容长高时自动跟着走，不会停在旧位置
    goal = targetOf(el)
    const progress = duration > 0 ? clamp((now - startedAt) / duration, 0, 1) : 1
    const pos = from + (goal - from) * easeOutCubic(progress)
    const elapsed = now - lastAt
    if (elapsed > 0) speed = Math.max(0, (pos - lastPos) / elapsed)
    lastPos = pos
    lastAt = now

    el.scrollTop = pos

    if (progress >= 1 || Math.abs(goal - pos) <= tolerance) {
      settle()
      return
    }
    frame = requestAnimationFrame(tick)
  }

  function start(el: HTMLElement, target: number): void {
    clearFrame()
    const current = el.scrollTop
    const distance = target - current

    if (Math.abs(distance) <= tolerance) {
      const wasActive = active
      active = false
      speed = 0
      el.scrollTop = target
      if (wasActive) options.onSettle?.()
      return
    }

    from = current
    goal = target
    lastPos = current
    startedAt = performance.now()
    lastAt = startedAt
    duration = curveDuration(Math.abs(distance), speed, { minDuration, maxDuration, msPerPixel })
    active = true
    frame = requestAnimationFrame(tick)
  }

  return {
    to(target) {
      const el = resolveElement()
      if (!el) return
      source = target
      const next = targetOf(el)
      if (!active) {
        start(el, next)
        return
      }
      // 小幅漂移（内容长高、测量收敛）只挪落点；重设起点会让曲线每帧重新起跑
      if (Math.abs(next - goal) <= drift) {
        goal = next
        return
      }
      start(el, next)
    },

    update(target) {
      const el = resolveElement()
      if (!el) return
      source = target
      if (active) {
        goal = targetOf(el)
        return
      }
      el.scrollTop = targetOf(el)
    },

    stop() {
      if (!active) return
      active = false
      speed = 0
      clearFrame()
      options.onInterrupt?.()
    },

    isActive() {
      return active
    },

    destroy() {
      active = false
      speed = 0
      clearFrame()
    },
  }
}
