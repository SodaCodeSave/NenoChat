import { z } from 'zod'

export const IMAGE_SIZES = ['1024x1024', '1536x1024', '1024x1536'] as const
export const IMAGE_QUALITIES = ['low', 'medium', 'high'] as const

/** 伪工具模式首次启用的预填触发词；用户清空后变成每轮都注入生图说明 */
export const DEFAULT_IMAGE_KEYWORDS = ['画一张', '画图', '生成图片', '画一幅', '来一张图']

/**
 * 图像生成协议预设。每项自带默认地址、模型与尺寸候选，
 * 切换预设时前端会把这些默认值填进表单，用户仍可自行修改。
 */
export const IMAGE_PRESETS = [
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-image-2.6-sunburst',
    sizes: ['1024x1024', '1536x1024', '1024x1536'],
    sizeLabel: '图片尺寸',
    sizeHint: '像素尺寸，例如 1024x1024',
    supportsQuality: true,
  },
  {
    id: 'azure',
    label: 'Azure OpenAI',
    baseUrl: 'https://<资源名>.openai.azure.com',
    model: 'gpt-image-2.6-sunburst',
    sizes: ['1024x1024', '1536x1024', '1024x1536'],
    sizeLabel: '图片尺寸',
    sizeHint: '模型名填 Azure 上的部署名，会拼进请求路径',
    supportsQuality: true,
  },
  {
    id: 'gemini',
    label: 'Google Nano Banana',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    model: 'gemini-3-pro-image',
    sizes: ['1:1', '3:4', '4:3', '9:16', '16:9'],
    sizeLabel: '画面比例',
    sizeHint: '原生比例，不是像素尺寸；模型名可用 gemini-3-pro-image 等',
    supportsQuality: false,
  },
  {
    id: 'volcengine-ark',
    label: '火山方舟 Seedream',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    model: 'doubao-seedream-5-5-261028',
    sizes: ['1K', '1.5K', '2K'],
    sizeLabel: '分辨率档位',
    sizeHint: '也可直接填像素尺寸，如 2048x2048',
    supportsQuality: false,
  },
  {
    id: 'dashscope',
    label: '阿里百炼 · 通义万相',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-image-3.0',
    sizes: ['1024x1024', '1536x1024', '1024x1536'],
    sizeLabel: '图片尺寸',
    sizeHint: '海外地域需改用对应的 compatible-mode/v1 地址',
    supportsQuality: false,
  },
  {
    id: 'hunyuan',
    label: '腾讯混元 TokenHub',
    baseUrl: 'https://tokenhub.tencentmaas.com/v1',
    model: 'hy-image-v3',
    sizes: ['1024x1024', '768x1024', '1024x768'],
    sizeLabel: '图片尺寸',
    sizeHint: '宽高需在 512~2048 之间，面积不超过 1024x1024',
    supportsQuality: false,
  },
  {
    id: 'stability',
    label: 'Stability AI',
    baseUrl: 'https://api.stability.ai',
    model: 'core',
    sizes: ['1:1', '3:4', '4:3', '9:16', '16:9'],
    sizeLabel: '画面比例',
    sizeHint: '模型名对应接口路径，常用 core / ultra / sd3.5',
    supportsQuality: false,
  },
] as const

export type ImagePreset = (typeof IMAGE_PRESETS)[number]['id']
export const IMAGE_PRESET_IDS = IMAGE_PRESETS.map((preset) => preset.id) as [ImagePreset, ...ImagePreset[]]

export function findImagePreset(id: string | null | undefined) {
  return IMAGE_PRESETS.find((preset) => preset.id === id) ?? IMAGE_PRESETS[0]
}

/**
 * 保存图像生成设置。
 * mode=provider 时复用所选服务商的地址与密钥；mode=custom 时使用这里手填的地址与密钥。
 * apiKey 留空表示沿用旧密钥。
 */
export const ImageGenerationSettingsPatchSchema = z.object({
  enabled: z.boolean().optional(),
  mode: z.enum(['provider', 'custom']).optional(),
  preset: z.enum(IMAGE_PRESET_IDS).optional(),
  providerId: z.string().max(128).nullable().optional(),
  baseUrl: z.string().trim().max(1024).optional(),
  apiKey: z.string().trim().max(2048).optional(),
  model: z.string().trim().min(1).max(128).optional(),
  size: z.string().trim().min(1).max(64).optional(),
  quality: z.enum(['low', 'medium', 'high']).optional(),
  appearanceEnabled: z.boolean().optional(),
  appearanceDefault: z.enum(['include', 'exclude']).optional(),
  /** 生图方式：tool = 工具调用，keyword = 伪工具标记 */
  triggerMode: z.enum(['tool', 'keyword']).optional(),
  /** 伪工具触发关键词，留空表示每轮都注入生图说明 */
  keywords: z.array(z.string().trim().min(1).max(40)).max(30).optional(),
  /** 关键词非空时也强制每轮注入 */
  keywordAlways: z.boolean().optional(),
  /** 图像生成时用网格动画揭示成图片 */
  revealAnimation: z.boolean().optional(),
})

export type ImageGenerationSettingsPatch = z.infer<typeof ImageGenerationSettingsPatchSchema>

/** 下发给客户端的设置：密钥只回掩码，明文永不离开服务端 */
export interface ImageGenerationSettings {
  enabled: boolean
  mode: 'provider' | 'custom'
  preset: ImagePreset
  providerId: string | null
  baseUrl: string
  apiKeyMasked: string | null
  model: string
  size: string
  quality: 'low' | 'medium' | 'high'
  /** 是否允许生图时携带角色外貌；关闭后工具不暴露外貌参数 */
  appearanceEnabled: boolean
  /** 模型未指定 includeAppearance 时的默认策略 */
  appearanceDefault: 'include' | 'exclude'
  /** 生图方式：tool = 工具调用，keyword = 伪工具标记（不依赖工具调用） */
  triggerMode: 'tool' | 'keyword'
  /** 伪工具触发关键词，留空表示每轮都注入生图说明 */
  keywords: string[]
  /** 关键词非空时也强制每轮注入 */
  keywordAlways: boolean
  /** 图像生成时用网格动画揭示成图片 */
  revealAnimation: boolean
  lastTestOk: boolean | null
  lastTestAt: number | null
  lastTestMessage: string | null
}

export const DEFAULT_IMAGE_GENERATION_SETTINGS: ImageGenerationSettings = {
  enabled: false,
  mode: 'provider',
  preset: 'openai',
  providerId: null,
  baseUrl: '',
  apiKeyMasked: null,
  model: 'gpt-image-2.6-sunburst',
  size: '1024x1024',
  quality: 'medium',
  appearanceEnabled: false,
  appearanceDefault: 'exclude',
  triggerMode: 'tool',
  keywords: [...DEFAULT_IMAGE_KEYWORDS],
  keywordAlways: false,
  revealAnimation: false,
  lastTestOk: null,
  lastTestAt: null,
  lastTestMessage: null,
}
