/**
 * 内置模板城市。
 * 价格、库存、营业时间全部来自这里并落库——模型只写介绍文案，
 * 不参与定价。要新增城市就再加一个模板，不要在 runtime 里 if/else。
 */

export interface WorldTemplateLocation {
  /** 模板内稳定键，建房时用来幂等落库 */
  key: string
  name: string
  kind: 'business' | 'public' | 'home'
  description: string
  /** 地图方框，画布坐标 0-1000 */
  x: number
  y: number
  w: number
  h: number
}

export interface WorldTemplateNpc {
  key: string
  name: string
  title: string
  speechStyle: string
  bio: string
}

export interface WorldTemplateProduct {
  key: string
  name: string
  kind: 'drink' | 'food' | 'goods'
  price: number
  /** null 表示不限量 */
  stock: number | null
}

export interface WorldTemplateBusiness {
  key: string
  name: string
  kind: 'cafe' | 'convenience'
  locationKey: string
  description: string
  /** 当天分钟数，close < open 表示跨夜 */
  openMinute: number
  closeMinute: number
  staff: WorldTemplateNpc[]
  products: WorldTemplateProduct[]
}

export interface WorldTemplate {
  id: string
  name: string
  tz: string
  /** 新用户的起始余额，够买十几杯咖啡，不至于开局就被价格劝退 */
  startingBalance: number
  locations: WorldTemplateLocation[]
  businesses: WorldTemplateBusiness[]
}

export const RIVERSIDE_TEMPLATE: WorldTemplate = {
  id: 'riverside',
  name: '河岸小镇',
  tz: 'Asia/Shanghai',
  startingBalance: 300,
  locations: [
    {
      key: 'street',
      name: '中央大街',
      kind: 'public',
      description: '一条穿过小镇的石板路，两边是店铺和长椅',
      x: 40,
      y: 400,
      w: 920,
      h: 160,
    },
    {
      key: 'cafe',
      name: '河岸咖啡',
      kind: 'business',
      description: '临街的小咖啡馆，吧台后面摆着一排豆子罐',
      x: 120,
      y: 120,
      w: 300,
      h: 240,
    },
    {
      key: 'store',
      name: '二十四小时便利店',
      kind: 'business',
      description: '灯一直亮着，货架上堆着矿泉水、面包和零食',
      x: 560,
      y: 120,
      w: 280,
      h: 240,
    },
    {
      key: 'home',
      name: '公寓',
      kind: 'home',
      description: '一间小小的出租屋，窗子对着街',
      x: 520,
      y: 640,
      w: 200,
      h: 180,
    },
  ],
  businesses: [
    {
      key: 'riverside_cafe',
      name: '河岸咖啡',
      kind: 'cafe',
      locationKey: 'cafe',
      description: '镇上唯一一家咖啡馆，下午总是坐满人',
      openMinute: 7 * 60,
      closeMinute: 21 * 60,
      staff: [
        {
          key: 'cafe_barista',
          name: '林夏',
          title: '咖啡师',
          speechStyle: '说话简短、客气，忙的时候句子更短，习惯把「好的」「稍等」挂在前面',
          bio: '在河岸咖啡做了两年，认得每个熟客的口味，最讨厌有人催单。',
        },
      ],
      products: [
        { key: 'cafe_americano', name: '美式咖啡', kind: 'drink', price: 15, stock: null },
        { key: 'cafe_latte', name: '拿铁', kind: 'drink', price: 20, stock: 40 },
        { key: 'cafe_cake', name: '起司蛋糕', kind: 'food', price: 25, stock: 12 },
      ],
    },
    {
      key: 'town_store',
      name: '二十四小时便利店',
      kind: 'convenience',
      locationKey: 'store',
      description: '货架整齐，收银台边上永远堆着打折的零食',
      openMinute: 0,
      closeMinute: 0,
      staff: [
        {
          key: 'store_clerk',
          name: '周叔',
          title: '店员',
          speechStyle: '慢悠悠的，喜欢多聊两句，收钱时才会正经起来',
          bio: '值夜班的中年人，记性极好，谁欠过一包烟都记得。',
        },
      ],
      products: [
        { key: 'store_water', name: '矿泉水', kind: 'goods', price: 5, stock: null },
        { key: 'store_bread', name: '面包', kind: 'food', price: 8, stock: 30 },
        { key: 'store_snack', name: '零食', kind: 'food', price: 10, stock: 25 },
      ],
    },
  ],
}

const TEMPLATES = new Map<string, WorldTemplate>([[RIVERSIDE_TEMPLATE.id, RIVERSIDE_TEMPLATE]])

export function findWorldTemplate(id: string): WorldTemplate | null {
  return TEMPLATES.get(id) ?? null
}

export function listWorldTemplates(): WorldTemplate[] {
  return [...TEMPLATES.values()]
}

/** 首版只有一个模板，新建 World 不给 templateId 时用它 */
export const DEFAULT_WORLD_TEMPLATE_ID = RIVERSIDE_TEMPLATE.id
