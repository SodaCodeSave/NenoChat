// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { codeOfCopyButton } from './markdown'
import itemSource from '../components/chat/MessageItem.vue?raw'

/** 手搭代码块：happy-dom 的 innerHTML 解析会吞掉根元素，不能拿渲染结果当输入 */
function buildBlock(code: string): { button: HTMLButtonElement; host: HTMLDivElement } {
  const host = document.createElement('div')
  const block = document.createElement('div')
  block.className = 'code-block'
  const head = document.createElement('div')
  const button = document.createElement('button')
  button.setAttribute('data-copy-code', '')
  head.append(button)
  const pre = document.createElement('pre')
  const codeEl = document.createElement('code')
  codeEl.textContent = code
  pre.append(codeEl)
  block.append(head, pre)
  host.append(block)
  return { button, host }
}

describe('代码块复制', () => {
  it('从按钮回溯到同一块的纯文本', () => {
    const { button } = buildBlock('const a = 1\nconst b = 2')
    expect(codeOfCopyButton(button)).toBe('const a = 1\nconst b = 2')
  })

  it('按钮不在代码块里时返回 null，不抛错', () => {
    const stray = document.createElement('button')
    stray.setAttribute('data-copy-code', '')
    expect(codeOfCopyButton(stray)).toBeNull()
  })

  it('正文容器上做点击委托，按钮本身不绑监听', () => {
    expect(itemSource).toContain('async function onMarkdownClick(event: MouseEvent)')
    expect(itemSource).toContain("closest('[data-copy-code]')")
    expect(itemSource).toContain('@click="onMarkdownClick"')
  })

  it('复制成功与失败都给按钮回话，1.5 秒后复原', () => {
    expect(itemSource).toContain("button.textContent = ok ? '已复制' : '复制失败'")
    expect(itemSource).toContain("button.textContent = '复制'")
    expect(itemSource).toContain('}, 1500)')
  })

  it('卸载时清掉复原计时器', () => {
    expect(itemSource).toContain('onBeforeUnmount(() => window.clearTimeout(copyTimer))')
  })
})
