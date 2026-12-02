import deepseekIcon from '@lobehub/icons-static-svg/icons/deepseek-color.svg?raw'
import deepseekTextIcon from '@lobehub/icons-static-svg/icons/deepseek-text.svg?raw'
import bilibiliIcon from '@lobehub/icons-static-svg/icons/bilibili-color.svg?raw'
import bilibiliTextIcon from '@lobehub/icons-static-svg/icons/bilibili-text.svg?raw'
import heweatherIcon from '@/assets/heweather-icon.svg?raw'
import heweatherTextIcon from '@/assets/heweather-text.svg?raw'
import rsshubIcon from '@/assets/rsshub-icon.svg?raw'
import mimoIcon from '@lobehub/icons-static-svg/icons/xiaomimimo.svg?raw'
import mimoTextIcon from '@lobehub/icons-static-svg/icons/xiaomimimo-text.svg?raw'
import type { ConnectorType } from '@nenochat/shared'

export interface ConnectorPreset {
  id: string
  type: ConnectorType
  /** 卡片标题 */
  label: string
  /** 新建连接器时写入的默认名称 */
  name: string
  description: string
  /** 能力标签：卡片上以标签形式展示，同时参与连接器搜索 */
  tags: string[]
  /** SVG 源码，由 SvgIcon 内联渲染 */
  icon: string
  /** 字标 SVG 源码 */
  textIcon?: string
}

/** 连接器预置：一张卡片对应一种数据源，凭据全部存在服务端 */
export const CONNECTOR_PRESETS: ConnectorPreset[] = [
  {
    id: 'deepseek-search',
    type: 'deepseek_search',
    label: 'DeepSeek 搜索',
    name: 'DeepSeek 搜索',
    description: '接入 DeepSeek 网页搜索，让 AI 能检索最新网页资料',
    tags: ['网页搜索', '正文抓取', '实时资料'],
    icon: deepseekIcon,
    textIcon: deepseekTextIcon,
  },
  {
    id: 'heweather',
    type: 'heweather',
    label: '和风天气',
    name: '和风天气',
    description: '接入和风天气实时天气与预报',
    tags: ['实时天气', '三日预报', '按城市查询'],
    icon: heweatherIcon,
    textIcon: heweatherTextIcon,
  },
  {
    id: 'bilibili',
    type: 'bilibili',
    label: '哔哩哔哩',
    name: 'B 站视频',
    description: '识别聊天里的 B 站链接，抓取视频信息、字幕并生成总结',
    tags: ['视频信息', '字幕转写', '热评'],
    icon: bilibiliIcon,
    textIcon: bilibiliTextIcon,
  },
  {
    id: 'mimo-tts',
    type: 'mimo_tts',
    label: 'MiMo 语音',
    name: 'MiMo 语音',
    description: '接入小米 MiMo 语音合成，让 AI 用语音回复',
    tags: ['语音合成', '预置音色', '风格指令'],
    icon: mimoIcon,
    textIcon: mimoTextIcon,
  },
  {
    id: 'rsshub',
    type: 'rsshub',
    label: 'RSS 订阅',
    name: 'RSS 订阅',
    description: '给 AI 攒一份话题素材，让它主动开口时有的聊',
    tags: ['订阅抓取', '话题素材', '主动开口'],
    icon: rsshubIcon,
  },
]

export function connectorPresetOf(type: ConnectorType): ConnectorPreset | null {
  return CONNECTOR_PRESETS.find((preset) => preset.type === type) ?? null
}

/**
 * 连接器搜索：名称、描述与能力标签都参与匹配，空格分隔的多个词需要全部命中。
 * 空查询原样返回，保证新增连接器后无需改过滤逻辑。
 */
export function filterConnectorPresets(
  presets: ConnectorPreset[],
  query: string,
): ConnectorPreset[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (terms.length === 0) return presets
  return presets.filter((preset) => {
    const haystack = [preset.label, preset.name, preset.description, ...preset.tags]
      .join(' ')
      .toLowerCase()
    return terms.every((term) => haystack.includes(term))
  })
}
