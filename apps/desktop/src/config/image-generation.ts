import openaiIcon from '@lobehub/icons-static-svg/icons/openai.svg?raw'
import azureIcon from '@lobehub/icons-static-svg/icons/azure.svg?raw'
import geminiIcon from '@lobehub/icons-static-svg/icons/gemini-color.svg?raw'
import volcengineIcon from '@lobehub/icons-static-svg/icons/volcengine-color.svg?raw'
import bailianIcon from '@lobehub/icons-static-svg/icons/bailian-color.svg?raw'
import hunyuanIcon from '@lobehub/icons-static-svg/icons/hunyuan-color.svg?raw'
import stabilityIcon from '@lobehub/icons-static-svg/icons/stability-color.svg?raw'
import type { ImagePreset } from '@nenochat/shared'
import { matchProviderIcon } from './ai-providers'

/** 协议预设图标；与 IMAGE_PRESETS 的 id 一一对应 */
const IMAGE_PRESET_ICONS: Record<ImagePreset, string> = {
  openai: openaiIcon,
  azure: azureIcon,
  gemini: geminiIcon,
  'volcengine-ark': volcengineIcon,
  dashscope: bailianIcon,
  hunyuan: hunyuanIcon,
  stability: stabilityIcon,
}

export function imagePresetIcon(preset: ImagePreset): string {
  return IMAGE_PRESET_ICONS[preset] ?? openaiIcon
}

/** 已有 AI 服务商按名称匹配图标，匹配不到由 Select 回退到兜底图标 */
export function imageProviderIcon(name: string): string | null {
  return matchProviderIcon(name, '')
}
