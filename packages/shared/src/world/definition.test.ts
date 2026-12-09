import { describe, expect, it } from 'vitest'
import {
  validateWorldDefinition,
  type WorldDefinition,
  type WorldDefinitionBusiness,
} from './definition'
import { autoArrange, layoutIssues, LAYOUT, snapToGrid } from './layout'

function business(overrides: Partial<WorldDefinitionBusiness> = {}): WorldDefinitionBusiness {
  return {
    key: 'cafe',
    name: '河岸咖啡',
    kind: 'cafe',
    locationKey: 'cafe_place',
    description: '临街的小店',
    openMinute: 7 * 60,
    closeMinute: 21 * 60,
    staff: [
      { key: 'barista', name: '林夏', title: '咖啡师', speechStyle: '简短', bio: '做了两年' },
    ],
    products: [{ key: 'latte', name: '拿铁', kind: 'drink', price: 20, stock: 40, onSale: true }],
    jobs: [
      {
        key: 'barista_job',
        title: '咖啡师',
        description: '看吧台',
        hourlyWage: 120,
        weekdays: [1, 2, 3, 4, 5],
        startMinute: 8 * 60,
        endMinute: 21 * 60,
        openings: 1,
        staffKey: 'barista',
      },
    ],
    ...overrides,
  }
}

function definition(overrides: Partial<WorldDefinition> = {}): WorldDefinition {
  return {
    name: '河岸小镇',
    tz: 'Asia/Shanghai',
    currency: '金币',
    startingBalance: 300,
    locations: [
      {
        key: 'cafe_place',
        name: '河岸咖啡',
        kind: 'business',
        description: '',
        x: 40,
        y: 40,
        w: 300,
        h: 240,
      },
      { key: 'home', name: '公寓', kind: 'home', description: '', x: 40, y: 400, w: 200, h: 180 },
    ],
    businesses: [business()],
    ...overrides,
  }
}

describe('世界定义校验', () => {
  it('完整的一份定义没有问题', () => {
    expect(validateWorldDefinition(definition())).toEqual([])
  })

  it('店铺不能放在非店铺类地点上', () => {
    const errors = validateWorldDefinition(
      definition({ businesses: [business({ locationKey: 'home' })] }),
    )
    expect(errors.some((row) => row.includes('必须放在店铺类地点上'))).toBe(true)
  })

  it('引用不存在的岗位会被点出来', () => {
    const errors = validateWorldDefinition(
      definition({
        businesses: [
          business({
            staff: [
              { key: 'barista', name: '林夏', title: '咖啡师', speechStyle: '', bio: '', jobKey: 'nope' },
            ],
          }),
        ],
      }),
    )
    expect(errors.some((row) => row.includes('指向了不存在的岗位'))).toBe(true)
  })

  it('价格、时薪、营业时间都有边界', () => {
    const errors = validateWorldDefinition(
      definition({
        businesses: [
          business({
            openMinute: -1,
            products: [{ key: 'latte', name: '拿铁', kind: 'drink', price: 0, stock: -5, onSale: true }],
            jobs: [
              {
                key: 'j',
                title: '咖啡师',
                description: '',
                hourlyWage: 0,
                weekdays: [1],
                startMinute: 600,
                endMinute: 600,
                openings: 1,
              },
            ],
          }),
        ],
      }),
    )
    expect(errors.some((row) => row.includes('价格超出范围'))).toBe(true)
    expect(errors.some((row) => row.includes('库存不能为负'))).toBe(true)
    expect(errors.some((row) => row.includes('时薪超出范围'))).toBe(true)
    expect(errors.some((row) => row.includes('时段不合法'))).toBe(true)
    expect(errors.some((row) => row.includes('开门时间不合法'))).toBe(true)
  })

  it('key 重复要拦住，否则引用会选错人', () => {
    const errors = validateWorldDefinition(
      definition({
        businesses: [
          business({
            products: [
              { key: 'latte', name: '拿铁', kind: 'drink', price: 20, stock: null, onSale: true },
              { key: 'latte', name: '美式', kind: 'drink', price: 15, stock: null, onSale: true },
            ],
          }),
        ],
      }),
    )
    expect(errors.some((row) => row.includes('key 重复'))).toBe(true)
  })
})

describe('地图布局', () => {
  it('重叠、越界、过小都能报出来', () => {
    const issues = layoutIssues([
      { key: 'a', name: 'A', x: 0, y: 0, w: 300, h: 200 },
      { key: 'b', name: 'B', x: 100, y: 100, w: 300, h: 200 },
      { key: 'c', name: 'C', x: 900, y: 800, w: 300, h: 200 },
      { key: 'd', name: 'D', x: 500, y: 500, w: 40, h: 40 },
    ])
    expect(issues.some((row) => row.reason.includes('压在一起'))).toBe(true)
    expect(issues.some((row) => row.reason.includes('超出地图边界'))).toBe(true)
    expect(issues.some((row) => row.reason.includes('太小了'))).toBe(true)
  })

  it('留出间隙就不算重叠', () => {
    const gap = LAYOUT.gap
    const issues = layoutIssues([
      { key: 'a', name: 'A', x: 0, y: 0, w: 200, h: 200 },
      { key: 'b', name: 'B', x: 200 + gap, y: 0, w: 200, h: 200 },
    ])
    expect(issues).toEqual([])
  })

  it('一键整理后彼此不重叠，且都在画布内', () => {
    const messy = [
      { key: 'a', name: 'A', kind: 'business' as const, description: '', x: 0, y: 0, w: 10, h: 10 },
      { key: 'b', name: 'B', kind: 'business' as const, description: '', x: 0, y: 0, w: 10, h: 10 },
      { key: 'c', name: 'C', kind: 'home' as const, description: '', x: 0, y: 0, w: 10, h: 10 },
      { key: 'd', name: 'D', kind: 'public' as const, description: '', x: 0, y: 0, w: 10, h: 10 },
    ]
    const arranged = autoArrange(messy)
    expect(layoutIssues(arranged)).toEqual([])
    // 营业场所排在最前，街道排最后
    expect(arranged.map((row) => row.kind)).toEqual(['business', 'business', 'home', 'public'])
  })

  it('拖拽值吸附到 10 的倍数', () => {
    expect(snapToGrid(13)).toBe(10)
    expect(snapToGrid(16)).toBe(20)
  })
})
