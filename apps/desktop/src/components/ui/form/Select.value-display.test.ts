// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { createApp, h, type App } from 'vue'
import Select from './Select.vue'

let app: App | null = null
const host = document.createElement('div')
document.body.appendChild(host)

const OPTIONS = [
  { value: 'cafe', label: '咖啡馆' },
  { value: 'shop', label: '杂货店' },
]

afterEach(() => {
  app?.unmount()
  app = null
  host.innerHTML = ''
})

function mount(modelValue: string | null): void {
  app = createApp({ render: () => h(Select, { modelValue, options: OPTIONS }) })
  app.mount(host)
}

/**
 * 选项在 SelectPortal 里，关闭状态下没有挂载，
 * reka 的 SelectValue 因此找不到 label，选择框会一直显示「请选择」。
 */
describe('Select 显示当前值', () => {
  it('有值时显示对应文字', () => {
    mount('shop')
    expect(host.textContent).toContain('杂货店')
    expect(host.textContent).not.toContain('请选择')
  })

  it('没有值时显示占位符', () => {
    mount(null)
    expect(host.textContent).toContain('请选择')
  })

  it('值不在选项里就退回占位符，不显示空白', () => {
    mount('nope')
    expect(host.textContent).toContain('请选择')
  })
})
