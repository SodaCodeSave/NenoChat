import {
  autoArrange,
  layoutIssues,
  LAYOUT,
  snapToGrid,
  validateWorldDefinition,
  type WorldDefinition,
  type WorldDefinitionBusiness,
  type WorldDefinitionLocation,
} from '@nenochat/shared'
import type { DB } from '../db'
import type { ChatMessage } from '@nenochat/shared'
import * as aiRepo from '../db/repo/ai'
import { err } from '../util/errors'
import { callUpstream, isModelEnabled, withProviderKey } from './ai-service'

/**
 * Agent 造城：一句描述换成一份可落库的世界定义。
 *
 * 分工是刻意的——模型只负责「编内容」，服务端负责「把关」：
 * 坐标重叠、价格越界、营业时间非法、引用不到的地点，全部在落库前拦下来。
 * 模型编得再好也不给它写数据库的机会。
 */

const SYSTEM_PROMPT = [
  '你在为一个 2D 小镇游戏设计城市。只输出 JSON，不要解释，不要 Markdown 代码块。',
  '硬约束：',
  `- 画布 ${LAYOUT.width}×${LAYOUT.height}；每个地点是矩形，宽至少 ${LAYOUT.minW}、高至少 ${LAYOUT.minH}，任意两个地点不能重叠，之间至少留 ${LAYOUT.gap} 像素。`,
  '- 地点 3-6 个；其中至少一个 kind 为 "business" 的地点给店铺用；再有一个 kind 为 "home" 的住处、一个 kind 为 "public" 的公共区域。',
  '- 店铺 1-3 家，必须放在 kind 为 "business" 的地点；locationKey 必须等于某个地点的 key。',
  '- 每家店商品 2-5 件，价格 5-120 之间的整数；stock 用整数或 null（null 表示不限量）。',
  '- 每家店店员 1-3 个，每个店员要有像本地人的名字（不要用「老板娘」「店长」这类称谓当名字）、身份、一句话说话风格、一句话简介。',
  '- 每家店岗位 0-2 个，时薪 60-200 之间，weekdays 是 0-6 的数组（0=周日），startMinute/endMinute 是当天分钟数。',
  '- 营业时间用分钟数：08:00 = 480，21:00 = 1260；openMinute 等于 closeMinute 表示全天。',
  '- 货币名两个字以内；startingBalance 取 200-600。',
  '风格要求：地方要有具体质感（卖什么、谁在里面、气味和声音），不要写「商店1」「NPC甲」这种占位名。',
].join('\n')

/** 期望的 JSON 形状，放进提示词里让模型照着填 */
const SHAPE_HINT = `{
  "name": "城市名",
  "tz": "Asia/Shanghai",
  "currency": "金币",
  "startingBalance": 300,
  "locations": [
    {"key":"cafe_place","name":"河岸咖啡","kind":"business","description":"临街的小店，吧台后摆着一排豆子罐","x":60,"y":40,"w":380,"h":300}
  ],
  "businesses": [
    {
      "key":"cafe","name":"河岸咖啡","kind":"cafe","locationKey":"cafe_place","description":"镇上唯一一家咖啡馆",
      "openMinute":420,"closeMinute":1260,
      "staff":[{"key":"barista","name":"林夏","title":"咖啡师","speechStyle":"说话简短、客气","bio":"做了两年，认得每个熟客的口味","jobKey":"barista_job"}],
      "products":[{"key":"latte","name":"拿铁","kind":"drink","price":20,"stock":40,"onSale":true}],
      "jobs":[{"key":"barista_job","title":"咖啡师","description":"看管吧台","hourlyWage":120,"weekdays":[1,2,3,4,5,6],"startMinute":480,"endMinute":1260,"openings":1,"staffKey":"barista"}]
    }
  ]
}`

function buildMessages(input: { prompt: string; name?: string; tz?: string; previousErrors?: string[] }): ChatMessage[] {
  const lines = [
    `用户想要的城市：${input.prompt}`,
    input.name ? `城市名用「${input.name}」。` : '城市名自己起，要像地名。',
    input.tz ? `时区用 ${input.tz}。` : '',
    '',
    '输出格式（字段名严格照抄，不要加注释）：',
    SHAPE_HINT,
  ].filter(Boolean)

  if (input.previousErrors && input.previousErrors.length > 0) {
    lines.push('', '上一版没通过校验，这次必须避开这些问题：')
    for (const message of input.previousErrors.slice(0, 12)) lines.push(`- ${message}`)
  }

  return [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: lines.join('\n') },
  ]
}

/** 从模型输出里捞 JSON：容忍 ```json 包裹、前后废话、BOM */
function extractJson(raw: string): unknown {
  const text = raw.replace(/^\uFEFF/, '').trim()
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/)
  const body = fenced ? fenced[1]!.trim() : text
  const start = body.indexOf('{')
  const end = body.lastIndexOf('}')
  if (start === -1 || end === -1 || end <= start) throw err.upstreamAi('城市生成失败：模型没有返回 JSON')
  try {
    return JSON.parse(body.slice(start, end + 1))
  } catch {
    throw err.upstreamAi('城市生成失败：返回的 JSON 解析不了')
  }
}

function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value.trim() : fallback
}

function int(value: unknown, fallback: number): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) ? Math.round(parsed) : fallback
}

function listOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

/**
 * 把模型的原始输出整理成定义：补 key、补默认值、坐标吸附。
 * 这里不判断对错，只保证形状能被校验函数读懂。
 */
function normalizeDraft(raw: unknown): WorldDefinition {
  const root = (raw ?? {}) as Record<string, unknown>

  const locations: WorldDefinitionLocation[] = listOf(root.locations).map((item, index) => {
    const row = item as Record<string, unknown>
    return {
      key: str(row.key) || `place_${index + 1}`,
      name: str(row.name) || `地点${index + 1}`,
      kind: (['business', 'public', 'home'].includes(str(row.kind)) ? str(row.kind) : 'business') as
        WorldDefinitionLocation['kind'],
      description: str(row.description),
      x: snapToGrid(Math.max(0, Math.min(LAYOUT.width - LAYOUT.minW, int(row.x, 40)))),
      y: snapToGrid(Math.max(0, Math.min(LAYOUT.height - LAYOUT.minH, int(row.y, 40)))),
      w: Math.max(LAYOUT.minW, int(row.w, 300)),
      h: Math.max(LAYOUT.minH, int(row.h, 240)),
    }
  })

  const businesses: WorldDefinitionBusiness[] = listOf(root.businesses).map((item, index) => {
    const row = item as Record<string, unknown>
    const jobs = listOf(row.jobs).map((jobItem, jobIndex) => {
      const job = jobItem as Record<string, unknown>
      const weekdays = listOf(job.weekdays)
        .map((day) => int(day, -1))
        .filter((day) => day >= 0 && day <= 6)
      return {
        key: str(job.key) || `job_${index + 1}_${jobIndex + 1}`,
        title: str(job.title) || '店员',
        description: str(job.description),
        hourlyWage: int(job.hourlyWage, 100),
        weekdays: weekdays.length > 0 ? [...new Set(weekdays)].sort() : [1, 2, 3, 4, 5],
        startMinute: Math.max(0, Math.min(1440, int(job.startMinute, 540))),
        endMinute: Math.max(1, Math.min(1440, int(job.endMinute, 1080))),
        openings: Math.max(1, Math.min(9, int(job.openings, 1))),
        staffKey: str(job.staffKey) || undefined,
      }
    })

    const staff = listOf(row.staff).map((staffItem, staffIndex) => {
      const person = staffItem as Record<string, unknown>
      return {
        key: str(person.key) || `staff_${index + 1}_${staffIndex + 1}`,
        name: str(person.name) || '店员',
        title: str(person.title) || '店员',
        speechStyle: str(person.speechStyle),
        bio: str(person.bio),
        jobKey: str(person.jobKey) || undefined,
      }
    })

    return {
      key: str(row.key) || `shop_${index + 1}`,
      name: str(row.name) || `店铺${index + 1}`,
      kind: (['cafe', 'convenience', 'restaurant', 'shop'].includes(str(row.kind)) ? str(row.kind) : 'shop') as
        WorldDefinitionBusiness['kind'],
      locationKey: str(row.locationKey),
      description: str(row.description),
      openMinute: Math.max(0, Math.min(1440, int(row.openMinute, 480))),
      closeMinute: Math.max(0, Math.min(1440, int(row.closeMinute, 1320))),
      staff,
      products: listOf(row.products).map((productItem, productIndex) => {
        const product = productItem as Record<string, unknown>
        const stockRaw = product.stock
        return {
          key: str(product.key) || `product_${index + 1}_${productIndex + 1}`,
          name: str(product.name) || `商品${productIndex + 1}`,
          kind: (['drink', 'food', 'goods'].includes(str(product.kind)) ? str(product.kind) : 'goods') as
            WorldDefinitionBusiness['products'][number]['kind'],
          price: int(product.price, 15),
          stock: stockRaw === null || stockRaw === undefined ? null : Math.max(0, int(stockRaw, 0)),
          onSale: product.onSale !== false,
        }
      }),
      jobs,
    }
  })

  return {
    name: str(root.name, '无名小镇') || '无名小镇',
    tz: str(root.tz, 'Asia/Shanghai') || 'Asia/Shanghai',
    currency: str(root.currency, '金币') || '金币',
    startingBalance: int(root.startingBalance, 300),
    locations,
    businesses,
  }
}

/** 造城时用的服务商：账号默认，其次最早创建的那个 */
async function resolveProvider(db: DB, ownerId: string) {
  return (await aiRepo.defaultProvider(db, ownerId)) ?? (await aiRepo.listProviders(db, ownerId))[0]
}

export interface WorldDraftResult {
  definition: WorldDefinition
  /** 被自动修正过的地方（例如坐标重叠后重排），给用户看的说明 */
  warnings: string[]
}

/**
 * 生成一份城市草稿。校验不过会带着错误让模型重来一次，
 * 两次都不过就把错误如实抛回去——不把半成品塞给用户。
 */
export async function generateWorldDraft(
  db: DB,
  input: { ownerId: string; prompt: string; name?: string; tz?: string },
): Promise<WorldDraftResult> {
  const provider = await resolveProvider(db, input.ownerId)
  if (!provider) throw err.validation('请先配置 AI 服务商，造城要用模型生成')

  const model = provider.model
  if (!isModelEnabled(provider, model)) {
    throw err.validation(`模型 ${model} 已在 AI 设置里停用，请改用其它模型`)
  }

  let lastErrors: string[] = []
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const result = await withProviderKey(db, provider, model, (apiKey) =>
      callUpstream({
        baseUrl: provider.base_url,
        apiKey,
        model,
        temperature: 0.85,
        maxTokens: Math.min(provider.max_tokens, 2400),
        messages: buildMessages({
          prompt: input.prompt,
          name: input.name,
          tz: input.tz,
          previousErrors: attempt === 0 ? undefined : lastErrors,
        }),
        record: { db, ownerId: input.ownerId, providerId: provider.id, kind: 'world' },
      }),
    )

    let definition = normalizeDraft(extractJson(result.content))
    const warnings: string[] = []

    // 坐标重叠不直接打回：先按网格重排，能救就救，救完再校验
    if (layoutIssues(definition.locations).length > 0) {
      definition = { ...definition, locations: autoArrange(definition.locations) }
      warnings.push('模型给的坐标有重叠，已按网格重新排布')
    }

    const errors = [...validateWorldDefinition(definition), ...layoutIssues(definition.locations).map((row) => row.reason)]
    if (errors.length === 0) return { definition, warnings }

    lastErrors = errors
  }

  throw err.validation(`城市没能通过校验：${lastErrors.slice(0, 5).join('；')}`)
}
