import { z } from 'zod'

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
    /** 客户端幂等键：重复提交只成交一次 */
    clientNonce: z.string().min(1).max(64),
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

export const WorldQuerySchema = z.object({
  actorId: z.string().min(1).optional(),
})

export const MentionQuerySchema = z.object({
  actorId: z.string().min(1).optional(),
  keyword: z.string().trim().max(40).optional(),
})
