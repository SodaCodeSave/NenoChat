import type { Router } from 'vue-router'
import {
  AI_CONTEXT_LIMITS,
  ThemeMode,
  type NenoAction,
  type NotificationSettings,
} from '@nenochat/shared'
import { notificationSettingsApi } from '@/api/endpoints'
import { useAiStore } from '@/stores/ai'
import { useUiStore } from '@/stores/ui'
import { CLIENT_VERSION } from '@/version'

const THEME_LABELS: Record<string, string> = {
  light: '浅色',
  dark: '深色',
  system: '跟随系统',
}

const ACCENT_LABELS: Record<string, string> = {
  blue: '经典蓝',
  violet: '星河紫',
  green: '松石绿',
  orange: '落日橙',
  pink: '莓果粉',
  claude: 'Claude',
  mono: '反色',
}

const TIER_LABELS: Record<string, string> = {
  lean: '省流量',
  balanced: '均衡',
  full: '完整',
}

const SECTION_LABELS: Record<string, string> = {
  ai: '设置 · AI',
  appearance: '设置 · 外观',
  notification: '设置 · 通知',
  usage: '设置 · 用量',
  about: '设置 · 关于',
  account: '设置 · 账号',
}

const NOTIFY_LABELS: Record<string, string> = {
  desktopEnabled: '桌面通知',
  soundEnabled: '提示音',
  showPreview: '消息预览',
  dmLevel: '私聊提醒',
  groupLevel: '群聊提醒',
  dndEnabled: '免打扰',
  dndStart: '免打扰开始',
  dndEnd: '免打扰结束',
}

function notifyValue(key: keyof NotificationSettings, value: unknown): string {
  if (typeof value === 'boolean') return value ? '开启' : '关闭'
  const level = { all: '全部', mentions: '仅提及', none: '全部关闭' } as Record<string, string>
  return level[String(value)] ?? String(value)
}

/** 卡片上展示的一句话：只描述要改成什么，不假装知道旧值 */
export function describeNenoAction(action: NenoAction): { title: string; detail?: string } {
  switch (action.type) {
    case 'set_theme':
      return { title: '主题', detail: `改为「${THEME_LABELS[action.theme]}」` }
    case 'set_accent':
      return { title: '强调色', detail: `改为「${ACCENT_LABELS[action.accent] ?? action.accent}」` }
    case 'set_notify': {
      const parts = Object.entries(action)
        .filter(([key]) => key !== 'type')
        .map(([key, value]) => `${NOTIFY_LABELS[key] ?? key} ${notifyValue(key as keyof NotificationSettings, value)}`)
      return { title: '通知设置', detail: parts.join(' · ') }
    }
    case 'set_default_model':
      return { title: '默认模型', detail: action.model }
    case 'set_context_tier':
      return { title: '上下文档位', detail: TIER_LABELS[action.tier] ?? action.tier }
    case 'navigate':
      return { title: '打开页面', detail: action.to }
    case 'read_settings':
      return { title: '读取设置', detail: SECTION_LABELS[action.section] ?? action.section }
  }
}

function readSettingsText(section: string): string {
  const ui = useUiStore()
  const ai = useAiStore()
  if (section === 'ai') {
    const provider = ai.providers.find((item) => item.id === ai.globalSettings?.defaultModelProviderId)
    return [
      `默认模型：${ai.globalSettings?.defaultModel ?? '未设置'}`,
      `服务商：${provider?.name ?? '未设置'}`,
      `上下文档位：${TIER_LABELS[ai.globalSettings?.contextLimits?.tier ?? 'balanced']}`,
      `流式输出：${ai.globalSettings?.streamEnabled ? '开' : '关'} · 分段发送：${ai.globalSettings?.segmentEnabled ? '开' : '关'}`,
    ].join('\n')
  }
  if (section === 'appearance') {
    return [
      `主题：${THEME_LABELS[ui.resolvedTheme] ?? ui.resolvedTheme}`,
      `强调色：${ACCENT_LABELS[ui.accent] ?? ui.accent}`,
      `字号：${Math.round(ui.fontScale * 100)}%`,
      `减少动效：${ui.reduceMotion ? '开' : '关'}`,
    ].join('\n')
  }
  if (section === 'about') {
    return `客户端 ${CLIENT_VERSION}`
  }
  return '这个分区暂时只支持在设置页里查看'
}

/**
 * 执行一条助手指令。失败时把原因交回卡片，不静默吞掉。
 * 只读与跳转不需要用户确认，其余一律由调用方在点击后触发。
 */
export async function applyNenoAction(
  action: NenoAction,
  router: Router,
): Promise<{ ok: boolean; message: string }> {
  const ui = useUiStore()
  const ai = useAiStore()
  try {
    switch (action.type) {
      case 'set_theme': {
        const theme = action.theme as ThemeMode
        ui.setTheme(theme)
        return { ok: true, message: `主题已改为${THEME_LABELS[action.theme]}` }
      }
      case 'set_accent': {
        ui.setAccent(action.accent)
        return { ok: true, message: `强调色已改为${ACCENT_LABELS[action.accent] ?? action.accent}` }
      }
      case 'set_notify': {
        const { type: _type, ...patch } = action
        await notificationSettingsApi.update(patch)
        return { ok: true, message: `通知设置已更新（${Object.keys(patch).length} 项）` }
      }
      case 'set_default_model': {
        await ai.saveSettings({ defaultModel: action.model })
        if (action.providerId) await ai.saveSettings({ defaultModelProviderId: action.providerId })
        return { ok: true, message: `默认模型已改为 ${action.model}` }
      }
      case 'set_context_tier': {
        await ai.saveSettings({ contextLimits: { ...AI_CONTEXT_LIMITS[action.tier] } })
        return { ok: true, message: `上下文档位已改为${TIER_LABELS[action.tier]}` }
      }
      case 'navigate': {
        await router.push(action.to)
        return { ok: true, message: '已打开' }
      }
      case 'read_settings':
        return { ok: true, message: readSettingsText(action.section) }
    }
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : '执行失败' }
  }
}
