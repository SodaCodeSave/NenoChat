import { describe, expect, it } from 'vitest'
import { highlightCode, renderMarkdown, renderReleaseNotes } from './markdown'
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

describe('代码块高亮与复制', () => {
  it('认识的语法产出 hljs 标记', () => {
    const html = highlightCode('const a = 1', 'js')
    expect(html).toContain('<span class="hljs-keyword">const</span>')
    expect(html).toContain('<span class="hljs-number">1</span>')
  })

  it('语言未知时按纯文本转义，尖括号不外泄', () => {
    const html = highlightCode('a < b && c > d', 'not-a-language')
    expect(html).not.toContain('<')
    expect(html).toContain('&lt;')
    expect(html).toContain('&amp;&amp;')
  })

  it('没有语言标记的代码块也能复制', () => {
    const html = renderMarkdown('```\nplain text\n```')
    expect(html).toContain('data-copy-code')
    expect(html).toContain('<span class="code-block-lang">代码</span>')
  })

  it('代码块带语言标签与复制按钮，外框包住整块', () => {
    const html = renderMarkdown('```ts\nconst a: number = 1\n```')
    expect(html).toContain('<div class="code-block">')
    expect(html).toContain('<span class="code-block-lang">ts</span>')
    expect(html).toContain('<button type="button" class="code-block-copy" data-copy-code')
    expect(html).toContain('<pre><code class="language-ts">')
  })

  it('复制按钮不绑事件，交给正文容器做委托', () => {
    expect(source).not.toContain('onclick')
    expect(source).toContain('data-copy-code')
  })
})

describe('更新说明渲染', () => {
  it('版本标题、重大更新与普通小节各带样式钩子', () => {
    const html = renderReleaseNotes('# v1.2.0 更新说明\n\n## 重大更新\n\n- 重点功能\n\n## 问题修复\n\n- 修了问题')
    expect(html).toContain('<h1 class="rn-title">v1.2.0 更新说明</h1>')
    expect(html).toContain('<h2 class="rn-major">重大更新</h2>')
    expect(html).toContain('<h2 class="rn-section">问题修复</h2>')
  })

  it('重大更新标题含附加词时也能识别', () => {
    const html = renderReleaseNotes('## 本次重大更新\n\n内容')
    expect(html).toContain('<h2 class="rn-major">本次重大更新</h2>')
  })

  it('普通正文复用基础渲染，列表与链接照常输出', () => {
    const html = renderReleaseNotes('## 新增功能\n\n- 见 https://example.com')
    expect(html).toContain('<h2 class="rn-section">新增功能</h2>')
    expect(html).toContain('<li>')
    expect(html).toContain('target="_blank"')
  })
})

