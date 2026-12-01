import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import source from './ui.ts?raw'
import messageListSource from '@/components/chat/MessageList.vue?raw'
import animationSource from '@/components/chat/ThinkingAnimation.vue?raw'
import appearanceSource from '@/components/settings/sections/AppearanceSettings.vue?raw'

const cssSource = readFileSync(new URL('../styles/index.css', import.meta.url), 'utf8')

describe('AI 思考动画开关', () => {
  it('ui store 提供本地持久化的 showThinkingAnimation 偏好，默认开启', () => {
    expect(source).toContain("const THINKING_ANIMATION_KEY = 'nenochat.showThinkingAnimation'")
    expect(source).toContain("localStorage.getItem(THINKING_ANIMATION_KEY) !== 'false'")
    expect(source).toContain('setShowThinkingAnimation')
  })

  it('关闭动画时思考阶段不出占位行，开启时用动画组件替代头像昵称占位', () => {
    expect(messageListSource).toContain("import ThinkingAnimation from './ThinkingAnimation.vue'")
    expect(messageListSource).toContain('props.streaming?.pending && !ui.showThinkingAnimation')
    expect(messageListSource).toContain(
      'v-else-if="row.message.id === STREAMING_MESSAGE_ID && streaming?.pending"',
    )
    expect(messageListSource).not.toContain('正在思考中')
  })

  it('思考动画把实时动作映射成图标，不显示文字', () => {
    expect(animationSource).toContain("case 'web_search':")
    expect(animationSource).toContain("case 'fetch':")
    expect(animationSource).toContain("case 'bilibili':")
    expect(animationSource).toContain("case 'weather':")
    expect(animationSource).toContain('props.liveTool')
    expect(animationSource).toContain('thinking-wave-bar')
    expect(animationSource).toContain('barHeights')
    expect(animationSource).not.toContain('thinking-ring')
    expect(animationSource).not.toContain('{{ action.title }}')
    expect(cssSource).toContain('@keyframes neno-think-wave')
    expect(cssSource).not.toContain('@keyframes neno-think-breathe')
  })

  it('外观设置的动效卡片里提供思考动画开关', () => {
    expect(appearanceSource).toContain('label="AI 思考动画"')
    expect(appearanceSource).toContain(':model-value="ui.showThinkingAnimation"')
    expect(appearanceSource).toContain('@update:model-value="ui.setShowThinkingAnimation"')
  })
})
