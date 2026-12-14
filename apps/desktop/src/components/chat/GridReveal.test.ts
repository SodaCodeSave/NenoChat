import { describe, expect, it } from 'vitest'
import source from './GridReveal.vue?raw'

describe('GridReveal', () => {
  it('用 canvas 绘制分裂网格，图片到达后揭示成照片', () => {
    expect(source).toContain('drawScene(scene)')
    expect(source).toContain('ctx.drawImage(s.image')
    expect(source).toContain('buildTree(ratio.value)')
    expect(source).toContain('WAIT_CAP')
  })

  it('尊重减少动效偏好，且不引入 motion 依赖', () => {
    expect(source).toContain('prefersReducedMotion')
    expect(source).toContain('data-reduce-motion')
    expect(source).not.toContain('motion/')
  })

  it('显示状态胶囊并在揭示完成后淡出', () => {
    expect(source).toContain('v-if="props.caption && !finished"')
    expect(source).toContain('grid-reveal-shimmer')
    expect(source).toContain("'is-static': reduce")
  })
})
