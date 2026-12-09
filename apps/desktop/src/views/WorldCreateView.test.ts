// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { createPinia } from 'pinia'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import type { WorldDefinition } from '@nenochat/shared'

const generate = vi.fn()
const createFromDefinition = vi.fn()

vi.mock('@/api/world', () => ({
  worldApi: {
    generate: (...args: unknown[]) => generate(...args),
    createFromDefinition: (...args: unknown[]) => createFromDefinition(...args),
    list: async () => ({ worlds: [] }),
    templates: async () => ({ templates: [] }),
  },
}))

const { default: WorldCreateView } = await import('@/views/WorldCreateView.vue')

const DRAFT: WorldDefinition = {
  name: '雾港',
  tz: 'Asia/Shanghai',
  currency: '铜币',
  startingBalance: 400,
  locations: [
    { key: 'cafe_place', name: '雾港咖啡馆', kind: 'business', description: '', x: 0, y: 0, w: 300, h: 300 },
    { key: 'street', name: '栈桥街', kind: 'public', description: '', x: 400, y: 0, w: 400, h: 300 },
  ],
  businesses: [
    {
      key: 'cafe',
      name: '雾港咖啡馆',
      kind: 'cafe',
      locationKey: 'cafe_place',
      description: '',
      openMinute: 420,
      closeMinute: 1260,
      staff: [],
      products: [{ key: 'latte', name: '海盐拿铁', kind: 'drink', price: 22, stock: 30, onSale: true }],
      jobs: [],
    },
  ],
}

let app: App | null = null
let router: Router
const host = document.createElement('div')
document.body.appendChild(host)

beforeEach(async () => {
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/world', component: { template: '<div>hub</div>' } },
      { path: '/world/new', component: WorldCreateView },
      { path: '/world/:worldId', component: { template: '<div>map</div>' } },
    ],
  })
  await router.push('/world/new')
  await router.isReady()

  app = createApp({ template: '<RouterView />' })
  app.use(createPinia())
  app.use(router)
  app.mount(host)
  await nextTick()
})

afterEach(() => {
  app?.unmount()
  app = null
  host.innerHTML = ''
  generate.mockReset()
  createFromDefinition.mockReset()
})

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
  await nextTick()
}

describe('造城页', () => {
  it('描述太短不让起草', async () => {
    const textarea = host.querySelector('textarea')!
    textarea.value = '城'
    textarea.dispatchEvent(new Event('input'))
    await nextTick()
    const button = [...host.querySelectorAll('button')].find((row) => row.textContent?.includes('让 AI 起草'))
    expect((button as HTMLButtonElement).disabled).toBe(true)
  })

  it('起草成功进入预览，草稿可以改、可以建城', async () => {
    generate.mockResolvedValue({ definition: DRAFT, warnings: ['「阁楼」和咖啡馆挤在一起，已经重新排布'] })

    const textarea = host.querySelector('textarea')!
    textarea.value = '海边的小港城，一家咖啡馆和一条栈桥街'
    textarea.dispatchEvent(new Event('input'))
    await nextTick()

    const button = [...host.querySelectorAll('button')].find((row) => row.textContent?.includes('让 AI 起草'))!
    button.dispatchEvent(new Event('click'))
    await flush()

    expect(generate).toHaveBeenCalledWith({ prompt: '海边的小港城，一家咖啡馆和一条栈桥街' })
    // 预览里有草稿内容与起草说明
    expect(host.textContent).toContain('雾港')
    expect(host.textContent).toContain('重新排布')
    const values = [...host.querySelectorAll('input')].map((input) => (input as HTMLInputElement).value)
    expect(values).toContain('海盐拿铁')
    expect(host.textContent).toContain('就这座，建城')

    // 在预览里改个商品价，建城提交的就是改过的版本
    const priceInput = [...host.querySelectorAll('input')].find(
      (input) => (input as HTMLInputElement).value === '22',
    ) as HTMLInputElement
    expect(priceInput).toBeTruthy()
    priceInput.value = '26'
    // v-model 靠 input 同步草稿，真正的提交发生在 change / blur
    priceInput.dispatchEvent(new Event('input'))
    priceInput.dispatchEvent(new Event('change'))
    await nextTick()

    createFromDefinition.mockResolvedValue({ worldId: 'w1', definition: DRAFT })
    const createButton = [...host.querySelectorAll('button')].find((row) =>
      row.textContent?.includes('就这座，建城'),
    )!
    createButton.dispatchEvent(new Event('click'))
    await flush()

    const submitted = createFromDefinition.mock.calls[0]?.[0] as WorldDefinition
    expect(submitted.businesses[0]!.products[0]!.price).toBe(26)
    expect(router.currentRoute.value.path).toBe('/world/w1')
  })

  it('生成失败时把服务端原因显示出来', async () => {
    const { ApiError } = await import('@/api/http')
    generate.mockRejectedValue(new ApiError('VALIDATION', '至少要有一家店', 400))

    const textarea = host.querySelector('textarea')!
    textarea.value = '一个没有店的城市'
    textarea.dispatchEvent(new Event('input'))
    await nextTick()
    const button = [...host.querySelectorAll('button')].find((row) => row.textContent?.includes('让 AI 起草'))!
    button.dispatchEvent(new Event('click'))
    await flush()

    expect(host.textContent).toContain('至少要有一家店')
  })
})
