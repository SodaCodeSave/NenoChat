import { describe, expect, it } from 'vitest'
import listSource from './MessageList.vue?raw'

describe('新消息曲线贴底', () => {
  it('贴底滚动走自绘曲线，不用原生 smooth', () => {
    expect(listSource).toContain("import { createCurveScroller } from '@/composables/curve-scroll'")
    expect(listSource).toContain('curve.to(() => el.scrollHeight)')
    expect(listSource).not.toContain('scrollTo({ top: el.scrollHeight')
  })

  it('新消息到达都走曲线，首屏与切会话才直接到位', () => {
    expect(listSource).toContain('scrollToBottom((prev ?? 0) > 0)')
    expect(listSource).toContain('scrollToBottom(false)')
  })

  it('减少动效时退化为即时滚动', () => {
    expect(listSource).toContain('if (!smooth || prefersReducedMotion())')
  })

  it('曲线期间挡住测量补偿的硬跳', () => {
    expect(listSource).toContain('if (stickBottom.value && !curve.isActive())')
    expect(listSource).toContain('if (curve.isActive()) return')
    expect(listSource).toContain('stickBottom.value = isNearBottom() || curve.isActive()')
  })

  it('内容自己在长高时只挪落点，不重启曲线', () => {
    expect(listSource).toContain('curve.update(() => el.scrollHeight)')
    expect(listSource).toContain('if (stickBottom.value) followBottom()')
  })

  it('用户主动滚动时立刻交还控制权', () => {
    expect(listSource).toContain('@wheel.passive="cancelEasing"')
    expect(listSource).toContain('@touchstart.passive="cancelEasing"')
    expect(listSource).toContain('curve.stop()')
    expect(listSource).toContain('if (curve.isActive() && el.scrollTop < lastScrollTop - 2) cancelEasing()')
  })

  it('卸载时清理待执行的帧', () => {
    expect(listSource).toContain('curve.destroy()')
  })
})

describe('可视区尺寸变化后保持贴底', () => {
  it('用 ResizeObserver 盯住滚动容器，键盘弹起只改盒子尺寸不触发滚动', () => {
    expect(listSource).toContain('viewportObserver = new ResizeObserver(onViewportResize)')
    expect(listSource).toContain('viewportObserver.observe(el)')
  })

  it('高度变化时重新测量窗口并刷新视口高度', () => {
    expect(listSource).toMatch(/function onViewportResize[\s\S]*?viewportHeight\.value = height/)
    expect(listSource).toMatch(/function onViewportResize[\s\S]*?scheduleMeasure\(\)/)
  })

  it('贴着底部时把被键盘挤下去的消息拉回来', () => {
    expect(listSource).toMatch(
      /function onViewportResize[\s\S]*?if \(changed && stickBottom\.value\) requestAnimationFrame\(pinToBottom\)/,
    )
  })

  it('卸载时断开观察器', () => {
    expect(listSource).toContain('viewportObserver?.disconnect()')
  })
})
