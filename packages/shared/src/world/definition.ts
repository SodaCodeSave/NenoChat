/**
 * 世界定义：一份可以「整份读出来、整份写回去」的城市描述。
 *
 * 编辑与 Agent 造城共用同一套结构：
 * - 编辑页读到的是它，保存时整份提交（服务端 diff 后落库）；
 * - Agent 生成的是它，校验通过后落库。
 *
 * 有 `id` 的条目表示已存在（编辑时更新），没有 `id` 表示新增。
 * 保存时「定义里没有的条目」视为删除——所以前端必须提交完整定义。
 */

export const WORLD_LOCATION_KINDS = ['business', 'public', 'home'] as const
export const WORLD_BUSINESS_KINDS = ['cafe', 'convenience', 'restaurant', 'shop'] as const
export const WORLD_PRODUCT_KINDS = ['drink', 'food', 'goods'] as const

export type WorldLocationKind = (typeof WORLD_LOCATION_KINDS)[number]
export type WorldBusinessKind = (typeof WORLD_BUSINESS_KINDS)[number]
export type WorldProductKind = (typeof WORLD_PRODUCT_KINDS)[number]

export interface WorldDefinitionLocation {
  /** 已存在的地点才有 */
  id?: string
  /** 定义内的稳定键，商品/岗位/店铺之间靠它互相引用 */
  key: string
  name: string
  kind: WorldLocationKind
  description: string
  /** 空房屋的挂牌条件；仅供游戏内确认，不自动扣款。 */
  propertyTerms?: { mode: 'buyout' | 'rent'; amount: number; period?: 'daily' | 'weekly' | 'monthly' } | null
  x: number
  y: number
  w: number
  h: number
}

export interface WorldDefinitionProduct {
  id?: string
  key: string
  name: string
  kind: WorldProductKind
  price: number
  /** null 表示不限量 */
  stock: number | null
  onSale: boolean
}

export interface WorldDefinitionStaff {
  id?: string
  key: string
  name: string
  title: string
  speechStyle: string
  bio: string
  /** 占哪个岗位（岗位 key）；空表示只站店、不上班 */
  jobKey?: string
}

export interface WorldDefinitionJob {
  id?: string
  key: string
  title: string
  description: string
  hourlyWage: number
  /** 0=周日 … 6=周六 */
  weekdays: number[]
  startMinute: number
  endMinute: number
  openings: number
  /** 模板固定员工占着这个岗位时填员工 key */
  staffKey?: string
}

export interface WorldDefinitionBusiness {
  id?: string
  key: string
  name: string
  kind: WorldBusinessKind
  /** 所在地点 key */
  locationKey: string
  description: string
  /** 当天分钟数；open === close 表示全天 */
  openMinute: number
  closeMinute: number
  staff: WorldDefinitionStaff[]
  products: WorldDefinitionProduct[]
  jobs: WorldDefinitionJob[]
}

export interface WorldDefinition {
  name: string
  /** IANA 时区 */
  tz: string
  currency: string
  startingBalance: number
  locations: WorldDefinitionLocation[]
  businesses: WorldDefinitionBusiness[]
}

/** 校验用的硬边界；和 layout 里的画布尺寸保持一致 */
export const DEFINITION_LIMITS = {
  locations: { min: 2, max: 12 },
  businesses: { min: 1, max: 8 },
  productsPerBusiness: { min: 1, max: 12 },
  jobsPerBusiness: { max: 6 },
  staffPerBusiness: { max: 6 },
  price: { min: 1, max: 999 },
  hourlyWage: { min: 1, max: 999 },
  startingBalance: { min: 0, max: 100000 },
  nameLength: 24,
} as const

function checkKeyUnique(items: Array<{ key: string }>, label: string, errors: string[]): void {
  const seen = new Set<string>()
  for (const item of items) {
    if (!item.key.trim()) {
      errors.push(`${label}里有条目缺少 key`)
      continue
    }
    if (seen.has(item.key)) errors.push(`${label}的 key 重复：${item.key}`)
    seen.add(item.key)
  }
}

/**
 * 整份定义的结构校验（不含坐标，坐标在 layout.ts 里查）。
 * 服务端保存前与前端预览都要过这一关，两边判定必须一致。
 */
export function validateWorldDefinition(definition: WorldDefinition): string[] {
  const errors: string[] = []
  const limits = DEFINITION_LIMITS

  if (!definition.name.trim()) errors.push('世界名不能为空')
  if (definition.name.trim().length > limits.nameLength) errors.push('世界名太长了')
  if (!definition.tz.trim()) errors.push('时区不能为空')
  if (!definition.currency.trim()) errors.push('货币名不能为空')
  if (
    definition.startingBalance < limits.startingBalance.min ||
    definition.startingBalance > limits.startingBalance.max
  ) {
    errors.push('初始余额超出范围')
  }

  if (definition.locations.length < limits.locations.min) {
    errors.push(`至少要有 ${limits.locations.min} 个地点`)
  }
  if (definition.locations.length > limits.locations.max) {
    errors.push(`地点最多 ${limits.locations.max} 个`)
  }
  checkKeyUnique(definition.locations, '地点', errors)

  if (definition.businesses.length < limits.businesses.min) errors.push('至少要有一家店')
  if (definition.businesses.length > limits.businesses.max) {
    errors.push(`店铺最多 ${limits.businesses.max} 家`)
  }
  checkKeyUnique(definition.businesses, '店铺', errors)

  for (const location of definition.locations) {
    const terms = location.propertyTerms
    if (!terms) continue
    if (location.kind !== 'business' || definition.businesses.some((row) => row.locationKey === location.key)) {
      errors.push(`「${location.name}」必须是没有店铺的地点才能挂牌`)
    }
    if (!Number.isInteger(terms.amount) || terms.amount < 1 || terms.amount > 100000) errors.push(`「${location.name}」的挂牌金额不合法`)
    if (terms.mode === 'rent' ? !['daily', 'weekly', 'monthly'].includes(terms.period ?? '') : terms.mode !== 'buyout' || terms.period != null) {
      errors.push(`「${location.name}」的挂牌条件不合法`)
    }
  }
  const locationOf = new Map(definition.locations.map((row) => [row.key, row]))

  for (const business of definition.businesses) {
    const label = business.name || business.key
    if (!business.name.trim()) errors.push(`店铺「${label}」缺名字`)
    const location = locationOf.get(business.locationKey)
    if (!location) {
      errors.push(`店铺「${label}」指向了不存在的地点`)
    } else if (location.kind !== 'business') {
      errors.push(`店铺「${label}」必须放在店铺类地点上`)
    }

    if (business.openMinute < 0 || business.openMinute > 1440) {
      errors.push(`店铺「${label}」的开门时间不合法`)
    }
    if (business.closeMinute < 0 || business.closeMinute > 1440) {
      errors.push(`店铺「${label}」的关门时间不合法`)
    }

    if (business.products.length < limits.productsPerBusiness.min) {
      errors.push(`店铺「${label}」至少要有一件商品`)
    }
    if (business.products.length > limits.productsPerBusiness.max) {
      errors.push(`店铺「${label}」的商品太多了`)
    }
    checkKeyUnique(business.products, `店铺「${label}」的商品`, errors)
    for (const product of business.products) {
      if (!product.name.trim()) errors.push(`店铺「${label}」有商品缺名字`)
      if (product.price < limits.price.min || product.price > limits.price.max) {
        errors.push(`「${product.name || product.key}」的价格超出范围`)
      }
      if (product.stock !== null && product.stock < 0) {
        errors.push(`「${product.name || product.key}」的库存不能为负`)
      }
    }

    if (business.staff.length > limits.staffPerBusiness.max) {
      errors.push(`店铺「${label}」的人太多了`)
    }
    checkKeyUnique(business.staff, `店铺「${label}」的店员`, errors)
    for (const staff of business.staff) {
      if (!staff.name.trim()) errors.push(`店铺「${label}」有店员缺名字`)
      if (!staff.title.trim()) errors.push(`店员「${staff.name || staff.key}」缺身份`)
    }

    if (business.jobs.length > limits.jobsPerBusiness.max) {
      errors.push(`店铺「${label}」的岗位太多了`)
    }
    checkKeyUnique(business.jobs, `店铺「${label}」的岗位`, errors)
    const staffKeys = new Set(business.staff.map((row) => row.key))
    for (const job of business.jobs) {
      if (!job.title.trim()) errors.push(`店铺「${label}」有岗位缺名称`)
      if (job.weekdays.length === 0) errors.push(`岗位「${job.title || job.key}」没有排班日`)
      if (job.startMinute < 0 || job.endMinute > 1440 || job.startMinute === job.endMinute) {
        errors.push(`岗位「${job.title || job.key}」的时段不合法`)
      }
      if (job.hourlyWage < limits.hourlyWage.min || job.hourlyWage > limits.hourlyWage.max) {
        errors.push(`岗位「${job.title || job.key}」的时薪超出范围`)
      }
      if (job.openings < 1 || job.openings > 9) errors.push(`岗位「${job.title || job.key}」的招聘人数不合法`)
      if (job.staffKey && !staffKeys.has(job.staffKey)) {
        errors.push(`岗位「${job.title || job.key}」指向了不存在的店员`)
      }
    }
  }

  // 员工只能挂在自家店里
  for (const business of definition.businesses) {
    for (const staff of business.staff) {
      if (staff.jobKey && !business.jobs.some((job) => job.key === staff.jobKey)) {
        errors.push(`店员「${staff.name || staff.key}」指向了不存在的岗位`)
      }
    }
  }

  return errors
}
