import {
  connectorModeOf,
  type ConnectorActionMeta,
  type ConnectorConfig,
} from '@nenochat/shared'
import type { DB } from '../db'
import * as repo from '../db/repo/connectors'
import { listKeywordRuntimes } from '../connectors/registry'
import { invocationOf } from './connector-service'
import { buildWebSearchContext } from './web-search-bridge'
import type * as bilibiliService from './bilibili-service'

export interface ConnectorContextOptions {
  /** 总结模型通道：服务端用托管密钥；客户端模式不传（由客户端自己总结） */
  summarize?: bilibiliService.VideoSummarizer
  /** 动作开始时回调：服务端用来推送实时进度 */
  onActionStart?: (kind: ConnectorActionMeta['kind']) => void
  /** 动作成功完成时回调：带回展示用的细节 */
  onActionDone?: (action: ConnectorActionMeta) => void
}

export interface ConnectorContextResult {
  /** 天气、B 站视频与网页搜索结果 */
  context: string | null
  /** 用户消息里链接的网页正文摘要，独立 token 预算 */
  fetchContext: string | null
  /** 成功执行的连接器动作，随消息 meta 落库供界面展示 */
  actions: ConnectorActionMeta[]
}

function configOf(row: { config: string }): ConnectorConfig {
  try {
    const parsed = JSON.parse(row.config || '{}') as ConnectorConfig
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

/**
 * 为一次 AI 回复准备连接器上下文（关键词模式）。
 * 只处理调用方式为 keyword 的连接器：工具模式由 connector-tools 注册成 function calling。
 * 任何一步失败都只跳过该来源，绝不让回复失败；结果只进提示词，不产生可见消息。
 */
export async function buildConnectorContext(
  db: DB,
  ownerId: string,
  text: string,
  options: ConnectorContextOptions = {},
): Promise<ConnectorContextResult> {
  const blocks: string[] = []
  const actions: ConnectorActionMeta[] = []
  let fetchContext: string | null = null

  const rows = await repo.listEnabledConnectors(db, ownerId)
  const rowOfType = new Map<string, repo.ConnectorRow>()
  for (const row of rows) {
    if (!rowOfType.has(row.type)) rowOfType.set(row.type, row)
  }

  for (const runtime of listKeywordRuntimes()) {
    const row = rowOfType.get(runtime.id)
    if (!row) continue
    if (connectorModeOf(configOf(row)) !== 'keyword') continue
    try {
      const contribution = await runtime.keyword!(invocationOf(row, ownerId), {
        db,
        text,
        summarize: options.summarize,
        onActionStart: options.onActionStart,
        onActionDone: options.onActionDone,
      })
      if (!contribution) continue
      if (contribution.fetchContext) fetchContext = contribution.fetchContext
      if (contribution.context) blocks.push(contribution.context)
      if (contribution.actions) actions.push(...contribution.actions)
    } catch {
      /* 单个连接器失败不阻断对话 */
    }
  }

  // 网络搜索已从连接器独立出来，关键词模式在这里并入同一份上下文
  try {
    const webSearch = await buildWebSearchContext(db, ownerId, {
      db,
      text,
      summarize: options.summarize,
      onActionStart: options.onActionStart,
      onActionDone: options.onActionDone,
    })
    if (webSearch?.context) blocks.push(webSearch.context)
    if (webSearch?.fetchContext) fetchContext = webSearch.fetchContext
    if (webSearch?.actions) actions.push(...webSearch.actions)
  } catch {
    /* 网络搜索失败不影响其他连接器 */
  }

  return {
    context: blocks.length > 0 ? blocks.join('\n\n') : null,
    fetchContext,
    actions,
  }
}
