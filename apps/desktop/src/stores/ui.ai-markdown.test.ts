import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import source from './ui.ts?raw'
import appearanceSource from '@/components/settings/sections/AppearanceSettings.vue?raw'
import messageItemSource from '@/components/chat/MessageItem.vue?raw'

const indexCssSource = readFileSync(
  fileURLToPath(new URL('../styles/index.css', import.meta.url)),
  'utf8',
)

describe('AI 消息 Markdown 开关', () => {
  it('ui store 提供本地持久化的 aiMarkdown 偏好，默认开启', () => {
    expect(source).toContain("const AI_MARKDOWN_KEY = 'nenochat.aiMarkdown'")
    expect(source).toContain("localStorage.getItem(AI_MARKDOWN_KEY) !== 'false'")
    expect(source).toContain('function setAiMarkdown(next: boolean): void {')
    expect(source).toContain('localStorage.setItem(AI_MARKDOWN_KEY, String(next))')
  })

  it('外观设置里提供 Markdown 开关', () => {
    expect(appearanceSource).toContain('label="AI 消息 Markdown"')
    expect(appearanceSource).toContain(':model-value="ui.aiMarkdown"')
    expect(appearanceSource).toContain('@update:model-value="ui.setAiMarkdown"')
  })

  it('仅 AI 文本消息参与渲染，用户消息保持原样', () => {
    expect(messageItemSource).toContain("props.message.senderType === SenderType.Ai")
    expect(messageItemSource).toContain("props.message.type === 'text'")
    expect(messageItemSource).toContain('ui.aiMarkdown &&')
  })

  it('正文用净化后的 HTML 渲染，关闭时回退原逐字分支', () => {
    expect(messageItemSource).toContain('v-html="renderedMarkdown"')
    // 换行符按运行时决定（Windows 检出是 CRLF），断言前统一成 LF 再匹配
    const normalized = messageItemSource.replace(/\r\n/g, '\n')
    expect(normalized).toContain('<p\n                v-else')
    expect(messageItemSource).toContain('v-if="charStream"')
  })

  it('Markdown 排版样式定义在全局样式表', () => {
    expect(indexCssSource).toContain('.ai-md {')
    expect(indexCssSource).toContain('.ai-md pre {')
    expect(indexCssSource).toContain('.ai-md table {')
  })
})
