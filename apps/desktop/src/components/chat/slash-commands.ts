import type { AiGlobalSettings, AiPersona, AiProvider } from '@nenochat/shared'
import { matchModelIcon, matchProviderIcon } from '@/config/ai-providers'

/** 应用内聊天支持的斜杠指令 */
export type SlashCommandName = 'model' | 'help'

export interface SlashCommandDef {
  name: SlashCommandName
  /** 输入框里展示的用法 */
  usage: string
  description: string
  /** 是否接受参数：补全指令后自动补一个空格，方便继续补参数 */
  takesArgs: boolean
}

export const SLASH_COMMANDS: SlashCommandDef[] = [
  {
    name: 'model',
    usage: '/model [供应商/模型名]',
    description: '查看当前模型，或切换当前角色使用的模型',
    takesArgs: true,
  },
  {
    name: 'help',
    usage: '/help',
    description: '查看可用指令',
    takesArgs: false,
  },
]

/** 指令执行结果给到上层弹提示用的文案 */
export const SLASH_HELP_TEXT = SLASH_COMMANDS.map(
  (command) => `${command.usage}  ${command.description}`,
).join('\n')

export interface ModelCandidate {
  providerId: string
  providerName: string
  model: string
  /** 补全与展示使用的完整参数：供应商/模型名 */
  value: string
  /** 模型家族图标，匹配不到时回落到服务商图标 */
  icon?: string | null
}

export interface SlashSuggestion {
  kind: 'command' | 'model'
  id: string
  label: string
  description?: string
  /** 选中后写回输入框的完整文本 */
  insert: string
  icon?: string | null
}

export interface SlashState {
  kind: 'command' | 'model'
  query: string
  items: SlashSuggestion[]
}

export interface SlashCommandPayload {
  name: SlashCommandName | 'unknown'
  args: string
  raw: string
}

/**
 * 解析输入框里的指令：只认单行且以 / 开头的整条文本。
 * 未知名也返回出来，由上层决定提示而不是当聊天消息发出去。
 */
export function parseSlashCommand(text: string): SlashCommandPayload | null {
  if (!text.startsWith('/') || /[\r\n]/.test(text)) return null
  const value = text.trim()
  const match = /^\/([a-zA-Z][a-zA-Z0-9_-]*)(?:\s+([\s\S]*))?$/.exec(value)
  if (!match) return { name: 'unknown', args: '', raw: value }
  const name = match[1]!.toLowerCase()
  const args = (match[2] ?? '').trim()
  if (name === 'model' || name === 'help') return { name, args, raw: value }
  return { name: 'unknown', args: '', raw: value }
}

/**
 * 按服务商列出可选模型：角色/会话能选的只有启用项；
 * 服务商还没配置模型列表时回退到拉取到的全量列表。
 */
export function listModelCandidates(
  providers: AiProvider[],
  modelsByProvider: Record<string, string[]>,
): ModelCandidate[] {
  const out: ModelCandidate[] = []
  for (const provider of providers) {
    const configured = provider.models ?? []
    const models =
      configured.length > 0
        ? configured.filter((entry) => entry.enabled).map((entry) => entry.model)
        : (modelsByProvider[provider.id] ?? [])
    for (const model of models) {
      out.push({
        providerId: provider.id,
        providerName: provider.name,
        model,
        value: `${provider.name}/${model}`,
        icon: matchModelIcon(model) ?? matchProviderIcon(provider.name, provider.baseUrl),
      })
    }
  }
  return out
}

/** 根据输入框当前文本算出要展示的补齐候选；没有可补的就返回 null */
export function getSlashState(text: string, candidates: ModelCandidate[]): SlashState | null {
  if (!text.startsWith('/') || /[\r\n]/.test(text)) return null
  const spaceIndex = text.search(/\s/)

  // 指令名还没敲完：补全指令
  if (spaceIndex === -1) {
    const token = text.slice(1).toLowerCase()
    // 已经敲完整的指令直接回车执行，不再弹补全（/model 可 Tab 补出空格继续补模型）
    if (SLASH_COMMANDS.some((command) => command.name === token)) return null
    const matches = SLASH_COMMANDS.filter((command) => command.name.startsWith(token))
    if (matches.length === 0) return null
    return {
      kind: 'command',
      query: token,
      items: matches.map((command) => ({
        kind: 'command',
        id: `command:${command.name}`,
        label: command.usage,
        description: command.description,
        insert: command.takesArgs ? `/${command.name} ` : `/${command.name}`,
      })),
    }
  }

  // 参数阶段：只有 /model 支持补模型名
  const commandName = text.slice(1, spaceIndex).toLowerCase()
  if (commandName !== 'model') return null
  const query = text.slice(spaceIndex + 1).trim().toLowerCase()
  // 已经写全一个候选，收起弹窗让回车直接执行
  if (candidates.some((candidate) => candidate.value.toLowerCase() === query)) return null
  const items = candidates
    .filter((candidate) => !query || candidate.value.toLowerCase().includes(query))
    .slice(0, 80)
    .map((candidate) => ({
      kind: 'model' as const,
      id: `model:${candidate.providerId}:${candidate.model}`,
      label: candidate.value,
      insert: `/model ${candidate.value}`,
      icon: candidate.icon ?? null,
    }))
  if (items.length === 0) return null
  return { kind: 'model', query, items }
}

export interface ResolvedModelTarget {
  providerId: string
  providerName: string
  model: string
  /** 规范化后的 供应商/模型名 */
  value: string
}

export type ModelTargetResult =
  | ({ ok: true } & ResolvedModelTarget)
  | { ok: false; reason: 'empty' }
  | { ok: false; reason: 'disabled'; value: string }
  | { ok: false; reason: 'ambiguous'; options: string[] }
  | { ok: false; reason: 'not-found' }

/**
 * 把 /model 的参数解析成服务商与模型：
 * 1. 优先按 供应商/模型名 精确命中（兼容模型名自身带 / 的情况）
 * 2. 没写供应商时按模型名匹配，只有一个服务商提供才放行，同名多个要求写全
 * 3. 供应商存在但模型没配在列表里时允许自由输入（与服务端 isModelEnabled 一致）
 */
export function resolveModelTarget(
  arg: string,
  candidates: ModelCandidate[],
  providers: AiProvider[],
): ModelTargetResult {
  const value = arg.trim()
  if (!value) return { ok: false, reason: 'empty' }
  const lower = value.toLowerCase()

  const exact = candidates.filter((candidate) => candidate.value.toLowerCase() === lower)
  if (exact.length === 1) {
    const hit = exact[0]!
    return {
      ok: true,
      providerId: hit.providerId,
      providerName: hit.providerName,
      model: hit.model,
      value: hit.value,
    }
  }
  if (exact.length > 1) {
    return { ok: false, reason: 'ambiguous', options: exact.map((item) => item.value) }
  }

  // 按服务商名前缀解析：长的名字优先，避免 A 与 A/B 这种名字互抢
  const prefixed = providers
    .map((provider) => ({ provider, prefix: `${provider.name}/` }))
    .filter(({ prefix }) => lower.startsWith(prefix.toLowerCase()) && value.length > prefix.length)
    .sort((a, b) => b.prefix.length - a.prefix.length)
  if (prefixed.length > 0) {
    const longest = prefixed[0]!.prefix.length
    const tops = prefixed.filter((item) => item.prefix.length === longest)
    const providerIds = new Set(tops.map((item) => item.provider.id))
    if (providerIds.size > 1) {
      return {
        ok: false,
        reason: 'ambiguous',
        options: tops.map((item) => item.prefix),
      }
    }
    const { provider, prefix } = tops[0]!
    const typedModel = value.slice(prefix.length)
    if (!typedModel) return { ok: false, reason: 'not-found' }
    const listed = candidates.find(
      (candidate) =>
        candidate.providerId === provider.id && candidate.model.toLowerCase() === typedModel.toLowerCase(),
    )
    if (listed) {
      return {
        ok: true,
        providerId: listed.providerId,
        providerName: listed.providerName,
        model: listed.model,
        value: listed.value,
      }
    }
    const disabled = (provider.models ?? []).find(
      (entry) => entry.model.toLowerCase() === typedModel.toLowerCase(),
    )
    if (disabled && !disabled.enabled) {
      return { ok: false, reason: 'disabled', value: `${provider.name}/${disabled.model}` }
    }
    return {
      ok: true,
      providerId: provider.id,
      providerName: provider.name,
      model: typedModel,
      value: `${provider.name}/${typedModel}`,
    }
  }

  // 没写供应商：按模型名精确找，唯一才接受
  const byModel = candidates.filter((candidate) => candidate.model.toLowerCase() === lower)
  if (byModel.length === 1) {
    const hit = byModel[0]!
    return {
      ok: true,
      providerId: hit.providerId,
      providerName: hit.providerName,
      model: hit.model,
      value: hit.value,
    }
  }
  if (byModel.length > 1) {
    return { ok: false, reason: 'ambiguous', options: byModel.map((item) => item.value) }
  }
  return { ok: false, reason: 'not-found' }
}

export interface CurrentModelInfo {
  providerId: string | null
  providerName: string | null
  model: string | null
  /** 没有角色级覆盖、跟随全局默认时置位 */
  inherited: boolean
}

/** 与生成侧保持一致：角色覆盖 → 全局默认模型 → 服务商主模型 */
export function currentPersonaModel(
  persona: AiPersona,
  providers: AiProvider[],
  settings: AiGlobalSettings | null,
): CurrentModelInfo {
  const providerId = persona.providerId ?? settings?.defaultModelProviderId ?? null
  const provider =
    (providerId ? providers.find((item) => item.id === providerId) : undefined) ??
    providers.find((item) => item.isDefault) ??
    providers[0] ??
    null
  const inherited = !persona.modelOverride?.trim()
  const globalModel =
    provider && settings?.defaultModelProviderId === provider.id ? settings.defaultModel?.trim() : null
  const model = persona.modelOverride?.trim() || globalModel || provider?.model || null
  return { providerId: provider?.id ?? null, providerName: provider?.name ?? null, model, inherited }
}

export interface ModelCommandDeps {
  persona: AiPersona | null
  providers: AiProvider[]
  modelsByProvider: Record<string, string[]>
  settings: AiGlobalSettings | null
  /** 更新角色模型覆盖，返回服务端最新角色 */
  updatePersona: (
    personaId: string,
    patch: { providerId: string; modelOverride: string },
  ) => Promise<AiPersona>
  /** 把保存后的角色同步进本地状态 */
  applyPersona?: (persona: AiPersona) => void
}

export interface ModelCommandResult {
  ok: boolean
  message: string
  /** 提示停留时长（毫秒），不传走默认 */
  duration?: number
}

/** 执行 /model：无参数看当前模型，有参数切换当前角色的模型 */
export async function runModelCommand(
  args: string,
  deps: ModelCommandDeps,
): Promise<ModelCommandResult> {
  const persona = deps.persona
  if (!persona) return { ok: false, message: '当前会话没有绑定角色，无法查看或切换模型' }

  const value = args.trim()
  if (!value) {
    const info = currentPersonaModel(persona, deps.providers, deps.settings)
    if (!info.model) {
      return { ok: false, message: '当前角色还没有可用模型，请先配置 AI 服务商' }
    }
    const shown = info.providerName ? `${info.providerName}/${info.model}` : info.model
    return {
      ok: true,
      message: `当前模型：${shown}${info.inherited ? '（跟随默认）' : ''}`,
      duration: 2600,
    }
  }

  if (persona.isAssistant) {
    return { ok: false, message: '通用助手会话不支持切换角色模型' }
  }
  if (persona.isSystem) {
    return { ok: false, message: '内置助手不可修改' }
  }

  const candidates = listModelCandidates(deps.providers, deps.modelsByProvider)
  const resolved = resolveModelTarget(value, candidates, deps.providers)
  if (!resolved.ok) {
    if (resolved.reason === 'disabled') {
      return { ok: false, message: `模型 ${resolved.value} 已在 AI 设置里停用` }
    }
    if (resolved.reason === 'ambiguous') {
      return { ok: false, message: `有多个匹配的模型，请写全供应商：${resolved.options.slice(0, 4).join('、')}` }
    }
    if (resolved.reason === 'empty') {
      return { ok: false, message: '用法：/model 供应商/模型名' }
    }
    return { ok: false, message: '找不到这个模型，用法：/model 供应商/模型名' }
  }

  const updated = await deps.updatePersona(persona.id, {
    providerId: resolved.providerId,
    modelOverride: resolved.model,
  })
  deps.applyPersona?.(updated)
  return { ok: true, message: `已切换模型为 ${resolved.value}` }
}
