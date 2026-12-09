// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'

const remove = vi.fn(async (_worldId: string) => ({ ok: true, unboundSessions: 1 }))

const world = {
  id: 'w1',
  ownerId: 'u1',
  name: '河岸小镇',
  templateId: 't1',
  tz: 'Asia/Shanghai',
  currency: '¥',
  createdAt: 1,
}

vi.mock('@/api/world', () => ({
  worldApi: {
    list: async () => ({ worlds: [world] }),
    templates: async () => ({ templates: [] }),
    create: async () => ({ worldId: 'w1', actorId: 'a1' }),
    remove: (worldId: string) => remove(worldId),
  },
}))

const { default: WorldHubView } = await import('@/views/WorldHubView.vue')

let app: App | null = null
let router: Router
const host = document.createElement('div')
document.body.appendChild(host)

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
  await nextTick()
}

async function mount(): Promise<void> {
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { template: '<div>home</div>' } },
      { path: '/world', component: WorldHubView },
      { path: '/world/:worldId', component: { template: '<div>map</div>' } },
    ],
  })
  await router.push('/world')
  await router.isReady()

  const pinia = createPinia()
  setActivePinia(pinia)
  app = createApp({ template: '<RouterView />' })
  app.use(pinia)
  app.use(router)
  app.mount(host)
  await flush()
}

function button(text: string): HTMLButtonElement {
  const found = [...document.body.querySelectorAll('button')].find((row) => row.textContent?.trim() === text)
  expect(found, `按钮「${text}」`).toBeTruthy()
  return found as HTMLButtonElement
}

async function rightClickCard(): Promise<void> {
  const card = host.querySelector('button.group') as HTMLElement
  expect(card, '世界卡片').toBeTruthy()
  card.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 80, clientY: 90 }))
  await flush()
}

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('nenochat.nenoWorldIntroSeen', 'true')
  remove.mockClear()
})

afterEach(() => {
  app?.unmount()
  app = null
  host.innerHTML = ''
  document.body.querySelectorAll('[role="dialog"]').forEach((node) => node.remove())
})

describe('世界列表的删除入口', () => {
  it('右键世界弹出删除菜单', async () => {
    await mount()
    expect(host.textContent).toContain('河岸小镇')
    await rightClickCard()
    expect(document.body.textContent).toContain('删除世界')
  })

  it('要输对世界名才能删，成功后列表移除并提示解绑数', async () => {
    await mount()
    await rightClickCard()
    button('删除世界').dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()

    expect(document.body.textContent).toContain('请输入世界名')
    expect(button('删除世界').disabled).toBe(true)

    const input = document.body.querySelector('[role="dialog"] input') as HTMLInputElement
    input.value = '河岸小镇'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
    expect(button('删除世界').disabled).toBe(false)

    button('删除世界').dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    expect(remove).toHaveBeenCalledWith('w1')
    expect(host.querySelectorAll('button.group')).toHaveLength(0)
    expect(host.textContent).toContain('还没有世界')
    expect(host.textContent).toContain('解绑了 1 个会话')
  })

  it('删除失败时关掉弹窗，让错误提示看得见', async () => {
    remove.mockRejectedValueOnce(new Error('boom'))
    await mount()
    await rightClickCard()
    button('删除世界').dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()

    const input = document.body.querySelector('[role="dialog"] input') as HTMLInputElement
    input.value = '河岸小镇'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
    button('删除世界').dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()

    expect(host.textContent).toContain('删除失败，稍后再试')
    expect(document.body.textContent).not.toContain('请输入世界名')
  })
})
