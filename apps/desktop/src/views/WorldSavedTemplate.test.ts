// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, reactive, type App } from 'vue'
import { createPinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { WorldDefinitionSchema } from '@nenochat/shared'
import { listSavedTemplates, renameSavedTemplate, removeSavedTemplate, exportSavedTemplate } from '@/components/world/saved-templates'

const state = reactive<{ owner: readonly [string, string] | null }>({ owner: ['server-a', 'user-a'] })
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ get draftOwner() { return state.owner } }) }))
const create = vi.fn()
const save = vi.fn()
const source = {
  name: '原城', tz: 'Asia/Shanghai', currency: '金币', startingBalance: 300,
  worldId: 'world-secret', wallet: { balance: 999 },
  locations: [
    { id: 'loc-1', key: 'shop', name: '商店', kind: 'business', description: '', x: 0, y: 0, w: 300, h: 300, actorId: 'actor-secret' },
    { id: 'loc-2', key: 'street', name: '街', kind: 'public', description: '', x: 400, y: 0, w: 300, h: 300 },
  ],
  businesses: [{ id: 'db-business', key: 'store', name: '商店', kind: 'shop', locationKey: 'shop', description: '', openMinute: 0, closeMinute: 0,
    staff: [{ id: 'database-actor-id', key: 'database-actor-id', name: '店员', title: '店员', speechStyle: '温柔', bio: '爱花', jobKey: 'job', history: ['秘密'] }],
    products: [{ id: 'db-product', key: 'tea', name: '茶', kind: 'drink', price: 12, stock: 4, onSale: true }],
    jobs: [{ id: 'job-1', key: 'job', title: '店员', description: '', hourlyWage: 10, weekdays: [1], startMinute: 540, endMinute: 1020, openings: 1, staffKey: 'database-actor-id' }],
  }],
}
vi.mock('@/api/world', () => ({ worldApi: {
  definition: async () => ({ definition: structuredClone(source) }),
  saveDefinition: (...args: unknown[]) => save(...args),
  createFromDefinition: (...args: unknown[]) => create(...args),
  list: async () => ({ worlds: [] }), templates: async () => ({ templates: [] }),
} }))
const { default: Edit } = await import('@/views/WorldEditView.vue')
const { default: Create } = await import('@/views/WorldCreateView.vue')
let app: App | undefined
const host = document.createElement('div')
document.body.appendChild(host)
const flush = async () => { await new Promise(resolve => setTimeout(resolve, 0)); await nextTick() }
const button = (name: string) => [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === name)!
const input = (element: HTMLInputElement, value: string) => { element.value = value; element.dispatchEvent(new Event('input')); element.dispatchEvent(new Event('change')) }

afterEach(() => { app?.unmount(); app = undefined; host.innerHTML = ''; localStorage.clear(); create.mockReset(); save.mockReset(); state.owner = ['server-a', 'user-a']; vi.unstubAllGlobals() })

describe('本地世界模板', () => {
  it('编辑后保存、选择、修改预览并明确建城，隔离账号和服务器', async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [
      { path: '/world/:worldId/edit', component: Edit }, { path: '/world/new', component: Create },
      { path: '/world/:worldId', component: { template: '<div>城市</div>' } },
    ] })
    await router.push('/world/old/edit'); await router.isReady()
    app = createApp({ template: '<RouterView />' }); app.use(createPinia()); app.use(router); app.mount(host); await flush()
    const price = [...host.querySelectorAll('input')].find(el => el.value === '12')!
    input(price, '19'); await nextTick()
    input(host.querySelector('input[aria-label="模板名称"]')!, '我的小镇'); await nextTick()
    button('保存模板').click(); await nextTick()
    expect(host.textContent).toContain('模板已保存在此设备')
    expect(save).not.toHaveBeenCalled()
    const stored = listSavedTemplates(['server-a', 'user-a'])
    expect(listSavedTemplates(['server-a', 'user-b'])).toEqual([])
    expect(listSavedTemplates(['server-b', 'user-a'])).toEqual([])
    expect(JSON.stringify(stored)).not.toMatch(/world-secret|actor-secret|wallet|history|loc-1|db-business|db-product|database-actor-id/)
    expect(stored[0]!.definition.businesses[0]!.products[0]).toMatchObject({ price: 19, stock: null })
    expect(WorldDefinitionSchema.safeParse(stored[0]!.definition).success).toBe(true)
    expect(stored[0]!.definition.businesses[0]!.jobs[0]!.staffKey).toBe('staff-1')
    const confirmLeave = vi.fn().mockReturnValueOnce(false).mockReturnValue(true)
    vi.stubGlobal('confirm', confirmLeave)
    await router.push('/world/new'); await flush()
    expect(router.currentRoute.value.path).toBe('/world/old/edit')
    expect(confirmLeave).toHaveBeenCalledOnce()
    await router.push('/world/new'); await flush()
    state.owner = ['server-a', 'user-b']; await nextTick()
    expect(host.textContent).not.toContain('我的小镇')
    state.owner = ['server-b', 'user-a']; await nextTick()
    expect(host.textContent).not.toContain('我的小镇')
    state.owner = ['server-a', 'user-a']; await nextTick()
    vi.stubGlobal('prompt', vi.fn(() => '新名字'))
    host.querySelector<HTMLButtonElement>('button[aria-label="重命名 我的小镇"]')!.click(); await nextTick()
    expect(listSavedTemplates(['server-a', 'user-a'])[0]!.name).toBe('新名字')
    expect(JSON.parse(exportSavedTemplate(['server-a', 'user-a'], '新名字')).definition.businesses[0].products[0].stock).toBeNull()
    expect(() => exportSavedTemplate(['server-a', 'user-b'], '新名字')).toThrow()
    expect(() => renameSavedTemplate(['server-b', 'user-a'], '新名字', 'x')).toThrow()
    expect(() => removeSavedTemplate(['server-b', 'user-a'], '新名字')).toThrow()
    button('新名字').click(); await nextTick()
    expect(create).not.toHaveBeenCalled()
    const previewPrice = [...host.querySelectorAll('input')].find(el => el.value === '19')!
    input(previewPrice, '25'); await nextTick()
    create.mockResolvedValue({ worldId: 'created' })
    button('就这座，建城').click(); await flush()
    expect(create).toHaveBeenCalledOnce()
    expect(create.mock.calls[0]![0].businesses[0].products[0]).toMatchObject({ price: 25, stock: null })
    expect(listSavedTemplates(['server-a', 'user-a'])[0]!.definition.businesses[0]!.products[0]!.price).toBe(19)
    expect(router.currentRoute.value.path).toBe('/world/created')
    removeSavedTemplate(['server-a', 'user-a'], '新名字')
    expect(listSavedTemplates(['server-a', 'user-a'])).toEqual([])
  })
})
