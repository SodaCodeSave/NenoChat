// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, type App } from 'vue'
import { ApiError } from '@/api/http'
import ConversationSceneSetting from './ConversationSceneSetting.vue'

const api = vi.hoisted(() => ({ currentScene: vi.fn(), setCurrentScene: vi.fn() }))
vi.mock('@/api/ai', () => ({ aiApi: api }))

let app: App | null = null
const host = document.createElement('div')
document.body.appendChild(host)

afterEach(() => {
  app?.unmount()
  app = null
  vi.resetAllMocks()
})

function mount(needsRoleplay = false) {
  app = createApp({ render: () => h(ConversationSceneSetting, { conversationId: 'room-1', needsRoleplay }) })
  app.mount(host)
}

function button(label: string) {
  return [...host.querySelectorAll('button')].find((item) => item.textContent?.trim() === label)!
}

it('通过输入框保存和清除当前会话场景，失败时保留草稿', async () => {
  api.currentScene.mockResolvedValue({ currentScene: '旧场景', editable: true })
  api.setCurrentScene.mockRejectedValueOnce(new Error('连接失败'))
    .mockResolvedValueOnce({ currentScene: '新场景', editable: true })
    .mockResolvedValueOnce({ currentScene: null, editable: true })
  mount()
  await vi.waitFor(() => expect(host.querySelector('textarea')?.value).toBe('旧场景'))
  const field = host.querySelector('textarea')!
  expect(field.getAttribute('maxlength')).toBe('500')
  expect(button('保存').disabled).toBe(true)
  field.value = '新场景'
  field.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()

  button('保存').click()
  await vi.waitFor(() => expect(host.querySelector('[role=alert]')?.textContent).toContain('连接失败'))
  expect(field.value).toBe('新场景')
  button('保存').click()
  await vi.waitFor(() => expect(host.textContent).toContain('已保存场景'))
  expect(api.setCurrentScene).toHaveBeenLastCalledWith('room-1', '新场景')
  button('清除').click()
  await vi.waitFor(() => expect(field.value).toBe(''))
  expect(api.setCurrentScene).toHaveBeenLastCalledWith('room-1', null)
})

it('旧服务器缺少接口时给出更新提示，不显示不可用的输入框', async () => {
  api.currentScene.mockRejectedValue(new ApiError('NOT_FOUND', '接口不存在', 404))
  mount()
  await vi.waitFor(() => expect(host.querySelector('[role=alert]')?.textContent).toContain('更新服务端'))
  expect(host.querySelector('textarea')).toBeNull()
})

it('日常模式也能看到场景设置入口和切换提示，但不调用场景接口', () => {
  mount(true)
  expect(host.querySelector('h2')?.textContent).toBe('当前场景')
  expect(host.textContent).toContain('把上面的对话模式切到')
  expect(host.querySelector('textarea')).toBeNull()
  expect(api.currentScene).not.toHaveBeenCalled()
})
