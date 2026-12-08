import { describe, expect, it } from 'vitest'
import listSource from './MessageList.vue?raw'

describe('新消息曲线贴底', () => {
  it('只有他人的新消息到达才走曲线', () => {
    expect(listSource).toContain(
      "import { hasIncomingMessage } from '@/composables/chat-scroll'",
    )
    expect(listSource).toContain('scrollToBottom(incoming && (prev ?? 0) > 0)')
  })

  it('减少动效时退化为即时滚动', () => {
    expect(listSource).toContain("const behavior = smooth ? smoothScrollBehavior() : 'auto'")
  })

  it('曲线期间挡住测量补偿的硬跳', () => {
    expect(listSource).toContain('if (stickBottom && !easingToBottom)')
    expect(listSource).toContain('if (easingToBottom) return')
    expect(listSource).toContain('stickBottom = nearBottom || easingToBottom')
    expect(listSource).toContain('if (easingToBottom) easeTimer = window.setTimeout(finishEasing, 700)')
    expect(listSource).toContain('if (!el || !isNearBottom()) return')
  })

  it('用户主动滚动时立刻交还控制权', () => {
    expect(listSource).toContain('@wheel.passive="cancelEasing"')
    expect(listSource).toContain('@touchstart.passive="cancelEasing"')
    expect(listSource).toContain(
      'if (easingToBottom && el.scrollTop < lastScrollTop - 2) cancelEasing()',
    )
    expect(listSource).toContain('if (nearBottom) cancelEasing()')
  })

  it('切会话与流式出字保持即时', () => {
    expect(listSource).toContain('if (stickBottom) scrollToBottom()')
    expect(listSource).toContain('scrollToBottom(false)')
    expect(listSource).toContain('window.clearTimeout(easeTimer)')
  })
})
