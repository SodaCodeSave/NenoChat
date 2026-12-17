// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, type App } from 'vue'
import TypeToConfirmDialog from './TypeToConfirmDialog.vue'

let app: App | null = null
const host = document.createElement('div')
document.body.appendChild(host)

afterEach(() => {
  app?.unmount()
  app = null
  host.innerHTML = ''
  document.body.querySelectorAll('[role="dialog"]').forEach((node) => node.remove())
})

async function mount(onConfirm: () => void = () => {}): Promise<void> {
  app = createApp({
    render: () =>
      h(TypeToConfirmDialog, {
        open: true,
        title: '删除这个角色？',
        description: '聊天记录会一起移除，此操作不可撤销。',
        confirmText: '小星',
        subjectLabel: '角色名',
        confirmLabel: '删除角色',
        onConfirm,
      }),
  })
  app.mount(host)
  await nextTick()
}

function button(text: string): HTMLButtonElement {
  const found = [...document.body.querySelectorAll('button')].find((row) => row.textContent?.trim() === text)
  expect(found, `按钮「${text}」`).toBeTruthy()
  return found as HTMLButtonElement
}

function input(): HTMLInputElement {
  return document.body.querySelector('input') as HTMLInputElement
}

describe('危险操作的手输确认', () => {
  it('展示不可逆说明与要输入的完整文本，未输入时按钮禁用', async () => {
    await mount()
    const text = document.body.textContent ?? ''
    expect(text).toContain('不可撤销')
    expect(text).toContain('角色名')
    expect(text).toContain('小星')
    expect(button('删除角色').disabled).toBe(true)
  })

  it('只输一半不解锁，首尾空格忽略但多字不解锁', async () => {
    await mount()
    const field = input()
    field.value = '小'
    field.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    expect(button('删除角色').disabled).toBe(true)

    field.value = ' 小星 '
    field.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    expect(button('删除角色').disabled).toBe(false)

    field.value = '小星星'
    field.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    expect(button('删除角色').disabled).toBe(true)
  })

  it('输入完整文本后开放确认并触发事件', async () => {
    const confirm = vi.fn()
    await mount(confirm)
    const field = input()
    field.value = '小星'
    field.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    expect(button('删除角色').disabled).toBe(false)

    button('删除角色').dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await nextTick()
    expect(confirm).toHaveBeenCalledOnce()
  })
})
