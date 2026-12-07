import { z } from 'zod'
import { AI_CONTEXT_TIERS } from '../constants'

/**
 * Neno 助手的客户端指令协议。
 *
 * 模型只能从固定枚举里挑动作，参数由 zod 校验；服务端负责把指令块从正文里剥出来
 * 写进消息 meta，客户端渲染成确认卡片，用户点了才真正落地。
 * 指令只表达「想改成什么」，不携带任何密钥——密钥永远走配置卡片直接提交。
 */

export const NENO_ACTION_TYPES = [
  'set_theme',
  'set_accent',
  'set_notify',
  'set_default_model',
  'set_context_tier',
  'navigate',
  'read_settings',
] as const

export type NenoActionType = (typeof NENO_ACTION_TYPES)[number]

const AccentSchema = z.enum(['blue', 'violet', 'green', 'orange', 'pink', 'claude', 'mono'])

const ThemeSchema = z.enum(['light', 'dark', 'system'])

/** 设置页路由白名单：只允许跳到这些前缀，避免模型拼出任意路径 */
export const NENO_NAV_PREFIXES = ['/settings', '/c', '/contacts', '/moments'] as const

const NavigateSchema = z.object({
  type: z.literal('navigate'),
  to: z.string().min(1).max(200),
})

const SetThemeSchema = z.object({ type: z.literal('set_theme'), theme: ThemeSchema })

const SetAccentSchema = z.object({ type: z.literal('set_accent'), accent: AccentSchema })

const SetNotifySchema = z.object({
  type: z.literal('set_notify'),
  desktopEnabled: z.boolean().optional(),
  soundEnabled: z.boolean().optional(),
  showPreview: z.boolean().optional(),
  dmLevel: z.enum(['all', 'mentions', 'none']).optional(),
  groupLevel: z.enum(['all', 'mentions', 'none']).optional(),
  dndEnabled: z.boolean().optional(),
  dndStart: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  dndEnd: z.string().regex(/^\d{2}:\d{2}$/).optional(),
})

const SetDefaultModelSchema = z.object({
  type: z.literal('set_default_model'),
  model: z.string().min(1).max(120),
  providerId: z.string().min(1).max(60).optional(),
})

const SetContextTierSchema = z.object({
  type: z.literal('set_context_tier'),
  tier: z.enum(AI_CONTEXT_TIERS),
})

const ReadSettingsSchema = z.object({
  type: z.literal('read_settings'),
  section: z.enum(['ai', 'appearance', 'notification', 'usage', 'about', 'account']),
})

export const NenoActionSchema = z.discriminatedUnion('type', [
  SetThemeSchema,
  SetAccentSchema,
  SetNotifySchema,
  SetDefaultModelSchema,
  SetContextTierSchema,
  NavigateSchema,
  ReadSettingsSchema,
])

export type NenoAction = z.infer<typeof NenoActionSchema>

/** 只读动作不需要确认，直接执行后把结果喂回对话 */
export function isReadOnlyAction(action: NenoAction): boolean {
  return action.type === 'read_settings'
}

/** 跳转不改任何数据，也不用确认 */
export function isPassiveAction(action: NenoAction): boolean {
  return action.type === 'navigate' || action.type === 'read_settings'
}

/** 一次回复最多接受的指令条数，防止模型刷屏 */
export const NENO_ACTION_LIMIT = 4

const ACTION_PATTERN = /\[\[\s*action\s*:\s*(\{[^\n]*?\})\s*\]\]/gi

export interface NenoActionParseResult {
  /** 通过校验的指令 */
  actions: NenoAction[]
  /** 剥掉指令块后的正文 */
  text: string
}

function sanitizeNavigate(action: NenoAction): NenoAction | null {
  if (action.type !== 'navigate') return action
  const target = action.to.trim()
  if (!NENO_NAV_PREFIXES.some((prefix) => target === prefix || target.startsWith(`${prefix}/`) || target.startsWith(`${prefix}?`))) {
    return null
  }
  return { type: 'navigate', to: target }
}

/**
 * 从模型回复里取出指令并返回干净正文。
 * 坏 JSON 与校验失败的动作直接丢弃——宁可少改一项，也不能让半截参数落到客户端。
 */
export function extractNenoActions(text: string): NenoActionParseResult {
  const actions: NenoAction[] = []
  const pattern = new RegExp(ACTION_PATTERN.source, 'gi')
  let match: RegExpExecArray | null
  while ((match = pattern.exec(text)) !== null) {
    if (actions.length >= NENO_ACTION_LIMIT) break
    let raw: unknown
    try {
      raw = JSON.parse(match[1]!)
    } catch {
      continue
    }
    const parsed = NenoActionSchema.safeParse(raw)
    if (!parsed.success) continue
    // set_notify 只给了 type 等于什么都没改，直接丢掉
    if (parsed.data.type === 'set_notify' && Object.keys(parsed.data).length <= 1) continue
    const sanitized = sanitizeNavigate(parsed.data)
    if (sanitized) actions.push(sanitized)
  }

  return { actions, text: stripNenoActions(text) }
}

export function stripNenoActions(text: string): string {
  return text
    .replace(new RegExp(ACTION_PATTERN.source, 'gi'), '')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** 提示词里的协议说明；指令块由系统剥离，用户看不到 */
export function nenoActionInstruction(): string {
  return [
    '你能直接改这款软件的设置。需要改动时，在回复最后单独起行写指令，一行一条：',
    '[[action:{"type":"set_theme","theme":"dark"}]]',
    '[[action:{"type":"set_accent","accent":"violet"}]]',
    '[[action:{"type":"set_notify","desktopEnabled":false}]]',
    '[[action:{"type":"set_default_model","model":"gpt-4o-mini"}]]',
    '[[action:{"type":"set_context_tier","tier":"balanced"}]]',
    '[[action:{"type":"navigate","to":"/settings/ai"}]]',
    '[[action:{"type":"read_settings","section":"ai"}]]',
    '可选值：theme 为 light/dark/system；accent 为 blue/violet/green/orange/pink/claude/mono；',
    'tier 为 lean/balanced/full。',
    '这些行会由系统剥离，用户看不到；不要把它们写进正文，也不要解释指令本身。',
    '不要修改服务商密钥、登录状态、服务器地址或删除任何数据——这些你没有权限。',
  ].join('\n')
}

/** 引导期判断用户输入的是不是一段 API Key */
export function isLikelyApiKey(text: string): boolean {
  const value = text.trim()
  if (value.length < 20 || value.length > 400) return false
  if (/\s/.test(value)) return false
  return /^sk[-_][A-Za-z0-9._~-]+$/.test(value) || /^AIza[A-Za-z0-9_-]{20,}$/.test(value) || /^[A-Za-z0-9]{32,}$/.test(value)
}

/** 打码展示：只留前 6 位与后 4 位 */
export function maskApiKey(key: string): string {
  const value = key.trim()
  if (value.length <= 10) return '••••'
  return `${value.slice(0, 6)}••••${value.slice(-4)}`
}
