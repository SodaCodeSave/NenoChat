import { describe, expect, it } from 'vitest'
import { renderWorldAtlas, type WorldAtlasInput } from './atlas'

function atlas(overrides: Partial<WorldAtlasInput> = {}): WorldAtlasInput {
  return {
    worldName: '河岸小镇',
    budgetTokens: 420,
    places: [
      { name: '中央大街', kind: 'public', description: '一条穿过小镇的石板路' },
      { name: '河岸咖啡', kind: 'business', description: '临街的小咖啡馆' },
      { name: '公寓', kind: 'home' },
    ],
    shops: [
      {
        name: '河岸咖啡',
        hours: '07:00-21:00',
        sells: ['美式咖啡', '拿铁', '起司蛋糕'],
        keeper: '林夏',
      },
    ],
    people: [
      { name: '林夏', title: '咖啡师', where: '河岸咖啡' },
      { name: '周叔', title: '店员', where: '二十四小时便利店' },
    ],
    ...overrides,
  }
}

describe('城镇概览', () => {
  it('地点、店铺、居民都写清楚，让人和地名有归属', () => {
    const { text } = renderWorldAtlas(atlas())
    expect(text).toContain('【你住的镇子】河岸小镇')
    expect(text).toContain('河岸咖啡（店铺，临街的小咖啡馆）')
    expect(text).toContain('公寓（住处）')
    expect(text).toContain('河岸咖啡 07:00-21:00，卖美式咖啡、拿铁、起司蛋糕，看店的是林夏')
    expect(text).toContain('林夏（河岸咖啡·咖啡师）')
    expect(text).toContain('周叔（二十四小时便利店·店员）')
  })

  it('结尾压一条约束：地名与人名以这里为准', () => {
    expect(renderWorldAtlas(atlas()).text).toContain('不要另编地名或人名')
  })

  it('超预算先砍地点描述，再砍商品，最后才动人', () => {
    // 只留得下极少的字：描述与商品必须让路，人名是用户要的东西
    const tight = renderWorldAtlas(atlas({ budgetTokens: 70 }))
    expect(tight.text).toContain('林夏')
    expect(tight.text).not.toContain('一条穿过小镇的石板路')

    const tighter = renderWorldAtlas(atlas({ budgetTokens: 45 }))
    expect(tighter.text).not.toContain('美式咖啡')
  })

  it('地方全被砍光也不崩，块本身还在', () => {
    const tiny = renderWorldAtlas(atlas({ budgetTokens: 10 }))
    expect(tiny.text).toContain('【你住的镇子】')
  })
})
