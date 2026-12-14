import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import headerSource from './ChatHeader.vue?raw'
import conversationSource from '@/views/ConversationView.vue?raw'

const indexCssSource = readFileSync(
  fileURLToPath(new URL('../../styles/index.css', import.meta.url)),
  'utf8',
)

describe('聊天头部输入中提示', () => {
  it('默认不再显示私聊与群成员数副标题', () => {
    expect(headerSource).not.toContain("return '私聊'")
    expect(headerSource).not.toContain('位成员')
    expect(headerSource).not.toContain('memberCount?: number')
    expect(headerSource).toContain("return ''")
  })

  it('AI 生成时副标题切成对方正在输入中', () => {
    expect(headerSource).toContain('aiGenerating?: boolean')
    expect(headerSource).toContain('PHASE_LABEL[props.generationPhase]')
    expect(headerSource).toContain("'对方正在输入中'")
    expect(conversationSource).toContain(
      'const aiGenerating = computed(() => isAi.value && ai.isGenerating(conversationId.value))',
    )
    expect(conversationSource).toContain(':ai-generating="aiGenerating"')
    expect(conversationSource).not.toContain(':member-count=')
  })

  it('头部按生成阶段切换动画与文案', () => {
    expect(headerSource).toContain('generationPhase?: GenerationPhase | null')
    expect(headerSource).toContain("`header-typing--${props.generationPhase}`")
    expect(conversationSource).toContain(':generation-phase="generationPhase"')
    for (const phase of ['waiting', 'tool', 'voice', 'image']) {
      expect(indexCssSource).toContain(`.header-typing--${phase}`)
    }
    expect(indexCssSource).toContain('@keyframes neno-header-typing')
    expect(indexCssSource).toContain('@keyframes neno-header-diffuse')
  })

  it('提示文字从标题下方滑入，标题与提示整体上移', () => {
    expect(headerSource).toContain('<Transition name="header-subtitle">')
    expect(headerSource).toContain('v-if="subtitle"')
    expect(headerSource).toContain('absolute right-0 left-0 top-full')
    expect(headerSource).toContain('transition-transform duration-200 ease-out')
    expect(headerSource).toContain("subtitle ? '-translate-y-[8px]' : ''")
    expect(indexCssSource).toContain('.header-subtitle-enter-active')
    expect(indexCssSource).toContain('.header-subtitle-enter-from')
    expect(indexCssSource).toContain('transform: translateY(8px)')
  })

  it('输入中文字带三个依次跳动的圆点', () => {
    expect(headerSource).toContain('header-typing-dot')
    expect(headerSource.match(/header-typing-dot/g)?.length).toBe(3)
    expect(headerSource).toContain('style="animation-delay: 0ms"')
    expect(headerSource).toContain('style="animation-delay: 150ms"')
    expect(headerSource).toContain('style="animation-delay: 300ms"')
    expect(headerSource).toContain('aria-hidden="true"')
    expect(indexCssSource).toContain('.header-typing-dot')
    expect(indexCssSource).toContain('@keyframes neno-header-typing')
  })

  it('真人正在输入的提示仍保留且优先于空副标题', () => {
    expect(headerSource).toContain('正在输入…')
    expect(headerSource).toContain('props.typingNames.slice(0, 3)')
  })
})
