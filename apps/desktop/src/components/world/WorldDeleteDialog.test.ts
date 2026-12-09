// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, type App } from 'vue'
import WorldDeleteDialog from '@/components/world/WorldDeleteDialog.vue'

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
    render: () => h(WorldDeleteDialog, { open: true, worldName: '河岸小镇', onConfirm }),
  })
  app.mount(host)
  await nextTick()
}

function button(text: string): HTMLButtonElement {
  const found = [...document.body.querySelectorAll('button')].find((row) => row.textContent?.trim() === text)
  expect(found, `按钮「${text}」`).toBeTruthy()
  return found as HTMLButtonElement
}

describe('删除世界的输入确认', () => {
  it('说明不可逆后果，名字没输对时删除按钮禁用', async () => {
    await mount()
    const text = document.body.textContent ?? ''
    expect(text).toContain('不可撤销')
    expect(text).toContain('自动解绑')
    expect(button('删除世界').disabled).toBe(true)
  })

  it('只输一半名字仍然禁用', async () => {
    await mount()
    const input = document.body.querySelector('input') as HTMLInputElement
    input.value = '河岸'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    expect(button('删除世界').disabled).toBe(true)
  })

  it('输入完整世界名后开放确认，并触发事件', async () => {
    const confirm = vi.fn()
    await mount(confirm)
    const input = document.body.querySelector('input') as HTMLInputElement
    input.value = '河岸小镇'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    expect(button('删除世界').disabled).toBe(false)

    button('删除世界').dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await nextTick()
    expect(confirm).toHaveBeenCalledOnce()
  })
})
