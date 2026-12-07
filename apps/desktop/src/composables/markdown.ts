import MarkdownIt from 'markdown-it'
import DOMPurify from 'dompurify'

/** 原始 HTML 一律转义，链接自动识别，单换行按聊天习惯转成 <br> */
const md = new MarkdownIt({
  html: false,
  linkify: true,
  breaks: true,
  typographer: false,
})

/** 正文链接统一新窗口打开，并切断 opener 与 referrer */
md.renderer.rules.link_open = (tokens, idx, options, _env, self) => {
  tokens[idx].attrSet('target', '_blank')
  tokens[idx].attrSet('rel', 'noopener noreferrer')
  return self.renderToken(tokens, idx, options)
}

/** 把 Markdown 正文渲染成净化后的 HTML */
export function renderMarkdown(content: string): string {
  const html = md.render(content)
  // 浏览器里 DOMPurify 已绑定 window；无 DOM 的测试环境降级为直出
  return typeof DOMPurify.sanitize === 'function' ? DOMPurify.sanitize(html) : html
}
