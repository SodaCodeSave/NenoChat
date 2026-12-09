import { describe, expect, it } from 'vitest'
import { detectMoveTarget, detectPurchaseIntent, type IntentPlace, type IntentProduct } from './intent'

const PLACES: IntentPlace[] = [
  { id: 'p-cafe', name: '河岸咖啡', kind: 'business' },
  { id: 'p-store', name: '二十四小时便利店', kind: 'business' },
  { id: 'p-home', name: '公寓', kind: 'home' },
  { id: 'p-street', name: '中央大街', kind: 'public' },
]

const target = (text: string) => detectMoveTarget(text, PLACES)?.id ?? null

describe('识别「要去某地」', () => {
  it('说全名能认出来', () => {
    expect(target('我们去河岸咖啡吧')).toBe('p-cafe')
    expect(target('去公寓躺一会儿')).toBe('p-home')
  })

  it('口语简称也能对上山全名', () => {
    expect(target('我去便利店买瓶水')).toBe('p-store')
    expect(target('去咖啡馆坐坐')).toBe('p-cafe')
    expect(target('回家')).toBe('p-home')
  })

  it('否定句不移动', () => {
    expect(target('我不想便利店，太远了')).toBeNull()
    expect(target('别去咖啡馆了，人太多')).toBeNull()
    expect(target('不去公寓')).toBeNull()
  })

  it('没有动词就只是聊到，不动', () => {
    expect(target('便利店有卖什么')).toBeNull()
    expect(target('河岸咖啡今天人多吗')).toBeNull()
  })

  it('完全不相关的话不会误触', () => {
    expect(target('今天好累')).toBeNull()
    expect(target('在吗')).toBeNull()
  })
})

const PRODUCTS: IntentProduct[] = [
  { id: 'p-water', name: '矿泉水', price: 5, stock: null, onSale: true },
  { id: 'p-bread', name: '面包', price: 8, stock: 30, onSale: true },
  { id: 'p-latte', name: '拿铁', price: 20, stock: 40, onSale: true },
  { id: 'p-cake', name: '起司蛋糕', price: 25, stock: 12, onSale: true },
]

const buy = (text: string) => {
  const intent = detectPurchaseIntent(text, PRODUCTS)
  return intent ? `${intent.product.id}x${intent.quantity}` : null
}

describe('识别「要买什么」', () => {
  it('动词加商品名就成交，口语简称也对得上', () => {
    expect(buy('买瓶水')).toBe('p-waterx1')
    expect(buy('我要一瓶水')).toBe('p-waterx1')
    expect(buy('来一杯拿铁')).toBe('p-lattex1')
  })

  it('数量认中文数字与阿拉伯数字', () => {
    expect(buy('买两瓶水')).toBe('p-waterx2')
    expect(buy('要三份面包')).toBe('p-breadx3')
    expect(buy('给我来 2 杯拿铁')).toBe('p-lattex2')
  })

  it('「买了个 / 已经买了」算已成单', () => {
    expect(buy('我买了一杯拿铁')).toBe('p-lattex1')
  })

  it('否定句、疑问句、说别人都不算', () => {
    expect(buy('我不买水')).toBeNull()
    expect(buy('不要面包了')).toBeNull()
    expect(buy('买水吗')).toBeNull()
    expect(buy('要一瓶水？')).toBeNull()
    expect(buy('你买过水吗')).toBeNull()
    expect(buy('他买了一杯拿铁')).toBeNull()
  })

  it('没点到具体商品就不成交', () => {
    expect(buy('我想买点东西')).toBeNull()
    expect(buy('买本书')).toBeNull()
    expect(buy('今天天气不错')).toBeNull()
  })

  it('长句里的购买意图照样能捞出来', () => {
    expect(buy('有点渴，帮我拿一瓶水吧')).toBe('p-waterx1')
    expect(buy('先来块蛋糕，再要一杯拿铁')).toBe('p-cakex1')
  })
})
