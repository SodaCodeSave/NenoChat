// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import { useUiStore } from '@/stores/ui'

vi.mock('@/api/world', () => ({
  worldApi: {
    list: async () => ({ worlds: [] }),
    templates: async () => ({ templates: [] }),
    create: async () => ({ worldId: 'w1', actorId: 'a1' }),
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

function introText(): string {
  return document.body.textContent ?? ''
}

beforeEach(() => {
  localStorage.clear()
})

afterEach(() => {
  app?.unmount()
  app = null
  host.innerHTML = ''
  document.body.querySelectorAll('[role="dialog"]').forEach((node) => node.remove())
})

describe('第一次进 NenoWorld', () => {
  it('标题是 NenoWorld + Beta，并弹一次引导', async () => {
    await mount()
    expect(host.textContent).toContain('NenoWorld')
    expect(host.textContent).toContain('Beta')
    expect(introText()).toContain('欢迎来到 NenoWorld')
    // 四件事讲清楚：时间、钱、聊天里操作、能自己改
    expect(introText()).toContain('时间和现实同步')
    expect(introText()).toContain('钱和货都是真的')
    expect(introText()).toContain('在聊天里操作')
    expect(introText()).toContain('城市可以自己改')
  })

  it('点「知道了」就记住，下次进来不再弹', async () => {
    await mount()
    const ui = useUiStore()
    expect(ui.nenoWorldIntroSeen).toBe(false)

    const button = [...document.body.querySelectorAll('button')].find((row) =>
      row.textContent?.trim() === '知道了',
    )!
    expect(button).toBeTruthy()
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()

    expect(ui.nenoWorldIntroSeen).toBe(true)
    expect(localStorage.getItem('nenochat.nenoWorldIntroSeen')).toBe('true')

    // 再挂一次：这次不该有引导
    app?.unmount()
    host.innerHTML = ''
    await mount()
    expect(introText()).not.toContain('欢迎来到 NenoWorld')
  })

  it('功能被关掉时不弹引导', async () => {
    await mount()
    app?.unmount()
    host.innerHTML = ''
    useUiStore().setNenoWorldEnabled(false)

    await mount()
    expect(introText()).not.toContain('欢迎来到 NenoWorld')
  })
})
