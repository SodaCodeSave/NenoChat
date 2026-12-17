import { one, run, type DB } from '../db'
import * as ai from '../db/repo/ai'
import { isModelEnabled } from '../services/ai-service'
import { APP_VERSION } from '../version'
import type { Connection } from './store'

export type CommandName = 'nc' | 'help' | 'ping' | 'status' | 'model' | 'silent' | 'setModel'

export interface ParsedCommand {
  name: CommandName
  args: string
}

const OWNER_ONLY: ReadonlySet<CommandName> = new Set<CommandName>(['status', 'model', 'silent', 'setModel'])

const HELP = [
  '内置指令：',
  '#nc 服务器信息',
  '#ping 测试延迟',
  '#help 查看指令列表',
  '#status 连接状态（仅主人）',
  '#model 当前模型（仅主人）',
  '/silent 开关静音（仅主人）',
  '/model 模型名 切换模型，留空恢复默认（仅主人）',
  '/绑定群 配对码 将当前群加入名单，配对码在设置页生成',
].join('\n')

/** 解析内置的 # 查询与 / 执行指令，非内置指令返回 null */
export function parseCommand(content: string): ParsedCommand | null {
  const text = content.trim()
  const info = /^#(nc|help|ping|status|model)(?:\s+([\s\S]*))?$/i.exec(text)
  if (info) return { name: info[1]!.toLowerCase() as CommandName, args: (info[2] ?? '').trim() }
  if (/^\/silent\s*$/i.test(text)) return { name: 'silent', args: '' }
  const change = /^\/model(?:\s+([\s\S]*))?$/i.exec(text)
  if (change) return { name: 'setModel', args: (change[1] ?? '').trim() }
  return null
}

/** 判断指令是否需要配对主人身份 */
export function isOwnerOnly(name: CommandName): boolean {
  return OWNER_ONLY.has(name)
}

/** 解析当前连接实际使用的服务商，供模型展示与校验复用 */
type ActiveSession = { conversation_id: string; persona_id: string } | null | undefined

async function resolveProvider(db: DB, row: Connection, session: ActiveSession) {
  const [persona, fullSession, settings, shared] = await Promise.all([
    session?.persona_id ? ai.findPersona(db, session.persona_id) : Promise.resolve(undefined),
    session ? ai.findSession(db, session.conversation_id) : Promise.resolve(undefined),
    ai.readGlobalSettings(db, row.owner_id),
    ai.isSharedModeEnabled(db),
  ])
  const pinned = shared ? null : fullSession?.provider_id ?? persona?.provider_id ?? null
  const defaultProviderId = !shared && !pinned ? settings.defaultModelProviderId : null
  const providerId = pinned ?? defaultProviderId
  return providerId ? ai.findProvider(db, providerId)
    : ai.defaultProvider(db, shared ? ai.SYSTEM_AI_OWNER_ID : row.owner_id)
}

/** 执行内置指令并返回直接回复文本。调用方需先按 isOwnerOnly 判定权限。 */
export async function handleCommand(
  db: DB, row: Connection, command: ParsedCommand, context: {
    session: ActiveSession
    receivedAt: number
  },
): Promise<string> {
  const { name, args } = command
  if (name === 'nc') return `NenoChat ${APP_VERSION}\n平台：${process.platform}-${process.arch}`
  if (name === 'help') return HELP
  if (name === 'ping') return `pong · 延迟 ${Math.max(0, Date.now() - context.receivedAt)}ms`
  if (name === 'status') {
    const persona = context.session?.persona_id ? await ai.findPersona(db, context.session.persona_id) : undefined
    const queue = await one<{ count: number }>(db, `
      SELECT COUNT(*) AS count FROM im_events
      WHERE connection_id = ? AND status IN ('pending','generating','ready','sending')`, [row.id])
    return [
      `连接：${row.status}`,
      `角色：${persona?.name ?? '未设置'}`,
      `会话：${context.session?.conversation_id ?? '未绑定'}`,
      `静音：${row.silent ? '开' : '关'}`,
      `待处理：${queue?.count ?? 0}`,
    ].join('\n')
  }
  if (name === 'model') {
    const provider = await resolveProvider(db, row, context.session)
    const persona = context.session?.persona_id ? await ai.findPersona(db, context.session.persona_id) : undefined
    const model = row.model_override ?? persona?.model_override ?? provider?.model ?? '未配置'
    return `模型：${model}\n服务商：${provider?.name ?? '未配置'}`
  }
  if (name === 'silent') {
    const next = !row.silent
    await run(db, 'UPDATE im_connections SET silent = ? WHERE id = ?', [next ? 1 : 0, row.id])
    return next ? '已开启静音，不再自动回复普通消息。' : '已关闭静音，恢复自动回复。'
  }
  const model = args
  if (!model) {
    await run(db, 'UPDATE im_connections SET model_override = NULL WHERE id = ?', [row.id])
    return '已恢复默认模型。'
  }
  if (Array.from(model).length > 128 || /[\p{Cc}]/u.test(model)) return '模型名无效。'
  const provider = await resolveProvider(db, row, context.session)
  if (!provider) return '当前没有可用的模型服务商。'
  if (!isModelEnabled(provider, model)) return `模型 ${model} 在当前服务商不可用。`
  await run(db, 'UPDATE im_connections SET model_override = ? WHERE id = ?', [model, row.id])
  return `已切换模型为 ${model}。`
}
