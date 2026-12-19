// @vitest-environment happy-dom
import { createApp, h, nextTick } from 'vue'
import { describe, expect, it } from 'vitest'
import Select from './Select.vue'

describe('Select 交互', () => {
  it('点击触发器能打开选项', async () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const app = createApp({
      render: () => h(Select, {
        modelValue: '',
        options: [{ value: 'none', label: '未分配' }, { value: 'home-a', label: '甲住所' }],
        'aria-label': '住所',
      }),
    })
    app.mount(host)
    try {
      const trigger = host.querySelector('[role="combobox"]') as HTMLElement
      expect(trigger).not.toBeNull()
      expect(trigger.getAttribute('aria-label')).toBe('住所')
      trigger.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }))
      await nextTick()
      expect(trigger.getAttribute('aria-expanded')).toBe('true')
      expect(document.body.textContent).toContain('甲住所')
      const option = [...document.body.querySelectorAll('[role="option"]')]
        .find((item) => item.textContent?.includes('甲住所'))
      expect(option).toBeDefined()
      option!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }))
      option!.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0 }))
      await nextTick()
      await nextTick()
      expect(trigger.textContent).toContain('甲住所')
    } finally {
      app.unmount()
      host.remove()
    }
  })
})
