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
    expect(listSource).toContain('if (el && compensate !== 0 && !stickBottom.value && !curve.isActive())')
    expect(listSource).toContain('if (curve.isActive()) return')
    expect(listSource).toContain('const near = isNearBottom() || curve.isActive()')
  })

  it('内容自己在长高时只挪落点，不重启曲线', () => {
    expect(listSource).toContain('curve.update(() => el.scrollHeight)')
    expect(listSource).toContain('if (stickBottom.value) followBottom()')
  })

  it('用户主动滚动时立刻交还控制权', () => {
    expect(listSource).toContain('@wheel.passive="cancelEasing"')
    expect(listSource).toContain('@touchstart.passive="cancelEasing"')
    expect(listSource).toContain('curve.stop()')
    expect(listSource).toContain('if (curve.isActive() && top < lastScrollTop - 2) cancelEasing()')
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

  it('高度变化时同步渲染窗口并刷新视口高度', () => {
    expect(listSource).toMatch(/function onViewportResize[\s\S]*?viewportHeight\.value = height/)
    expect(listSource).toMatch(/function onViewportResize[\s\S]*?syncRange\(\)/)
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

describe('虚拟滚动流畅性', () => {
  it('滚动位置不进响应式，只在渲染窗口真的变化时才更新状态', () => {
    expect(listSource).not.toContain('const scrollTop = ref(')
    expect(listSource).toContain('let scrollPos = 0')
    expect(listSource).toContain('if (next.start === current.start && next.end === current.end) return')
    expect(listSource).toContain('renderRange.value = next')
  })

  it('滚动回调里不做同步测量', () => {
    expect(listSource).not.toContain('scheduleMeasure')
    expect(listSource).not.toContain('querySelectorAll')
    expect(listSource).toContain('rowObserver = new ResizeObserver(onRowResize)')
    expect(listSource).toContain('v-observe-row')
  })

  it('视口上方的行高变化补偿滚位，避免滚动时内容跳动', () => {
    expect(listSource).toContain('if (index < pivot) compensate += height - prev')
    expect(listSource).toContain('el.scrollTop += compensate')
  })

  it('行回调与引用摘要保持稳定，父级因窗口变化重渲染时不拖着整行子组件更新', () => {
    expect(listSource).toContain('@reply="onReply"')
    expect(listSource).toContain(':reply="row.reply"')
    expect(listSource).toContain(':can-edit="row.canEdit"')
    expect(listSource).not.toContain(':reply="replyViewOf(row.message)"')
  })

  it('历史行与流式占位行分开计算，出字增量不重建历史行对象', () => {
    expect(listSource).toContain('const historyRows = computed<Row[]>(() => {')
    expect(listSource).toContain('const output = historyRows.value.slice()')
    expect(listSource).toContain('key: STREAMING_MESSAGE_ID')
  })

  it('行高回调只收集尺寸，回写高度与滚动补偿推迟到下一帧，避免 ResizeObserver 通知循环', () => {
    const onRowResizeBody = listSource.slice(
      listSource.indexOf('function onRowResize('),
      listSource.indexOf('function flushRowResizes('),
    )
    expect(onRowResizeBody).toContain('pendingRowHeights.set(key, height)')
    expect(onRowResizeBody).toContain('requestAnimationFrame(flushRowResizes)')
    expect(onRowResizeBody).not.toContain('heights.value = next')
    expect(onRowResizeBody).not.toContain('el.scrollTop += compensate')

    const flushBody = listSource.slice(
      listSource.indexOf('function flushRowResizes('),
      listSource.indexOf('if (typeof ResizeObserver'),
    )
    expect(flushBody).toContain('pendingRowHeights.clear()')
    expect(flushBody).toContain('heights.value = next')
    expect(flushBody).toContain('el.scrollTop += compensate')
  })

  it('视口回调里的窗口刷新同样推迟到下一帧，避免在 RO 回调中改写布局', () => {
    expect(listSource).toMatch(
      /function onViewportResize\(\): void \{[\s\S]*?requestAnimationFrame\(\(\) => \{[\s\S]*?viewportHeight\.value = height[\s\S]*?syncRange\(\)[\s\S]*?\n  \}\)\n\}/,
    )
    expect(listSource).toContain('cancelAnimationFrame(rowResizeRaf)')
    expect(listSource).toContain('cancelAnimationFrame(viewportResizeRaf)')
  })
})
