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
    expect(listSource).toContain('if (stickBottom && !curve.isActive())')
    expect(listSource).toContain('if (curve.isActive()) return')
    expect(listSource).toContain('stickBottom = isNearBottom() || curve.isActive()')
  })

  it('内容自己在长高时只挪落点，不重启曲线', () => {
    expect(listSource).toContain('curve.update(() => el.scrollHeight)')
    expect(listSource).toContain('if (stickBottom) followBottom()')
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
