import {
  LAYOUT,
  layoutIssues,
  snapToGrid,
  validateWorldDefinition,
  type WorldDefinition,
  type WorldDefinitionBusiness,
  type WorldDefinitionJob,
  type WorldDefinitionLocation,
  type WorldDefinitionProduct,
  type WorldDefinitionStaff,
} from '@nenochat/shared'

/**
 * 编辑与造城共用的一套定义操作。
 * 页面只管收集字段，默认值与 key 生成放这里，测试也测这里。
 */

/** 造城草稿的兜底：模型少给字段时也能渲染出来 */
export function normalizeDefinition(input: WorldDefinition): WorldDefinition {
  return {
    name: input.name ?? '',
    tz: input.tz || 'Asia/Shanghai',
    currency: input.currency || '金币',
    startingBalance: Number.isFinite(input.startingBalance) ? input.startingBalance : 300,
    locations: (input.locations ?? []).map((row) => ({ ...row, description: row.description ?? '' })),
    businesses: (input.businesses ?? []).map((row) => ({
      ...row,
      description: row.description ?? '',
      staff: (row.staff ?? []).map((staff) => ({
        ...staff,
        speechStyle: staff.speechStyle ?? '',
        bio: staff.bio ?? '',
      })),
      products: (row.products ?? []).map((product) => ({
        ...product,
        stock: product.stock === undefined ? null : product.stock,
        onSale: product.onSale !== false,
      })),
      jobs: (row.jobs ?? []).map((job) => ({ ...job, weekdays: job.weekdays ?? [], description: job.description ?? '' })),
    })),
  }
}

/** 定义内唯一 key：`前缀-2`、`前缀-3`…… 不与已有条目撞车 */
export function uniqueKey(existing: string[], prefix: string): string {
  const used = new Set(existing)
  if (!used.has(prefix)) return prefix
  for (let i = 2; i < 1000; i++) {
    const candidate = `${prefix}-${i}`
    if (!used.has(candidate)) return candidate
  }
  return `${prefix}-${Date.now()}`
}

export function newLocation(locations: WorldDefinitionLocation[]): WorldDefinitionLocation {
  // 新方块放在画布左下角往下排，彼此不压在一起
  const row = locations.length
  return {
    key: uniqueKey(
      locations.map((row) => row.key),
      'place',
    ),
    name: '新地点',
    kind: 'public',
    description: '',
    x: snapToGrid(40 + (row % 3) * 320),
    y: snapToGrid(40 + Math.floor(row / 3) * 260),
    w: 280,
    h: 220,
  }
}

/** 编辑器内的地点预设；只创建地点，店铺需另行开设。 */
export const LOCATION_PRESETS = [
  { key: 'property', name: '房屋', kind: 'business', description: '一处尚未开店的空房屋。', w: 240, h: 200 },
  { key: 'home', name: '温馨住处', kind: 'home', description: '一处安静的住所。', w: 220, h: 180 },
  { key: 'apartments', name: '公寓', kind: 'home', description: '供居民居住的公寓。', w: 260, h: 220 },
  { key: 'cafe', name: '咖啡馆', kind: 'business', description: '适合歇脚聊天的咖啡馆。', w: 240, h: 200 },
  { key: 'shop', name: '街角商店', kind: 'business', description: '街角的一间小店。', w: 240, h: 200 },
  { key: 'park', name: '公园', kind: 'public', description: '居民散步休憩的公园。', w: 300, h: 220 },
  { key: 'square', name: '广场', kind: 'public', description: '大家相聚的公共广场。', w: 300, h: 200 },
] satisfies Array<Pick<WorldDefinitionLocation, 'key' | 'name' | 'kind' | 'description' | 'w' | 'h'>>

export function newPresetLocation(locations: WorldDefinitionLocation[], preset: typeof LOCATION_PRESETS[number]): WorldDefinitionLocation {
  const created: WorldDefinitionLocation = { ...preset, key: uniqueKey(locations.map((row) => row.key), preset.key), x: 0, y: 0 }
  // 使用同一套布局校验寻找空位；无空位时保留可编辑的草稿并显示布局问题。
  for (let y = 0; y <= LAYOUT.height - created.h; y += LAYOUT.snap) {
    for (let x = 0; x <= LAYOUT.width - created.w; x += LAYOUT.snap) {
      created.x = x
      created.y = y
      if (!layoutIssues([created, ...locations]).some((issue) => issue.key === created.key)) return created
    }
  }
  created.x = 0
  created.y = 0
  return created
}

export function newBusiness(businesses: WorldDefinitionBusiness[], locationKey: string): WorldDefinitionBusiness {
  return {
    key: uniqueKey(
      businesses.map((row) => row.key),
      'shop',
    ),
    name: '新店',
    kind: 'shop',
    locationKey,
    description: '',
    openMinute: 9 * 60,
    closeMinute: 21 * 60,
    staff: [],
    products: [newProduct([])],
    jobs: [],
  }
}

export function newProduct(products: WorldDefinitionProduct[]): WorldDefinitionProduct {
  return {
    key: uniqueKey(
      products.map((row) => row.key),
      'item',
    ),
    name: '新商品',
    kind: 'goods',
    price: 10,
    stock: null,
    onSale: true,
  }
}

export function newStaff(staff: WorldDefinitionStaff[]): WorldDefinitionStaff {
  return {
    key: uniqueKey(
      staff.map((row) => row.key),
      'people',
    ),
    name: '新店员',
    title: '店员',
    speechStyle: '',
    bio: '',
  }
}

export function newJob(jobs: WorldDefinitionJob[]): WorldDefinitionJob {
  return {
    key: uniqueKey(
      jobs.map((row) => row.key),
      'job',
    ),
    title: '店员',
    description: '',
    hourlyWage: 100,
    weekdays: [1, 2, 3, 4, 5],
    startMinute: 9 * 60,
    endMinute: 18 * 60,
    openings: 1,
  }
}

/** 分钟 → `09:30`，全天营业（0 点开门 0 点关门）也照原样显示 */
export function minuteToTime(minute: number): string {
  const safe = Math.max(0, Math.min(1440, Math.round(minute)))
  const hour = Math.floor(safe / 60)
  const min = safe % 60
  return `${String(hour).padStart(2, '0')}:${String(min).padStart(2, '0')}`
}

/** `09:30` → 分钟；非法输入按 0 点处理，避免 NaN 写进定义 */
export function timeToMinute(text: string): number {
  const match = /^(\d{1,2}):(\d{2})$/.exec(text.trim())
  if (!match) return 0
  const hour = Math.min(24, Number(match[1]))
  const min = Math.min(59, Number(match[2]))
  return Math.min(1440, hour * 60 + min)
}

/**
 * 提交前的前置检查：结构 + 地图排布。
 * 服务端仍会再校验一遍，这里只是把明显的问题提前亮出来。
 */
export function definitionIssues(definition: WorldDefinition): string[] {
  const structure = validateWorldDefinition(definition)
  const layout = layoutIssues(definition.locations).map((row) => row.reason)
  return [...structure, ...layout]
}

/** 新增地点的落点是否还塞得下（排满了就让用户自己挪） */
export function fitsCanvas(location: WorldDefinitionLocation): boolean {
  return (
    location.x >= 0 &&
    location.y >= 0 &&
    location.x + location.w <= LAYOUT.width &&
    location.y + location.h <= LAYOUT.height
  )
}
