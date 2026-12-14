// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, type App } from 'vue'
import ContextMenu from './ContextMenu.vue'
import { useContextMenu } from '@/composables/use-context-menu'

let app: App | null = null
const host = document.createElement('div')
document.body.appendChild(host)

const menu = useContextMenu()

function mount(): void {
  app = createApp({ render: () => h(ContextMenu) })
  app.mount(host)
}

/** 菜单 Teleport 到 body，不在 host 内 */
function buttons(): HTMLButtonElement[] {
  return [...document.body.querySelectorAll('button')]
}
function labels(): string[] {
  return buttons().map((b) => b.textContent?.trim() ?? '')
}

afterEach(() => {
  app?.unmount()
  app = null
  host.innerHTML = ''
  menu.close()
})

describe('全局右键菜单', () => {
  it('输入框场景显示完整编辑项', () => {
    const area = document.createElement('textarea')
    menu.open({ x: 10, y: 20, kind: 'editable', editable: area, text: '', fileName: '' })
    mount()
    expect(labels()).toEqual(['撤销', '剪切', '复制', '粘贴', '全选'])
  })

  it('选中文字场景没有粘贴与撤销', () => {
    menu.open({ x: 10, y: 20, kind: 'selection', editable: null, text: '选中的字', fileName: '' })
    mount()
    expect(labels()).toEqual(['复制', '剪切', '全选'])
  })

  it('图片场景显示复制与另存为', () => {
    menu.open({ x: 10, y: 20, kind: 'image', editable: null, text: 'https://x/a.png', fileName: 'a.png' })
    mount()
    expect(labels()).toEqual(['复制图片', '复制图片地址', '另存为'])
  })

  it('链接场景显示复制地址与打开', () => {
    menu.open({ x: 10, y: 20, kind: 'link', editable: null, text: 'https://x', fileName: '' })
    mount()
    expect(labels()).toEqual(['复制链接地址', '打开链接'])
  })

  it('点击复制把当前文字写入剪贴板并关闭菜单', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(globalThis, 'navigator', {
      value: { clipboard: { writeText } },
      configurable: true,
    })
    menu.open({ x: 10, y: 20, kind: 'selection', editable: null, text: '复制我', fileName: '' })
    mount()

    const copy = buttons()[0]
    copy.click()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(writeText).toHaveBeenCalledWith('复制我')
    expect(menu.state.visible).toBe(false)
  })

  it('Escape 关闭菜单', () => {
    menu.open({ x: 10, y: 20, kind: 'link', editable: null, text: 'https://x', fileName: '' })
    mount()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(menu.state.visible).toBe(false)
  })
})
