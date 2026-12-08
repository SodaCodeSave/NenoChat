import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCurveScroller, curveDuration, easeOutCubic } from './curve-scroll'

/** 假时钟：自己驱动 rAF，逐帧校验位置而不是只看终点 */
let clock = 0
let queue: Array<{ id: number; cb: FrameRequestCallback }> = []
let nextId = 1

/** 每帧写进 scrollTop 的位置，用来检查有没有跳帧或回头 */
let samples: number[] = []

function fakeScroller(contentHeight = 2000, clientHeight = 400) {
  const el = {
    clientHeight,
    top: 0,
    get scrollTop() {
      return this.top
    },
    set scrollTop(value: number) {
      this.top = value
      samples.push(value)
    },
    get scrollHeight() {
      return contentHeight
    },
  }
  return {
    el: el as unknown as HTMLElement,
    grow(px: number) {
      contentHeight += px
    },
    get top() {
      return el.top
    },
  }
}

function advance(ms: number): void {
  const end = clock + ms
  // 固定 16ms 一步：不足一帧的零头也按整帧走，避免把「半帧位移」当成真实的帧间距
  while (clock < end) {
    clock += 16
    const pending = queue
    queue = []
    for (const item of pending) item.cb(clock)
  }
}

beforeEach(() => {
  clock = 0
  queue = []
  nextId = 1
  samples = []
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    const id = nextId
    nextId += 1
    queue.push({ id, cb })
    return id
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    queue = queue.filter((item) => item.id !== id)
  })
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('缓动曲线', () => {
  it('ease-out 立方：起步快、收尾慢，且单调递增', () => {
    expect(easeOutCubic(0)).toBe(0)
    expect(easeOutCubic(1)).toBe(1)
    expect(easeOutCubic(0.5)).toBeGreaterThan(0.5)

    let previous = 0
    for (let step = 1; step <= 20; step += 1) {
      const value = easeOutCubic(step / 20)
      expect(value).toBeGreaterThan(previous)
      previous = value
    }
  })

  it('时长随距离增长，并被上下限夹住', () => {
    expect(curveDuration(10)).toBe(180)
    expect(curveDuration(4000)).toBe(620)
    expect(curveDuration(800)).toBeGreaterThan(curveDuration(300))
  })

  it('有速度时按起步斜率反解时长，保证速度连续', () => {
    // 3 * 距离 / 时长 = 当前速度 → 时长 = 3d/v
    expect(curveDuration(600, 3)).toBeCloseTo(600)
    expect(curveDuration(600, 6)).toBeCloseTo(300)
  })
})

describe('曲线滚动', () => {
  it('逐帧推进到目标，不越界也不回头', () => {
    const scroller = fakeScroller()
    const onSettle = vi.fn()
    const curve = createCurveScroller(() => scroller.el, { onSettle })

    curve.to(1200)
    expect(curve.isActive()).toBe(true)
    advance(1000)

    expect(curve.isActive()).toBe(false)
    expect(onSettle).toHaveBeenCalledTimes(1)
    expect(scroller.top).toBe(1200)
    expect(samples.length).toBeGreaterThan(4)

    let previous = -1
    for (const value of samples) {
      expect(value).toBeLessThanOrEqual(1200)
      expect(value).toBeGreaterThanOrEqual(previous)
      previous = value
    }
    // ease-out：第一帧走得比最后一帧多
    const firstStep = samples[1]! - samples[0]!
    const lastStep = samples[samples.length - 1]! - samples[samples.length - 2]!
    expect(firstStep).toBeGreaterThan(lastStep)
  })

  it('动画中落点变化时带着当前速度续跑，不突然跳帧', () => {
    const scroller = fakeScroller()
    const curve = createCurveScroller(() => scroller.el)

    curve.to(() => scroller.el.scrollHeight)
    advance(200)
    const before = samples.at(-1)!
    const previousStep = before - samples.at(-2)!
    const mark = samples.length

    // 又来一条新消息：目标往下挪 400px
    scroller.grow(400)
    curve.to(() => scroller.el.scrollHeight)
    advance(16)

    const retargetStep = samples[mark]! - before
    // 速度连续：接手这一帧的位移与上一帧同量级，不是从零重新加速
    expect(retargetStep).toBeGreaterThan(previousStep * 0.5)
    expect(retargetStep).toBeLessThan(previousStep * 2)

    advance(1000)
    expect(scroller.top).toBe(2000)
  })

  it('小幅漂移只挪落点，不重设起点', () => {
    const scroller = fakeScroller()
    const settleAt: number[] = []
    const curve = createCurveScroller(() => scroller.el, {
      onSettle: () => settleAt.push(clock),
    })

    curve.to(() => scroller.el.scrollHeight)
    advance(160)
    // 测量收敛带来 10px 的落点漂移（小于 drift），不该让动画从头再跑一遍
    scroller.grow(10)
    curve.to(() => scroller.el.scrollHeight)

    advance(800)
    expect(settleAt).toHaveLength(1)
    // 按第一段的节奏收尾（620ms 上限附近），而不是从 160ms 处重新起跑
    expect(settleAt[0]).toBeGreaterThanOrEqual(560)
    expect(settleAt[0]).toBeLessThanOrEqual(660)
    expect(scroller.top).toBe(1610)
  })

  it('被打断后立刻停手，不再抢回滚动位置', () => {
    const scroller = fakeScroller()
    const onInterrupt = vi.fn()
    const curve = createCurveScroller(() => scroller.el, { onInterrupt })

    curve.to(1200)
    advance(100)
    const stopped = scroller.top

    curve.stop()
    expect(curve.isActive()).toBe(false)
    expect(onInterrupt).toHaveBeenCalledTimes(1)

    advance(1000)
    expect(scroller.top).toBe(stopped)
    expect(queue.length).toBe(0)
  })

  it('已经在目标位置时不启动动画', () => {
    const scroller = fakeScroller()
    const onSettle = vi.fn()
    const curve = createCurveScroller(() => scroller.el, { onSettle })

    curve.to(0)
    expect(curve.isActive()).toBe(false)
    expect(onSettle).not.toHaveBeenCalled()
    expect(queue.length).toBe(0)
  })

  it('闲置时 update 直接到位，动画中只挪落点', () => {
    const scroller = fakeScroller()
    const curve = createCurveScroller(() => scroller.el)

    curve.update(() => scroller.el.scrollHeight)
    expect(scroller.top).toBe(1600)

    scroller.el.scrollTop = 200
    samples = []
    curve.to(1000)
    advance(100)
    scroller.grow(300)
    curve.update(() => scroller.el.scrollHeight)
    // 没有重启曲线：还是同一段动画在跑，逐帧继续往下走
    expect(curve.isActive()).toBe(true)
    advance(1000)
    expect(scroller.top).toBe(1900)
  })

  it('目标超出可滚动范围时夹到最大位置', () => {
    const scroller = fakeScroller(1000, 400)
    const curve = createCurveScroller(() => scroller.el)

    curve.to(9999)
    advance(1000)
    expect(scroller.top).toBe(600)
  })

  it('destroy 清掉待执行的帧', () => {
    const scroller = fakeScroller()
    const curve = createCurveScroller(() => scroller.el)

    curve.to(1200)
    advance(100)
    curve.destroy()
    expect(curve.isActive()).toBe(false)
    expect(queue.length).toBe(0)
  })
})
