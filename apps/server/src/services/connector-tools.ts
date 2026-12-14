import {
  connectorModeOf,
  type ChatToolDef,
  type ConnectorActionMeta,
  type ConnectorConfig,
} from '@nenochat/shared'
import type { DB } from '../db'
import * as repo from '../db/repo/connectors'
import { listRuntimes } from '../connectors/registry'
import { invocationOf } from './connector-service'
import { buildWebSearchToolset } from './web-search-bridge'
import type { ToolCallContext } from '../connectors/types'

export interface ConnectorToolsetOptions {
  /** 动作开始时回调：服务端用来推送实时进度 */
  onActionStart?: (kind: ConnectorActionMeta['kind']) => void
  /** 动作成功完成时回调 */
  onActionDone?: (action: ConnectorActionMeta) => void
  /** send_voice 登记：语音由调用方在本轮生成结束后落地 */
  onVoiceRequest?: (text: string) => void
}

export interface ConnectorToolset {
  /** 供上游 tools 字段使用的工具定义，只有工具模式的连接器才会注册 */
  tools: ChatToolDef[]
  /** 执行一次工具调用；失败以文本返回给模型，不中断生成 */
  call: (name: string, argsJson: string) => Promise<string>
  /** 调用名 → 中文展示名，用于实时进度提示 */
  labelOf: (name: string) => string
  /** 本轮成功执行过的连接器动作 */
  actions: () => ConnectorActionMeta[]
}

function configOf(row: { config: string }): ConnectorConfig {
  try {
    const parsed = JSON.parse(row.config || '{}') as ConnectorConfig
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function parseArgs(argsJson: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(argsJson || '{}') as unknown
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

interface ToolRoute {
  runtime: ReturnType<typeof listRuntimes>[number]
  row: repo.ConnectorRow
}

/**
 * 按已启用连接器的调用方式组装 function calling 工具集。
 * 工具定义来自注册表：内置连接器沿用历史工具名，外部插件带 `connector_<插件>_` 前缀。
 * 关键词模式仍由 connector-context 处理。
 */
export async function buildConnectorToolset(
  db: DB,
  ownerId: string,
  options: ConnectorToolsetOptions = {},
): Promise<ConnectorToolset> {
  const [rows, webSearchTools] = await Promise.all([
    repo.listEnabledConnectors(db, ownerId),
    buildWebSearchToolset(db, ownerId),
  ])
  const rowOfType = new Map<string, repo.ConnectorRow>()
  for (const row of rows) {
    if (!rowOfType.has(row.type)) rowOfType.set(row.type, row)
  }

  const tools: ChatToolDef[] = []
  const labels: Record<string, string> = {}
  const routes = new Map<string, ToolRoute>()
  const executed: ConnectorActionMeta[] = []

  for (const runtime of listRuntimes()) {
    const row = rowOfType.get(runtime.id)
    if (!row) continue
    if (connectorModeOf(configOf(row)) !== 'tool') continue
    for (const def of runtime.toolDefs) {
      const name = def.function.name
      // 同名工具只保留先注册的一个：内置连接器排在注册表前面，行为与改造前一致
      if (routes.has(name)) continue
      routes.set(name, { runtime, row })
      labels[name] = runtime.toolLabels[name] ?? runtime.manifest.name
      tools.push(def)
    }
  }

  // 网络搜索是独立设置，工具名沿用 connector_web_search，合并后模型侧无需改动
  for (const def of webSearchTools.tools) {
    const name = def.function.name
    if (routes.has(name)) continue
    tools.push(def)
    labels[name] = webSearchTools.labelOf(name)
  }

  const record = (action: ConnectorActionMeta): void => {
    executed.push(action)
    options.onActionDone?.(action)
  }

  const ctx: ToolCallContext = {
    db,
    ownerId,
    onActionStart: options.onActionStart,
    onActionDone: options.onActionDone,
    onVoiceRequest: options.onVoiceRequest,
    record,
  }

  const call = async (name: string, argsJson: string): Promise<string> => {
    if (webSearchTools.has(name)) {
      try {
        return await webSearchTools.call(name, argsJson, ctx)
      } catch (e) {
        return `工具执行失败：${e instanceof Error ? e.message : '未知错误'}`
      }
    }
    const route = routes.get(name)
    if (!route) return `没有名为「${name}」的工具。`
    if (!route.runtime.callTool) return `连接器「${route.runtime.manifest.name}」不支持工具调用。`
    try {
      return await route.runtime.callTool(
        invocationOf(route.row, ownerId),
        name,
        parseArgs(argsJson),
        ctx,
      )
    } catch (e) {
      return `工具执行失败：${e instanceof Error ? e.message : '未知错误'}`
    }
  }

  return {
    tools,
    call,
    labelOf: (name) => labels[name] ?? name,
    actions: () => [...executed],
  }
}
