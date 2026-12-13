// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, type App } from 'vue'
import ErrorText from './ErrorText.vue'

let app: App | null = null
const host = document.createElement('div')
document.body.appendChild(host)

function mount(error: unknown, fallback?: string): void {
  app = createApp({
    render: () => h(ErrorText, { error, fallback }),
  })
  app.mount(host)
}

afterEach(() => {
  app?.unmount()
  app = null
  host.innerHTML = ''
})

describe('ErrorText', () => {
  it('接口不存在显示版本过低，复制按钮写入完整技术详情', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(globalThis, 'navigator', {
      value: { clipboard: { writeText } },
      configurable: true,
    })

    mount({ code: 'NOT_FOUND', status: 404, message: '接口不存在: POST /ai/image/test' })

    expect(host.textContent).toContain('服务器版本过低，暂不支持此功能')
    expect(host.textContent).not.toContain('接口不存在')

    const button = host.querySelector('button') as HTMLButtonElement
    expect(button.title).toBe('复制详细错误信息')
    button.click()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(writeText).toHaveBeenCalledTimes(1)
    const copied = writeText.mock.calls[0][0] as string
    expect(copied).toContain('code: NOT_FOUND')
    expect(copied).toContain('status: 404')
    expect(copied).toContain('message: 接口不存在: POST /ai/image/test')
    expect(button.title).toBe('已复制')
  })

  it('其他错误保留原文，兜底文案生效', () => {
    mount('用户不存在')
    expect(host.textContent).toContain('用户不存在')
    app?.unmount()
    host.innerHTML = ''

    mount(null, '读取失败')
    expect(host.textContent).toContain('读取失败')
  })
})
