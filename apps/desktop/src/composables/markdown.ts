import MarkdownIt from 'markdown-it'
import DOMPurify from 'dompurify'
import hljs from 'highlight.js/lib/common'

/** 原始 HTML 一律转义，链接自动识别，单换行按聊天习惯转成 <br> */
const md = new MarkdownIt({
  html: false,
  linkify: true,
  breaks: true,
  typographer: false,
})

/** 正文链接统一新窗口打开，并切断 opener 与 referrer */
md.renderer.rules.em_open = (tokens, idx, options, env, self) => {
  const token = tokens[idx]!
  let first = idx + 1
  while (tokens[first]?.type === 'text' && !tokens[first]?.content) first++
  if (env?.sceneActions && token.markup === '*' && tokens[first]?.type !== 'strong_open') {
    token.attrJoin('class', 'scene-action')
  }
  return self.renderToken(tokens, idx, options)
}

md.renderer.rules.link_open = (tokens, idx, options, _env, self) => {
  tokens[idx].attrSet('target', '_blank')
  tokens[idx].attrSet('rel', 'noopener noreferrer')
  return self.renderToken(tokens, idx, options)
}

/** 高亮一段代码；语言未知或高亮抛错都退回纯文本转义，别让一块代码毁掉整条消息 */
export function highlightCode(code: string, lang: string): string {
  const language = lang.trim().toLowerCase()
  if (language && hljs.getLanguage(language)) {
    try {
      return hljs.highlight(code, { language, ignoreIllegals: true }).value
    } catch {
      // 语法定义异常时继续走转义
    }
  }
  return md.utils.escapeHtml(code)
}

/**
 * 代码块：带语言标签与复制按钮的外框。
 * 按钮只留 data 属性，点击由正文容器的委托处理——正文每次都是整段 v-html 重写，
 * 直接绑在按钮上的监听下一帧就没了。
 */
md.renderer.rules.fence = (tokens, idx) => {
  const token = tokens[idx]!
  const info = token.info.trim()
  const lang = (info.split(/\s+/)[0] ?? '').toLowerCase()
  const label = info.split(/\s+/)[0] || '代码'
  const body = highlightCode(token.content, lang)
  const langClass = lang ? ` class="language-${md.utils.escapeHtml(lang)}"` : ''
  return (
    '<div class="code-block">' +
    '<div class="code-block-head">' +
    `<span class="code-block-lang">${md.utils.escapeHtml(label)}</span>` +
    '<button type="button" class="code-block-copy" data-copy-code aria-label="复制代码">复制</button>' +
    '</div>' +
    `<pre><code${langClass}>${body}</code></pre>` +
    '</div>\n'
  )
}

/** 把 Markdown 正文渲染成净化后的 HTML */
export function renderMarkdown(content: string, sceneActions = false): string {
  const html = md.render(content, { sceneActions })
  // 浏览器里 DOMPurify 已绑定 window；无 DOM 的测试环境降级为直出
  return typeof DOMPurify.sanitize === 'function' ? DOMPurify.sanitize(html) : html
}

/** 从复制按钮回溯同一代码块的纯文本；结构不对时返回 null */
export function codeOfCopyButton(button: Element): string | null {
  const code = button.closest('.code-block')?.querySelector('code')
  return code ? (code.textContent ?? '') : null
}

/** 渲染更新说明，按标题层级给版本标题、重大更新与普通小节加样式钩子 */
export function renderReleaseNotes(content: string): string {
  return renderMarkdown(content)
    .replace(/<h1>/g, '<h1 class="rn-title">')
    .replace(/<h2>([^<]*)<\/h2>/g, (_match, text: string) =>
      /重大更新/.test(text)
        ? `<h2 class="rn-major">${text}</h2>`
        : `<h2 class="rn-section">${text}</h2>`,
    )
}
