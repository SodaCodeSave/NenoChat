import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import source from './ui.ts?raw'
import messageListSource from '@/components/chat/MessageList.vue?raw'
import animationSource from '@/components/chat/ThinkingAnimation.vue?raw'
import appearanceSource from '@/components/settings/sections/AppearanceSettings.vue?raw'

const cssSource = readFileSync(new URL('../styles/index.css', import.meta.url), 'utf8')
/** ?raw 保留 CRLF，多行断言前先归一成 LF */
const normalizedSource = source.replace(/\r\n/g, '\n')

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

describe('AI 思考动画样式偏好', () => {
  it('ui store 提供四档样式的本地持久化，默认波浪条', () => {
    expect(source).toContain("const THINKING_ANIMATION_STYLE_KEY = 'nenochat.thinkingAnimationStyle'")
    expect(source).toContain(
      "export type ThinkingAnimationStyle = 'wave' | 'dots' | 'particles' | 'matrix'",
    )
    expect(source).toContain(
      'const THINKING_ANIMATION_STYLES: readonly ThinkingAnimationStyle[] = [',
    )
    expect(normalizedSource).toContain("  'wave',\n  'dots',\n  'particles',\n  'matrix',")
    expect(normalizedSource).toContain("      'wave',\n    ),\n  )")
    expect(source).toContain('setThinkingAnimationStyle')
    expect(source).toContain('localStorage.setItem(THINKING_ANIMATION_STYLE_KEY, next)')
    expect(normalizedSource).toContain('    thinkingAnimationStyle,\n')
  })

  it('非法或遗留样式值回落到波浪条', () => {
    expect(normalizedSource).toContain(
      'readEnum(\n      localStorage.getItem(THINKING_ANIMATION_STYLE_KEY),\n      THINKING_ANIMATION_STYLES,',
    )
  })

  it('消息列表把样式偏好传给动画组件', () => {
    expect(messageListSource).toContain(':variant="ui.thinkingAnimationStyle"')
  })

  it('动画组件按四档样式分别渲染', () => {
    for (const branch of ['wave', 'dots', 'particles']) {
      expect(animationSource).toContain(`variant === '${branch}'`)
    }
    expect(animationSource).toContain('<span v-else class="grid grid-cols-3 gap-1">')
    expect(animationSource).toContain('variant?: ThinkingAnimationStyle')
    expect(animationSource).toContain("'--tx': offset.x")
    expect(animationSource).toContain("'--ty': offset.y")
  })

  it('四套动画各有自己的关键帧，全部使用主题色', () => {
    for (const keyframe of [
      'neno-think-wave',
      'neno-think-dot',
      'neno-think-particle',
      'neno-think-matrix',
    ]) {
      expect(cssSource).toContain(`@keyframes ${keyframe}`)
    }
    for (const cls of [
      '.thinking-wave-bar',
      '.thinking-dot',
      '.thinking-particle',
      '.thinking-matrix-cell',
    ]) {
      const start = cssSource.indexOf(`${cls} {`)
      expect(start, cls).toBeGreaterThan(-1)
      expect(cssSource.slice(start, start + 260)).toContain('background: var(--accent)')
    }
  })

  it('动效卡片用带预览的分段器切换样式', () => {
    expect(appearanceSource).toContain('label="动画样式"')
    expect(appearanceSource).toContain(':model-value="ui.thinkingAnimationStyle"')
    expect(appearanceSource).toContain('@update:model-value="ui.setThinkingAnimationStyle')
    expect(appearanceSource).toContain('kind="thinkingAnimation"')
    expect(appearanceSource).toContain("{ value: 'wave', label: '波浪条' }")
    expect(appearanceSource).toContain("{ value: 'dots', label: '脉冲圆点' }")
    expect(appearanceSource).toContain("{ value: 'particles', label: '粒子汇聚' }")
    expect(appearanceSource).toContain("{ value: 'matrix', label: '矩阵扫描' }")
  })
})
