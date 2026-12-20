// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { createPinia } from 'pinia'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import type { WorldDefinition } from '@nenochat/shared'

const definition = vi.fn()
const saveDefinition = vi.fn()
const owner = vi.hoisted(() => ({ value: null as readonly [string, string] | null }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ get draftOwner() { return owner.value } }) }))

vi.mock('@/api/world', () => ({
  worldApi: {
    definition: (...args: unknown[]) => definition(...args),
    saveDefinition: (...args: unknown[]) => saveDefinition(...args),
    list: async () => ({ worlds: [] }),
  },
}))

const { default: WorldEditView } = await import('@/views/WorldEditView.vue')
const { ApiError } = await import('@/api/http')

function baseDefinition(): WorldDefinition {
  return {
    name: '河岸小镇',
    tz: 'Asia/Shanghai',
    currency: '金币',
    startingBalance: 320,
    locations: [
      { id: 'l1', key: 'shop_place', name: '便利店', kind: 'business', description: '', x: 0, y: 0, w: 300, h: 300 },
      { id: 'l2', key: 'street', name: '中央大街', kind: 'public', description: '', x: 400, y: 0, w: 400, h: 300 },
    ],
    businesses: [
      {
        id: 'b1',
        key: 'store',
        name: '二十四小时便利店',
        kind: 'convenience',
        locationKey: 'shop_place',
        description: '',
        openMinute: 0,
        closeMinute: 0,
        staff: [],
        products: [{ id: 'p1', key: 'water', name: '矿泉水', kind: 'goods', price: 5, stock: null, onSale: true }],
        jobs: [],
      },
    ],
  }
}

let app: App | null = null
let router: Router
const host = document.createElement('div')
document.body.appendChild(host)

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
  await nextTick()
}

/** 先定好这一轮读到的定义，再挂载：页面在 mounted 里就发请求 */
async function mountWith(loaded: WorldDefinition): Promise<void> {
  definition.mockResolvedValue({ definition: loaded })
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/world', component: { template: '<div>hub</div>' } },
      { path: '/world/:worldId', component: { template: '<div>map</div>' } },
      { path: '/world/:worldId/edit', component: WorldEditView },
    ],
  })
  await router.push('/world/w1/edit')
  await router.isReady()

  app = createApp({ template: '<RouterView />' })
  app.use(createPinia())
  app.use(router)
  app.mount(host)
  await flush()
}

beforeEach(() => {
  definition.mockReset()
  saveDefinition.mockReset()
  owner.value = null
  localStorage.clear()
})

afterEach(() => {
  app?.unmount()
  app = null
  host.innerHTML = ''
})

function saveButton(): HTMLButtonElement {
  return [...host.querySelectorAll('button')].find((row) => row.textContent?.includes('保存')) as HTMLButtonElement
}

describe('编辑页', () => {
  it('只恢复当前账号和世界的本机编辑草稿', async () => {
    owner.value = ['server', 'user']
    const draft = baseDefinition()
    draft.name = '恢复的城'
    localStorage.setItem(`world-edit-draft:${JSON.stringify([owner.value, 'w1'])}`, JSON.stringify({ definition: draft, base: JSON.stringify(baseDefinition()) }))
    vi.stubGlobal('confirm', vi.fn(() => true))
    await mountWith(baseDefinition())
    expect([...host.querySelectorAll('input')].some((row) => row.value === '恢复的城')).toBe(true)
    expect(saveButton().disabled).toBe(false)
    vi.unstubAllGlobals()
  })
  it('读到当前定义，先渲染出来，没有改动时不让保存', async () => {
    await mountWith(baseDefinition())

    const values = [...host.querySelectorAll('input')].map((input) => (input as HTMLInputElement).value)
    expect(values).toContain('河岸小镇')
    expect(values).toContain('矿泉水')
    expect(host.textContent).toContain('旧版服务端不支持版本冲突保护')
    expect(saveButton().disabled).toBe(true)
  })

  it('长资料面板在宽屏有独立滚动容器，窄屏保留页面滚动', async () => {
    const long = baseDefinition()
    long.businesses[0]!.products = Array.from({ length: 12 }, (_, i) => ({ key: `p${i}`, name: `商品${i}`, kind: 'goods' as const, price: 5, stock: null, onSale: true }))
    await mountWith(long)
    const inspector = host.querySelector('aside')!
    expect([...inspector.querySelectorAll('input')].some((input) => input.value === '商品11')).toBe(true)
    expect(inspector.textContent).toContain('招聘岗位')
    expect(inspector.className).toContain('lg:overflow-y-auto')
    expect(inspector.className).toContain('min-w-0')
    expect(inspector.className).toContain('overflow-x-hidden')
    const outer = inspector.closest('.overflow-y-auto')!
    expect(outer.className).toContain('lg:overflow-hidden')
    expect(inspector.parentElement!.className).toContain('lg:grid-rows-[minmax(0,1fr)]')
  })

  it('添加预设只修改草稿，保存前不会写入服务端', async () => {
    await mountWith(baseDefinition())
    const button = (label: string) => [...host.querySelectorAll('button')].find((row) => row.textContent?.trim() === label)!
    button('地点预设').click()
    await nextTick()
    button('公园').click()
    await nextTick()
    expect(saveDefinition).not.toHaveBeenCalled()
    expect(saveButton().disabled).toBe(false)
    expect(host.textContent).toContain('有未保存的改动')
  })

  it('改过才能保存，提交的是整份定义', async () => {
    await mountWith(baseDefinition())

    const priceInput = [...host.querySelectorAll('input')].find(
      (input) => (input as HTMLInputElement).value === '5',
    ) as HTMLInputElement
    priceInput.value = '6'
    priceInput.dispatchEvent(new Event('input'))
    priceInput.dispatchEvent(new Event('change'))
    await nextTick()

    expect(host.textContent).toContain('有未保存的改动')
    expect(saveButton().disabled).toBe(false)

    saveDefinition.mockResolvedValue({ ok: true, added: 0, removed: 0 })
    definition.mockResolvedValue({ definition: baseDefinition() })
    saveButton().dispatchEvent(new Event('click'))
    await flush()

    expect(saveDefinition).toHaveBeenCalledTimes(1)
    const submitted = saveDefinition.mock.calls[0]?.[1] as WorldDefinition
    expect(submitted.businesses[0]!.products[0]!.price).toBe(6)
    // 保存后重新读一遍，拿到服务端写回的 id
    expect(definition).toHaveBeenCalledTimes(2)
    expect(host.textContent).toContain('已保存')
  })

  it('服务端拒绝时把每条原因都亮出来', async () => {
    await mountWith(baseDefinition())

    const nameInput = [...host.querySelectorAll('input')].find(
      (input) => (input as HTMLInputElement).value === '河岸小镇',
    ) as HTMLInputElement
    nameInput.value = '河岸小镇改'
    nameInput.dispatchEvent(new Event('input'))
    await nextTick()

    saveDefinition.mockRejectedValue(
      new ApiError('VALIDATION', '「便利店」上还有人，先把人挪走', 400, ['「便利店」上还有人，先把人挪走']),
    )
    saveButton().dispatchEvent(new Event('click'))
    await flush()

    expect(host.textContent).toContain('先把人挪走')
  })

  it('使用保存响应中的规范定义，不再依赖后续读取', async () => {
    await mountWith(baseDefinition())
    const input = [...host.querySelectorAll('input')].find((row) => row.value === '河岸小镇')!
    input.value = '新城'
    input.dispatchEvent(new Event('input'))
    await nextTick()
    const canonical = baseDefinition()
    canonical.name = '新城'
    saveDefinition.mockResolvedValue({ ok: true, definition: canonical })
    saveButton().click()
    await flush()
    expect(definition).toHaveBeenCalledTimes(1)
    expect(host.textContent).toContain('已保存')
    expect(saveButton().disabled).toBe(true)
  })

  it('旧服务端保存成功但读取失败时阻止重复保存', async () => {
    await mountWith(baseDefinition())
    const input = [...host.querySelectorAll('input')].find((row) => row.value === '河岸小镇')!
    input.value = '新城'
    input.dispatchEvent(new Event('input'))
    await nextTick()
    saveDefinition.mockResolvedValue({ ok: true })
    definition.mockRejectedValueOnce(new Error('offline'))
    saveButton().click()
    await flush()
    expect(host.textContent).toContain('保存请求已成功')
    expect(saveButton().disabled).toBe(true)
  })

  it('定义有问题时保存按钮直接禁用', async () => {
    const broken = baseDefinition()
    broken.locations[1]!.x = 0
    broken.locations[1]!.y = 0
    await mountWith(broken)

    // 地图上直接描红并给出原因，保存按钮同时禁用
    expect(host.textContent).toContain('压在一起')
    expect(saveButton().disabled).toBe(true)
  })
})
