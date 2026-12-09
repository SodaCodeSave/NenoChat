import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { describe, expect, it } from 'vitest'
import ThinkingAnimation from './ThinkingAnimation.vue'
import type { ThinkingAnimationStyle } from '@/stores/ui'

async function render(variant: ThinkingAnimationStyle): Promise<string> {
  return renderToString(
    createSSRApp({
      render: () => h(ThinkingAnimation, { variant }),
    }),
  )
}

describe('ThinkingAnimation 真实渲染', () => {
  it.each([
    ['wave', 'thinking-wave-bar', 5],
    ['dots', 'thinking-dot', 3],
    ['particles', 'thinking-particle', 6],
    ['matrix', 'thinking-matrix-cell', 9],
  ] as const)('%s 渲染 %i 个动画元素', async (variant, cls, count) => {
    const html = await render(variant)
    expect(html.match(new RegExp(cls, 'g'))?.length ?? 0).toBeGreaterThanOrEqual(count)
    expect(html).toContain('role="status"')
    expect(html).toContain('aria-label="AI 正在思考"')
  })

  it('四种样式互不相同', async () => {
    const htmls = await Promise.all(
      (['wave', 'dots', 'particles', 'matrix'] as const).map(render),
    )
    expect(new Set(htmls).size).toBe(4)
  })

  it('波浪条保留中间高两边低的五档高度', async () => {
    const html = await render('wave')
    for (const height of [7, 13, 19]) {
      expect(html).toContain(`height:${height}px`)
    }
  })

  it('粒子带双向偏移，从外围向中心汇聚', async () => {
    const html = await render('particles')
    expect(html).toContain('--tx:-9px')
    expect(html).toContain('--ty:-9px')
    expect(html).toContain('--ty:6px')
  })

  it('矩阵按九宫格错峰点亮', async () => {
    const html = await render('matrix')
    for (const delay of [0, 120, 240, 360, 480]) {
      expect(html).toContain(`animation-delay:${delay}ms`)
    }
  })

  it('默认样式为波浪条', async () => {
    const html = await renderToString(createSSRApp(ThinkingAnimation))
    expect(html).toContain('thinking-wave-bar')
  })
})
