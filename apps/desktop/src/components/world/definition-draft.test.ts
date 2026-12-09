import { describe, expect, it } from 'vitest'
import type { WorldDefinition } from '@nenochat/shared'
import {
  definitionIssues,
  minuteToTime,
  newBusiness,
  newJob,
  newLocation,
  newProduct,
  newStaff,
  normalizeDefinition,
  timeToMinute,
  uniqueKey,
} from './definition-draft'

const BASE: WorldDefinition = {
  name: '测试城',
  tz: 'Asia/Shanghai',
  currency: '金币',
  startingBalance: 320,
  locations: [
    { key: 'shop_place', name: '小店', kind: 'business', description: '', x: 0, y: 0, w: 300, h: 300 },
    { key: 'street', name: '街道', kind: 'public', description: '', x: 400, y: 0, w: 400, h: 300 },
  ],
  businesses: [
    {
      key: 'shop',
      name: '杂货铺',
      kind: 'shop',
      locationKey: 'shop_place',
      description: '',
      openMinute: 540,
      closeMinute: 1260,
      staff: [],
      products: [{ key: 'item', name: '盐', kind: 'goods', price: 3, stock: null, onSale: true }],
      jobs: [],
    },
  ],
}

describe('定义草稿的默认值', () => {
  it('key 不重复，撞了就加序号', () => {
    expect(uniqueKey([], 'place')).toBe('place')
    expect(uniqueKey(['place'], 'place')).toBe('place-2')
    expect(uniqueKey(['place', 'place-2'], 'place')).toBe('place-3')
  })

  it('新地点落在画布内，且和已有的不重叠', () => {
    const first = newLocation([])
    const second = newLocation([first])
    expect(first.key).not.toBe(second.key)
    expect(first.x).toBeLessThan(second.x + second.w + 1000)
    expect(second.x).toBeGreaterThanOrEqual(0)
    expect(second.y).toBeGreaterThanOrEqual(0)
  })

  it('新店自带一件商品，不然校验不通过', () => {
    const shop = newBusiness([], 'shop_place')
    expect(shop.products).toHaveLength(1)
    expect(shop.locationKey).toBe('shop_place')
    expect(shop.openMinute).toBeLessThan(shop.closeMinute)
  })

  it('新商品默认不限量、上架；新店员/新岗位带上可用的默认值', () => {
    expect(newProduct([]).stock).toBeNull()
    expect(newProduct([]).onSale).toBe(true)
    expect(newStaff([]).title).toBe('店员')
    const job = newJob([])
    expect(job.openings).toBe(1)
    expect(job.weekdays.length).toBeGreaterThan(0)
    expect(job.startMinute).toBeLessThan(job.endMinute)
  })
})

describe('营业时间的显示与回填', () => {
  it('分钟与 HH:MM 互转', () => {
    expect(minuteToTime(0)).toBe('00:00')
    expect(minuteToTime(9 * 60 + 30)).toBe('09:30')
    expect(minuteToTime(1440)).toBe('24:00')
    expect(timeToMinute('09:30')).toBe(570)
    expect(timeToMinute('24:00')).toBe(1440)
  })

  it('非法输入不产生 NaN', () => {
    expect(timeToMinute('')).toBe(0)
    expect(timeToMinute('乱写')).toBe(0)
    expect(timeToMinute('99:99')).toBe(1440)
  })
})

describe('草稿的兜底与前置检查', () => {
  it('模型少给字段也能渲染', () => {
    const normalized = normalizeDefinition({
      name: '雾港',
      tz: '',
      currency: '',
      startingBalance: 0,
      locations: [{ key: 'a', name: 'A', kind: 'public' } as never],
      businesses: [{ key: 'b', name: 'B', kind: 'shop', locationKey: 'a' } as never],
    })
    expect(normalized.tz).toBe('Asia/Shanghai')
    expect(normalized.currency).toBe('金币')
    const business = normalized.businesses[0]!
    expect(business.products).toEqual([])
    expect(business.staff).toEqual([])
    expect(business.jobs).toEqual([])
  })

  it('合法的定义没有意见', () => {
    expect(definitionIssues(BASE)).toEqual([])
  })

  it('地点压在别人身上会提前报出来', () => {
    const overlapping = structuredClone(BASE)
    overlapping.locations[1] = { ...overlapping.locations[1]!, x: 0, y: 0 }
    expect(definitionIssues(overlapping).join('')).toContain('压在一起')
  })

  it('店铺指到不存在的地点也会报', () => {
    const broken = structuredClone(BASE)
    broken.businesses[0]!.locationKey = 'nope'
    expect(definitionIssues(broken).join('')).toContain('不存在的地点')
  })
})
