import xiaomimimoIcon from '@lobehub/icons-static-svg/icons/xiaomimimo.svg?raw'
import xiaomimimoTextIcon from '@lobehub/icons-static-svg/icons/xiaomimimo-text.svg?raw'
import volcengineIcon from '@lobehub/icons-static-svg/icons/volcengine-color.svg?raw'
import volcengineTextIcon from '@lobehub/icons-static-svg/icons/volcengine-text.svg?raw'
import bailianIcon from '@lobehub/icons-static-svg/icons/bailian-color.svg?raw'
import bailianTextIcon from '@lobehub/icons-static-svg/icons/bailian-text.svg?raw'
import type { VoiceProviderId } from '@nenochat/shared'

export interface VoiceProviderCard {
  id: VoiceProviderId
  label: string
  description: string
  icon: string
  textIcon: string
}

/** 语音服务商卡片；顺序与 VOICE_PRESETS 一致，图标由这里提供 */
export const VOICE_PROVIDER_CARDS: VoiceProviderCard[] = [
  {
    id: 'mimo',
    label: '小米 MiMo',
    description: '合成与识别一体，支持预置音色与自然语言风格指令',
    icon: xiaomimimoIcon,
    textIcon: xiaomimimoTextIcon,
  },
  {
    id: 'volcengine',
    label: '火山引擎 · 豆包语音',
    description: '音色代号丰富，支持声音复刻，需 APP ID 与 Access Token',
    icon: volcengineIcon,
    textIcon: volcengineTextIcon,
  },
  {
    id: 'bailian',
    label: '阿里云百炼 · Qwen',
    description: '通义千问语音家族，识别与合成模型独立配置',
    icon: bailianIcon,
    textIcon: bailianTextIcon,
  },
]

export function voiceProviderCardOf(provider: VoiceProviderId): VoiceProviderCard {
  return VOICE_PROVIDER_CARDS.find((card) => card.id === provider) ?? VOICE_PROVIDER_CARDS[0]!
}
