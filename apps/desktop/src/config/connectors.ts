import deepseekIcon from '@lobehub/icons-static-svg/icons/deepseek-color.svg?raw'
import deepseekTextIcon from '@lobehub/icons-static-svg/icons/deepseek-text.svg?raw'
import bilibiliIcon from '@lobehub/icons-static-svg/icons/bilibili-color.svg?raw'
import bilibiliTextIcon from '@lobehub/icons-static-svg/icons/bilibili-text.svg?raw'
import heweatherIcon from '@/assets/heweather-icon.svg?raw'
import heweatherTextIcon from '@/assets/heweather-text.svg?raw'
import rsshubIcon from '@/assets/rsshub-icon.svg?raw'
import mimoIcon from '@lobehub/icons-static-svg/icons/xiaomimimo.svg?raw'
import mimoTextIcon from '@lobehub/icons-static-svg/icons/xiaomimimo-text.svg?raw'
import type { ConnectorPluginView, ConnectorType } from '@nenochat/shared'

/**
 * 功能标签：比能力标签更高一层的分类，卡片上可点击筛选。
 * 新增连接器从这里取值，避免各处手写字符串不一致。
 */
export const CONNECTOR_FEATURES = ['外部信息获取', '工具调用', '语音处理', '文件操作'] as const
export type ConnectorFeature = (typeof CONNECTOR_FEATURES)[number]

/** 功能标签的说明，用作标签按钮的悬浮提示 */
export const CONNECTOR_FEATURE_HINTS: Record<ConnectorFeature, string> = {
  外部信息获取: '能从外部拉取资料：网页、视频、天气、订阅源',
  工具调用: '注册成 function calling 工具，AI 可按需调用',
  语音处理: '负责输入输出声音：语音合成、语音识别',
  文件操作: '读写本地或远端文件，目前还没有连接器使用',
}

export interface ConnectorPreset {
  id: string
  type: ConnectorType
  /** builtin 由客户端内置，external 来自服务端插件目录（缺省按 builtin 处理） */
  kind?: 'builtin' | 'external'
  /** 卡片标题 */
  label: string
  /** 新建连接器时写入的默认名称 */
  name: string
  description: string
  /** 功能标签：高层分类，可点击筛选 */
  features: ConnectorFeature[]
  /** 能力标签：具体能做什么，同时参与连接器搜索 */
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
    features: ['外部信息获取', '工具调用'],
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
    features: ['外部信息获取', '工具调用'],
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
    features: ['外部信息获取', '工具调用'],
    tags: ['视频信息', '字幕转写', '热评'],
    icon: bilibiliIcon,
    textIcon: bilibiliTextIcon,
  },
  {
    id: 'mimo',
    type: 'mimo',
    label: 'MiMo 语音',
    name: 'MiMo 语音',
    description: '接入小米 MiMo：让 AI 用语音回复，也能把你说的话转成文字',
    features: ['工具调用', '语音处理'],
    tags: ['语音合成', '语音转文字', '预置音色', '风格指令'],
    icon: mimoIcon,
    textIcon: mimoTextIcon,
  },
  {
    id: 'rsshub',
    type: 'rsshub',
    label: 'RSS 订阅',
    name: 'RSS 订阅',
    description: '给 AI 攒一份话题素材，让它主动开口时有的聊',
    features: ['外部信息获取'],
    tags: ['订阅抓取', '话题素材', '主动开口'],
    icon: rsshubIcon,
  },
]

/** 外部连接器的通用图标：内置插件各有品牌图标，插件包只给 data URI 或留空 */
const EXTERNAL_ICON = `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M9 3v3M15 3v3M7 6h10a1 1 0 0 1 1 1v4.5a6 6 0 0 1-6 6 6 6 0 0 1-6-6V7a1 1 0 0 1 1-1Z" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><path d="M12 17.5V21" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>`

/**
 * 把服务端下发的插件视图转成卡片。
 * 外部连接器没有内置的功能标签体系，按能力粗略归类，保证筛选与搜索仍可用。
 */
export function pluginPresetOf(plugin: ConnectorPluginView): ConnectorPreset {
  const features: ConnectorFeature[] = ['外部信息获取']
  if (plugin.modes.includes('tool') || plugin.modes.includes('keyword')) features.push('工具调用')
  return {
    id: `plugin-${plugin.id}`,
    type: plugin.id,
    kind: 'external',
    label: plugin.name,
    name: plugin.name,
    description: plugin.description || `外部连接器 v${plugin.version}`,
    features,
    tags: [
      `v${plugin.version}`,
      ...(plugin.modes.includes('tool') ? ['工具模式'] : []),
      ...(plugin.modes.includes('keyword') ? ['关键词模式'] : []),
      ...plugin.tools.slice(0, 2).map((tool) => tool.name),
    ],
    icon: plugin.icon || EXTERNAL_ICON,
  }
}

export function connectorPresetOf(type: ConnectorType): ConnectorPreset | null {
  return CONNECTOR_PRESETS.find((preset) => preset.type === type) ?? null
}

/**
 * 连接器搜索：名称、描述、功能标签与能力标签都参与匹配，
 * 空格分隔的多个词需要全部命中；feature 非空时先按功能标签过滤。
 */
export function filterConnectorPresets(
  presets: ConnectorPreset[],
  query: string,
  feature: ConnectorFeature | null = null,
): ConnectorPreset[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  return presets.filter((preset) => {
    if (feature && !preset.features.includes(feature)) return false
    if (terms.length === 0) return true
    const haystack = [
      preset.label,
      preset.name,
      preset.description,
      ...preset.features,
      ...preset.tags,
    ]
      .join(' ')
      .toLowerCase()
    return terms.every((term) => haystack.includes(term))
  })
}
