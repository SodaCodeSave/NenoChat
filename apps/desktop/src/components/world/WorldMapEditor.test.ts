// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApp, h, nextTick, reactive, type App } from 'vue'
import { createPinia } from 'pinia'
import type { WorldDefinition } from '@nenochat/shared'
import WorldMapEditor from './WorldMapEditor.vue'

let app: App | null = null
const host = document.createElement('div')
document.body.appendChild(host)

const BASE: WorldDefinition = {
  name: '雾港',
  tz: 'Asia/Shanghai',
  currency: '铜币',
  startingBalance: 400,
  locations: [
    { key: 'cafe_place', name: '雾港咖啡馆', kind: 'business', description: '', x: 40, y: 40, w: 300, h: 260 },
    { key: 'street', name: '栈桥街', kind: 'public', description: '', x: 40, y: 400, w: 600, h: 200 },
  ],
  businesses: [
    {
      key: 'cafe',
      name: '海雾咖啡',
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

/** happy-dom 不会排版，画布尺寸得自己给，否则拖动比例算不出来 */
beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, 'getBoundingClientRect', {
    configurable: true,
    value() {
      return { left: 0, top: 0, right: 1000, bottom: 860, width: 1000, height: 860, x: 0, y: 0, toJSON: () => ({}) }
    },
  })
})

afterEach(() => {
  app?.unmount()
  app = null
  host.innerHTML = ''
})

function mount(): WorldDefinition {
  const definition = reactive(structuredClone(BASE))
  app = createApp({ render: () => h(WorldMapEditor, { modelValue: definition }) })
  app.use(createPinia())
  app.mount(host)
  return definition
}

function tile(name: string): HTMLElement {
  return [...host.querySelectorAll('button')].find((row) => row.textContent?.includes(name)) as HTMLElement
}

function pointer(type: string, x: number, y: number): MouseEvent {
  return new MouseEvent(type, { clientX: x, clientY: y, bubbles: true })
}

describe('可视化城市编辑器', () => {
  it('方向键移动选中的地点并限制在画布内', () => {
    const definition = mount()
    const el = tile('雾港咖啡馆')
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    expect(definition.locations[0]!.x).toBe(50)
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))
    expect(definition.locations[0]!.y).toBe(30)
  })
  it('每个地点画成一块方块，店名与地点名都在图上', () => {
    mount()
    expect(host.textContent).toContain('雾港咖啡馆')
    expect(host.textContent).toContain('栈桥街')
    // 有店的地点带标记
    expect(tile('雾港咖啡馆').textContent).toContain('有店')
  })

  it('拖动方块改的是坐标，按 10px 吸附', () => {
    const definition = mount()
    const target = definition.locations[0]!
    const el = tile('雾港咖啡馆')

    el.dispatchEvent(pointer('pointerdown', 150, 150))
    window.dispatchEvent(pointer('pointermove', 253, 249))
    window.dispatchEvent(pointer('pointerup', 253, 249))

    expect(target.x).toBe(140)
    expect(target.y).toBe(140)
  })

  it('拖不出画布：贴边就停住', () => {
    const definition = mount()
    const target = definition.locations[0]!
    const el = tile('雾港咖啡馆')

    el.dispatchEvent(pointer('pointerdown', 150, 150))
    window.dispatchEvent(pointer('pointermove', -500, 2000))
    window.dispatchEvent(pointer('pointerup', -500, 2000))

    expect(target.x).toBe(0)
    expect(target.y).toBe(860 - target.h)
  })

  it('点方块，右侧就显示这栋楼的资料与里面的店', async () => {
    mount()
    tile('雾港咖啡馆').dispatchEvent(pointer('pointerdown', 150, 150))
    window.dispatchEvent(pointer('pointerup', 150, 150))
    await nextTick()

    const values = [...host.querySelectorAll('input')].map((input) => (input as HTMLInputElement).value)
    expect(values).toContain('雾港咖啡馆')
    expect(values).toContain('海雾咖啡')
    expect(host.textContent).toContain('商品')
    expect(host.textContent).toContain('招聘岗位')
  })

  it('在右侧改店名，定义里的店名跟着变', async () => {
    const definition = mount()
    tile('雾港咖啡馆').dispatchEvent(pointer('pointerdown', 150, 150))
    window.dispatchEvent(pointer('pointerup', 150, 150))
    await nextTick()

    const nameInput = [...host.querySelectorAll('input')].find(
      (input) => (input as HTMLInputElement).value === '海雾咖啡',
    ) as HTMLInputElement
    nameInput.value = '潮汐咖啡馆'
    nameInput.dispatchEvent(new Event('input'))
    await nextTick()

    expect(definition.businesses[0]!.name).toBe('潮汐咖啡馆')
  })

  it('地点改成店铺所在地后，可以在这里开店', async () => {
    const definition = mount()
    definition.locations[1]!.kind = 'business'
    await nextTick()

    tile('栈桥街').dispatchEvent(pointer('pointerdown', 500, 500))
    window.dispatchEvent(pointer('pointerup', 500, 500))
    await nextTick()

    const button = [...host.querySelectorAll('button')].find((row) => row.textContent?.includes('在这里开店'))
    expect(button).toBeTruthy()
    button!.dispatchEvent(new Event('click'))
    await nextTick()
    expect(definition.businesses).toHaveLength(2)
    expect(definition.businesses[1]!.locationKey).toBe('street')
  })

  it('选择预设后只在草稿中添加可编辑的地点，重复选择使用不同 key', async () => {
    const definition = mount()
    const click = (label: string) => {
      const button = [...host.querySelectorAll('button')].find((row) => row.textContent?.trim() === label)
      expect(button).toBeTruthy()
      button!.click()
    }
    click('地点预设')
    await nextTick()
    expect(host.textContent).toContain('店铺可在添加后另行开设')
    click('咖啡馆')
    await nextTick()
    const added = definition.locations.at(-1)!
    expect(added).toMatchObject({ key: 'cafe', name: '咖啡馆', kind: 'business' })
    expect(definition.businesses).toHaveLength(1)
    const input = [...host.querySelectorAll('input')].find((row) => row.value === '咖啡馆')!
    input.value = '新咖啡馆'
    input.dispatchEvent(new Event('input'))
    await nextTick()
    expect(added.name).toBe('新咖啡馆')
    click('地点预设')
    await nextTick()
    click('咖啡馆')
    await nextTick()
    expect(definition.locations.at(-1)!.key).toBe('cafe-2')
    expect(host.textContent).not.toContain('压在一起')
  })

  it('岗位时间与人数分行，不挤出横向滚动', async () => {
    mount()
    const add = [...host.querySelectorAll('button')].find((row) => row.textContent?.includes('加岗位'))!
    add.click()
    await nextTick()
    const hours = host.querySelector('[data-world-job-hours]')!
    const capacity = host.querySelector('[data-world-job-capacity]')!
    expect(hours.querySelectorAll('input[type="time"]')).toHaveLength(2)
    expect(hours.querySelector('input[inputmode="decimal"]')).toBeNull()
    expect(capacity.textContent).toContain('人数')
    expect(capacity.querySelector('input[inputmode="decimal"]')).not.toBeNull()
  })

  it('「整理」按网格重排，压在一起的方块被分开', async () => {
    const definition = mount()
    definition.locations[1]!.x = 40
    definition.locations[1]!.y = 40
    await nextTick()

    const button = [...host.querySelectorAll('button')].find((row) => row.textContent?.includes('整理'))
    button!.dispatchEvent(new Event('click'))
    await nextTick()

    const [a, b] = definition.locations
    const overlap =
      a!.x < b!.x + b!.w && b!.x < a!.x + a!.w && a!.y < b!.y + b!.h && b!.y < a!.y + a!.h
    expect(overlap).toBe(false)
  })

  it('方块压在一起时描红并给出原因', async () => {
    const definition = mount()
    definition.locations[1]!.x = 40
    definition.locations[1]!.y = 40
    await nextTick()

    expect(tile('雾港咖啡馆').className).toContain('border-danger')
    expect(host.textContent).toContain('压在一起')
  })
})
