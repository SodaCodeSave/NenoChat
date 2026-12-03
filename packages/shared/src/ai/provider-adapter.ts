/**
 * Provider 消息结构适配。
 *
 * 上下文构建（prompt.ts）只产出一种「规范消息」：system / user / assistant / tool。
 * 不同上游对这条规范的接受程度不一样：
 * - 多数 OpenAI 兼容端点：接受多段 system 消息，散落在历史里也没问题
 * - OpenAI 推理模型（o1/o3/gpt-5 系）：只认开头的 developer 消息，不接受中途的 system
 * - 少数自建端点：完全没有 system 角色
 *
 * 这里负责把规范消息「装箱」成目标上游能吃的形状。字段一个都不丢：
 * 不能放 system 的内容会被合并进首条消息，而不是被删掉。
 */
import type { ChatContentPart, ChatMessage, ChatToolCall } from './prompt'

export type ProviderSystemRole = 'system' | 'developer' | 'none'

export interface ProviderPromptProfile {
  id: string
  /** 承载系统指令的角色 */
  systemRole: ProviderSystemRole
  /** 是否把所有 system 内容合并到开头一条（推理模型只接受开头一段） */
  hoistSystem: boolean
  /** 是否合并相邻同角色的纯文本消息，减少上游对「连续同角色」的挑剔 */
  mergeSameRole: boolean
}

export interface PackedMessage {
  role: 'system' | 'developer' | 'user' | 'assistant' | 'tool'
  content: string | ChatContentPart[] | null
  tool_call_id?: string
  tool_calls?: ChatToolCall[]
}

/** 标准 OpenAI 兼容端点：多段 system 原样保留，只合并相邻同角色 */
export const OPENAI_COMPATIBLE_PROFILE: ProviderPromptProfile = {
  id: 'openai-compatible',
  systemRole: 'system',
  hoistSystem: false,
  mergeSameRole: true,
}

/** 推理模型：首条 developer，其余 system 一律上提到开头（中途不允许出现） */
export const REASONING_MODEL_PROFILE: ProviderPromptProfile = {
  id: 'reasoning-developer',
  systemRole: 'developer',
  hoistSystem: true,
  mergeSameRole: true,
}

/** 完全不支持系统角色：系统内容变成首条 user 的前缀 */
export const NO_SYSTEM_ROLE_PROFILE: ProviderPromptProfile = {
  id: 'user-prefix',
  systemRole: 'none',
  hoistSystem: true,
  mergeSameRole: true,
}

/** o1 / o3 / o4 / gpt-5 / codex 系走 developer 角色 */
const REASONING_MODEL = /^(o[1-4]|gpt-5|codex)/i

/**
 * 按模型名推断上游的消息结构。
 * 只在明确知道差异时切换，其余一律走标准形态——猜错比不猜更贵。
 */
export function resolveProviderProfile(input: {
  model?: string | null
  baseUrl?: string | null
}): ProviderPromptProfile {
  const model = (input.model ?? '').trim()
  if (REASONING_MODEL.test(model)) return REASONING_MODEL_PROFILE
  return OPENAI_COMPATIBLE_PROFILE
}

function textOf(message: PackedMessage): string {
  if (!message.content) return ''
  if (typeof message.content === 'string') return message.content
  return message.content
    .map((part) => (part.type === 'text' ? part.text : ''))
    .filter((text) => text.length > 0)
    .join('\n')
}

/** 工具轮次不能合并：tool_calls 与 tool_call_id 必须一一对应 */
function mergeable(a: PackedMessage, b: PackedMessage): boolean {
  if (a.role !== b.role) return false
  if (a.role === 'tool') return false
  if (a.tool_calls?.length || b.tool_calls?.length) return false
  if (a.tool_call_id || b.tool_call_id) return false
  return typeof a.content === 'string' && typeof b.content === 'string'
}

function mergeSameRole(messages: PackedMessage[]): PackedMessage[] {
  const out: PackedMessage[] = []
  for (const message of messages) {
    const last = out[out.length - 1]
    if (last && mergeable(last, message)) {
      out[out.length - 1] = { ...last, content: `${last.content}\n\n${message.content}` }
      continue
    }
    out.push({ ...message })
  }
  return out
}

/**
 * 把规范消息装箱成上游消息。
 * 不修改入参；返回的数组可以安全地序列化进请求体。
 */
export function packProviderMessages(
  messages: ChatMessage[],
  profile: ProviderPromptProfile = OPENAI_COMPATIBLE_PROFILE,
): PackedMessage[] {
  const source: PackedMessage[] = messages.map((message) => {
    const copy: PackedMessage = { role: message.role, content: message.content }
    if (message.tool_call_id) copy.tool_call_id = message.tool_call_id
    if (message.tool_calls?.length) copy.tool_calls = message.tool_calls
    return copy
  })

  if (!profile.hoistSystem && profile.systemRole !== 'none') {
    const renamed = source.map((message) =>
      message.role === 'system' ? { ...message, role: profile.systemRole as 'system' | 'developer' } : message,
    )
    return profile.mergeSameRole ? mergeSameRole(renamed) : renamed
  }

  const systems = source.filter((message) => message.role === 'system')
  const rest = source.filter((message) => message.role !== 'system')
  const systemText = systems.map(textOf).filter((text) => text.trim().length > 0).join('\n\n')

  if (profile.systemRole === 'none') {
    if (systemText) {
      const prefix = `【系统设定】\n${systemText}`
      const firstUser = rest.findIndex((message) => message.role === 'user')
      if (firstUser >= 0) {
        const target = rest[firstUser]!
        rest[firstUser] =
          typeof target.content === 'string'
            ? { ...target, content: `${prefix}\n\n${target.content}` }
            : { ...target, content: [{ type: 'text', text: prefix }, ...(target.content ?? [])] }
      } else {
        rest.push({ role: 'user', content: prefix })
      }
    }
    return profile.mergeSameRole ? mergeSameRole(rest) : rest
  }

  const packed: PackedMessage[] = []
  if (systemText) packed.push({ role: profile.systemRole, content: systemText })
  packed.push(...rest)
  return profile.mergeSameRole ? mergeSameRole(packed) : packed
}
