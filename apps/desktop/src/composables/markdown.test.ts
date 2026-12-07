import { describe, expect, it } from 'vitest'
import { renderMarkdown } from './markdown'
import source from './markdown.ts?raw'

describe('AI 消息 Markdown 渲染', () => {
  it('标题、加粗与行内代码转成对应标签', () => {
    const html = renderMarkdown('# 标题\n\n**粗体** 和 `code`')
    expect(html).toContain('<h1>标题</h1>')
    expect(html).toContain('<strong>粗体</strong>')
    expect(html).toContain('<code>code</code>')
  })

  it('代码块保留语言标记', () => {
    const html = renderMarkdown('```js\nconst a = 1\n```')
    expect(html).toContain('<pre><code class="language-js">')
  })

  it('裸链接自动识别并安全打开', () => {
    const html = renderMarkdown('访问 https://example.com 看看')
    expect(html).toContain('href="https://example.com"')
    expect(html).toContain('target="_blank"')
    expect(html).toContain('rel="noopener noreferrer"')
  })

  it('原始 HTML 被转义，脚本不会进入正文', () => {
    const html = renderMarkdown('<script>alert(1)</script> 文字')
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;')
  })

  it('单换行按聊天习惯转成 br', () => {
    expect(renderMarkdown('第一行\n第二行')).toContain('<br>')
  })

  it('关闭原始 HTML 开关，渲染后再过一遍净化', () => {
    expect(source).toContain('html: false')
    expect(source).toContain('DOMPurify.sanitize(html)')
  })
})
