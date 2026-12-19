import { describe, expect, it } from 'vitest'
import { validateWorldDefinition } from './definition'
import { layoutIssues } from './layout'
import { listWorldTemplates, RIVERSIDE_TEMPLATE } from './template'

describe('内置世界模板', () => {
  it('每个模板都符合世界定义和地图布局约束', () => {
    for (const template of listWorldTemplates()) {
      const definition = {
        ...template,
        currency: '金币',
        businesses: template.businesses.map((business) => ({
          ...business,
          products: business.products.map((product) => ({ ...product, onSale: true })),
        })),
      }
      expect(validateWorldDefinition(definition), template.id).toEqual([])
      expect(layoutIssues(template.locations), template.id).toEqual([])
      expect(new Set(template.businesses.map((business) => business.locationKey)).size).toBe(template.businesses.length)
      for (const business of template.businesses) {
        expect(business.products.length).toBeGreaterThanOrEqual(4)
      }
    }
  })

  it('保留原有店铺和商品，并提供不同类型的新店', () => {
    const cafe = RIVERSIDE_TEMPLATE.businesses.find((row) => row.key === 'riverside_cafe')!
    const store = RIVERSIDE_TEMPLATE.businesses.find((row) => row.key === 'town_store')!
    expect(cafe.products.slice(0, 3).map(({ key, price, stock }) => ({ key, price, stock }))).toEqual([
      { key: 'cafe_americano', price: 18, stock: null },
      { key: 'cafe_latte', price: 22, stock: 40 },
      { key: 'cafe_cake', price: 30, stock: 12 },
    ])
    expect(store.products.slice(0, 3).map(({ key, price, stock }) => ({ key, price, stock }))).toEqual([
      { key: 'store_water', price: 6, stock: null },
      { key: 'store_bread', price: 12, stock: 30 },
      { key: 'store_snack', price: 15, stock: 25 },
    ])
    expect(RIVERSIDE_TEMPLATE.businesses.map((row) => row.key)).toEqual([
      'riverside_cafe', 'town_store', 'town_bakery', 'town_diner', 'town_flower_shop',
    ])
  })
})
