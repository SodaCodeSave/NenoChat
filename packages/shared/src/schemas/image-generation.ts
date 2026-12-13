import { z } from 'zod'

/** 图像尺寸：OpenAI 兼容端点常见的三档正方形与两种横竖构图 */
export const IMAGE_SIZES = ['1024x1024', '1536x1024', '1024x1536'] as const
export const IMAGE_QUALITIES = ['low', 'medium', 'high'] as const

/**
 * 保存图像生成设置。
 * mode=provider 时复用所选服务商的 base_url 与密钥；
 * mode=custom 时使用这里手填的 baseUrl 与 apiKey。
 * apiKey 留空表示沿用旧密钥。
 */
export const ImageGenerationSettingsPatchSchema = z.object({
  enabled: z.boolean().optional(),
  mode: z.enum(['provider', 'custom']).optional(),
  providerId: z.string().max(128).nullable().optional(),
  baseUrl: z.string().trim().max(1024).optional(),
  apiKey: z.string().trim().max(2048).optional(),
  model: z.string().trim().min(1).max(128).optional(),
  size: z.enum(IMAGE_SIZES).optional(),
  quality: z.enum(IMAGE_QUALITIES).optional(),
})

export type ImageGenerationSettingsPatch = z.infer<typeof ImageGenerationSettingsPatchSchema>

/** 下发给客户端的设置：密钥只回掩码，明文永不离开服务端 */
export interface ImageGenerationSettings {
  enabled: boolean
  mode: 'provider' | 'custom'
  providerId: string | null
  baseUrl: string
  apiKeyMasked: string | null
  model: string
  size: (typeof IMAGE_SIZES)[number]
  quality: (typeof IMAGE_QUALITIES)[number]
  lastTestOk: boolean | null
  lastTestAt: number | null
  lastTestMessage: string | null
}

export const DEFAULT_IMAGE_GENERATION_SETTINGS: ImageGenerationSettings = {
  enabled: false,
  mode: 'provider',
  providerId: null,
  baseUrl: '',
  apiKeyMasked: null,
  model: 'gpt-image-1',
  size: '1024x1024',
  quality: 'medium',
  lastTestOk: null,
  lastTestAt: null,
  lastTestMessage: null,
}
