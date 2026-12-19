import { z } from 'zod'
import { WORLD_CLOCK_RATES } from '../world/time'
import {
  WORLD_BUSINESS_KINDS,
  WORLD_LOCATION_KINDS,
  WORLD_PRODUCT_KINDS,
} from '../world/definition'

/** World 相关入参校验；服务端路由与客户端共用同一份 */

export const CreateWorldSchema = z.object({
  name: z.string().trim().max(40).optional(),
  templateId: z.string().trim().max(40).optional(),
})
export type CreateWorldInput = z.infer<typeof CreateWorldSchema>

export const BindWorldSchema = z.object({
  worldId: z.string().min(1),
})
export type BindWorldInput = z.infer<typeof BindWorldSchema>

export const PurchaseSchema = z
  .object({
    productId: z.string().min(1).optional(),
    productName: z.string().trim().min(1).max(40).optional(),
    businessId: z.string().min(1).optional(),
    quantity: z.number().int().min(1).max(20).default(1),
    expectedUnitPrice: z.number().int().min(0).safe().optional(),
    requiredLocationId: z.string().min(1).optional(),
    /** 客户端幂等键：重复提交只成交一次 */
    clientNonce: z.string().min(1).max(64),
  })
  .refine((value) => (value.expectedUnitPrice === undefined) === (value.requiredLocationId === undefined), {
    message: '报价和地点必须一起提供',
    path: ['expectedUnitPrice'],
  })
  .refine((value) => !!value.productId || !!value.productName, {
    message: 'productId 与 productName 至少给一个',
    path: ['productName'],
  })
export type PurchaseInput = z.infer<typeof PurchaseSchema>

export const MoveSchema = z
  .object({
    locationId: z.string().min(1).optional(),
    locationName: z.string().trim().min(1).max(40).optional(),
    actorId: z.string().min(1).optional(),
  })
  .refine((value) => !!value.locationId || !!value.locationName, {
    message: 'locationId 与 locationName 至少给一个',
    path: ['locationName'],
  })
export type MoveInput = z.infer<typeof MoveSchema>

/** 应聘：不传 actorId 就是用户自己，传了表示安排某个角色去上班 */
export const ApplyJobSchema = z.object({
  actorId: z.string().min(1).optional(),
})
export type ApplyJobInput = z.infer<typeof ApplyJobSchema>

export const WorldQuerySchema = z.object({
  actorId: z.string().min(1).optional(),
})

export const MentionQuerySchema = z.object({
  actorId: z.string().min(1).optional(),
  keyword: z.string().trim().max(40).optional(),
})

/* ------------------------ 世界定义：编辑 / 造城共用 ------------------------ */


const WorldLocationSchema = z.object({
  id: z.string().min(1).optional(),
  key: z.string().min(1).max(40),
  name: z.string().trim().min(1).max(40),
  kind: z.enum(WORLD_LOCATION_KINDS),
  description: z.string().trim().max(200).default(''),
  propertyTerms: z.discriminatedUnion('mode', [
    z.object({ mode: z.literal('buyout'), amount: z.number().int().min(1).max(100000) }).strict(),
    z.object({ mode: z.literal('rent'), amount: z.number().int().min(1).max(100000), period: z.enum(['daily', 'weekly', 'monthly']) }).strict(),
  ]).nullable().optional(),
  x: z.number(),
  y: z.number(),
  w: z.number(),
  h: z.number(),
})

const WorldProductSchema = z.object({
  id: z.string().min(1).optional(),
  key: z.string().min(1).max(40),
  name: z.string().trim().min(1).max(40),
  kind: z.enum(WORLD_PRODUCT_KINDS),
  price: z.number().int(),
  stock: z.number().int().min(0).nullable(),
  onSale: z.boolean().default(true),
})

const WorldStaffSchema = z.object({
  id: z.string().min(1).optional(),
  key: z.string().min(1).max(40),
  name: z.string().trim().min(1).max(40),
  title: z.string().trim().min(1).max(40),
  speechStyle: z.string().trim().max(300).default(''),
  bio: z.string().trim().max(400).default(''),
  jobKey: z.string().min(1).max(40).optional(),
})

const WorldJobSchema = z.object({
  id: z.string().min(1).optional(),
  key: z.string().min(1).max(40),
  title: z.string().trim().min(1).max(40),
  description: z.string().trim().max(200).default(''),
  hourlyWage: z.number().int(),
  weekdays: z.array(z.number().int().min(0).max(6)).max(7),
  startMinute: z.number().int().min(0).max(1440),
  endMinute: z.number().int().min(0).max(1440),
  openings: z.number().int().min(1).max(9),
  staffKey: z.string().min(1).max(40).optional(),
})

const WorldBusinessSchema = z.object({
  id: z.string().min(1).optional(),
  key: z.string().min(1).max(40),
  name: z.string().trim().min(1).max(40),
  kind: z.enum(WORLD_BUSINESS_KINDS),
  locationKey: z.string().min(1).max(40),
  description: z.string().trim().max(200).default(''),
  openMinute: z.number().int().min(0).max(1440),
  closeMinute: z.number().int().min(0).max(1440),
  staff: z.array(WorldStaffSchema).max(6).default([]),
  products: z.array(WorldProductSchema).max(12).default([]),
  jobs: z.array(WorldJobSchema).max(6).default([]),
})

export const WorldDefinitionSchema = z.object({
  name: z.string().trim().min(1).max(24),
  tz: z.string().trim().min(1).max(60),
  currency: z.string().trim().min(1).max(10),
  startingBalance: z.number().int().min(0).max(100000),
  locations: z.array(WorldLocationSchema).min(2).max(12),
  businesses: z.array(WorldBusinessSchema).min(1).max(8),
})
export type WorldDefinitionInput = z.infer<typeof WorldDefinitionSchema>

/** 造城：一句描述 + 可选的风格倾向 */
export const GenerateWorldSchema = z.object({
  prompt: z.string().trim().min(4).max(600),
  name: z.string().trim().max(24).optional(),
  tz: z.string().trim().max(60).optional(),
})
export type GenerateWorldInput = z.infer<typeof GenerateWorldSchema>

/** 确认落库：把预览里可能改过的定义整份提交 */
export const CreateWorldFromDefinitionSchema = z.object({
  definition: WorldDefinitionSchema,
})

export const UpdateWorldClockSchema = z.object({
  mode: z.enum(['real', 'virtual']).optional(),
  rate: z.union(WORLD_CLOCK_RATES.map((rate) => z.literal(rate))).optional(),
}).strict().refine((value) => value.mode !== undefined || value.rate !== undefined, '请指定时间模式或流速')

export const JumpWorldClockSchema = z.object({
  hhmm: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/u, '请填写 24 小时制时间'),
}).strict()
