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
  /** 每天补到这个量；null 表示不限量 */
  stock: number | null
}

export interface WorldTemplateJob {
  key: string
  title: string
  description: string
  hourlyWage: number
  /** 0=周日 … 6=周六 */
  weekdays: number[]
  startMinute: number
  endMinute: number
  openings: number
  /** 模板里的固定 NPC 占着这个岗位时，建房就给他排班 */
  staffKey?: string
}

export interface WorldTemplateBusiness {
  key: string
  name: string
  kind: 'cafe' | 'convenience' | 'restaurant' | 'shop'
  locationKey: string
  description: string
  /** 当天分钟数，close < open 表示跨夜 */
  openMinute: number
  closeMinute: number
  /** 每天的房租，从店铺营收里扣；压得太高，店就开不下去 */
  rent: number
  staff: WorldTemplateNpc[]
  products: WorldTemplateProduct[]
  jobs: WorldTemplateJob[]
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
    { key: 'bakery', name: '麦香面包坊', kind: 'business', description: '清晨飘出烤面包香的小店', x: 40, y: 640, w: 200, h: 180 },
    { key: 'diner', name: '街角食堂', kind: 'business', description: '供应热饭和汤的街坊食堂', x: 270, y: 640, w: 200, h: 180 },
    { key: 'flower_shop', name: '四季花店', kind: 'business', description: '窗边摆满鲜花和绿植的小店', x: 750, y: 640, w: 200, h: 180 },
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
      rent: 300,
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
        { key: 'cafe_americano', name: '美式咖啡', kind: 'drink', price: 18, stock: null },
        { key: 'cafe_latte', name: '拿铁', kind: 'drink', price: 22, stock: 40 },
        { key: 'cafe_cake', name: '起司蛋糕', kind: 'food', price: 30, stock: 12 },
        { key: 'cafe_cappuccino', name: '卡布奇诺', kind: 'drink', price: 24, stock: 35 },
        { key: 'cafe_tea', name: '红茶', kind: 'drink', price: 16, stock: null },
        { key: 'cafe_cookie', name: '黄油曲奇', kind: 'food', price: 10, stock: 24 },
      ],
      jobs: [
        {
          key: 'cafe_barista',
          title: '咖啡师',
          description: '看管吧台，出品咖啡与蛋糕',
          hourlyWage: 11,
          weekdays: [1, 2, 3, 4, 5, 6],
          startMinute: 8 * 60,
          endMinute: 21 * 60,
          // 第二个空位留给用户自己或他带来的 AI 角色
          openings: 2,
          staffKey: 'cafe_barista',
        },
        {
          key: 'cafe_waiter',
          title: '服务员',
          description: '招呼客人、端单、收拾桌子',
          hourlyWage: 9,
          weekdays: [1, 2, 3, 4, 5],
          startMinute: 9 * 60,
          endMinute: 13 * 60,
          openings: 2,
        },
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
      rent: 150,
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
        { key: 'store_water', name: '矿泉水', kind: 'goods', price: 6, stock: null },
        { key: 'store_bread', name: '面包', kind: 'food', price: 12, stock: 30 },
        { key: 'store_snack', name: '零食', kind: 'food', price: 15, stock: 25 },
        { key: 'store_milk', name: '牛奶', kind: 'drink', price: 8, stock: 30 },
        { key: 'store_rice_ball', name: '饭团', kind: 'food', price: 14, stock: 20 },
        { key: 'store_tissue', name: '纸巾', kind: 'goods', price: 8, stock: 40 },
      ],
      jobs: [
        {
          key: 'store_clerk',
          title: '店员',
          description: '收银、理货、看店',
          hourlyWage: 10,
          weekdays: [0, 1, 2, 3, 4, 5, 6],
          startMinute: 0,
          endMinute: 24 * 60,
          openings: 1,
          staffKey: 'store_clerk',
        },
        {
          key: 'store_day_shift',
          title: '收银员',
          description: '白班收银，忙的时候还要补货',
          hourlyWage: 9,
          weekdays: [1, 2, 3, 4, 5],
          startMinute: 8 * 60,
          endMinute: 16 * 60,
          openings: 1,
        },
      ],
    },
    {
      key: 'town_bakery', name: '麦香面包坊', kind: 'shop', locationKey: 'bakery',
      description: '每天现烤面包，傍晚卖完就收摊', openMinute: 7 * 60, closeMinute: 19 * 60, rent: 150,
      staff: [{ key: 'bakery_baker', name: '阿麦', title: '面包师', speechStyle: '热情直爽，常向客人介绍刚出炉的面包', bio: '喜欢研究面团和时令馅料，每天清晨开始烘焙。' }],
      products: [
        { key: 'bakery_croissant', name: '可颂', kind: 'food', price: 12, stock: 24 },
        { key: 'bakery_toast', name: '吐司', kind: 'food', price: 16, stock: 18 },
        { key: 'bakery_red_bean', name: '红豆面包', kind: 'food', price: 10, stock: 20 },
        { key: 'bakery_scone', name: '司康', kind: 'food', price: 14, stock: 16 },
      ],
      jobs: [{ key: 'bakery_baker', title: '面包师', description: '烘焙面包并照看店铺', hourlyWage: 10, weekdays: [1, 2, 3, 4, 5, 6], startMinute: 7 * 60, endMinute: 19 * 60, openings: 1, staffKey: 'bakery_baker' }],
    },
    {
      key: 'town_diner', name: '街角食堂', kind: 'restaurant', locationKey: 'diner',
      description: '提供家常饭菜和热汤', openMinute: 10 * 60, closeMinute: 21 * 60, rent: 180,
      staff: [{ key: 'diner_cook', name: '陈姨', title: '厨师', speechStyle: '亲切利落，爱问客人吃得饱不饱', bio: '擅长做家常菜，忙时也会记得熟客的口味。' }],
      products: [
        { key: 'diner_rice', name: '番茄鸡蛋饭', kind: 'food', price: 22, stock: 30 },
        { key: 'diner_noodles', name: '青菜面', kind: 'food', price: 18, stock: 30 },
        { key: 'diner_soup', name: '菌菇汤', kind: 'food', price: 12, stock: 20 },
        { key: 'diner_soy_milk', name: '豆浆', kind: 'drink', price: 6, stock: 25 },
      ],
      jobs: [{ key: 'diner_cook', title: '厨师', description: '准备饭菜并照看食堂', hourlyWage: 11, weekdays: [0, 1, 2, 3, 4, 5, 6], startMinute: 10 * 60, endMinute: 21 * 60, openings: 1, staffKey: 'diner_cook' }],
    },
    {
      key: 'town_flower_shop', name: '四季花店', kind: 'shop', locationKey: 'flower_shop',
      description: '卖鲜花、绿植和简单的包装用品', openMinute: 9 * 60, closeMinute: 19 * 60, rent: 120,
      staff: [{ key: 'flower_florist', name: '小满', title: '花艺师', speechStyle: '温和细心，介绍花草时会多说几句', bio: '照料店里的花草，也会帮客人挑选花束。' }],
      products: [
        { key: 'flower_bouquet', name: '时令花束', kind: 'goods', price: 35, stock: 12 },
        { key: 'flower_rose', name: '玫瑰', kind: 'goods', price: 12, stock: 20 },
        { key: 'flower_plant', name: '小盆绿植', kind: 'goods', price: 28, stock: 10 },
        { key: 'flower_card', name: '祝福卡片', kind: 'goods', price: 5, stock: 30 },
      ],
      jobs: [{ key: 'flower_florist', title: '花艺师', description: '照料花草并整理花束', hourlyWage: 9, weekdays: [0, 1, 2, 3, 4, 5, 6], startMinute: 9 * 60, endMinute: 19 * 60, openings: 1, staffKey: 'flower_florist' }],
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
