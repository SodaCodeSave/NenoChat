import type {
  ChatToolDef,
  ConnectorActionMeta,
  ConnectorConfig,
  ConnectorManifest,
  ConnectorPluginStatus,
} from '@nenochat/shared'
import type { DB } from '../db'
import type { ConnectorRow } from '../db/repo/connectors'

/**
 * 连接器运行时的统一契约。
 *
 * 内置连接器与外部连接器都实现这一套接口，核心链路只认运行时、不认具体类型。
 * 内置连接器的实现是原有 service 函数的一层薄适配，保证行为逐字不变。
 */

/** 一次调用的静态上下文：实例行 + 已解析的配置与凭据 */
export interface ConnectorInvocation {
  row: ConnectorRow
  ownerId: string
  config: ConnectorConfig
  secret: Record<string, string>
}

export interface ConnectorTestResult {
  ok: boolean
  message: string
}

/** 工具调用时需要的外部能力：进度回调、语音登记、限流、数据库 */
export interface ToolCallContext {
  db: DB
  ownerId: string
  onActionStart?: (kind: ConnectorActionMeta['kind']) => void
  onActionDone?: (action: ConnectorActionMeta) => void
  onVoiceRequest?: (text: string) => void
  /** 记录一次成功动作，供消息 meta 展示 */
  record: (action: ConnectorActionMeta) => void
}

export interface KeywordInput {
  db: DB
  text: string
  /** 总结模型通道；客户端本机密钥模式下不传 */
  summarize?: (prompt: string) => Promise<{ text: string }>
  onActionStart?: (kind: ConnectorActionMeta['kind']) => void
  onActionDone?: (action: ConnectorActionMeta) => void
}

/** 关键词模式对本次回复的贡献，任意一项都可以为空 */
export interface KeywordContribution {
  /** 追加到系统上下文的资料块 */
  context?: string | null
  /** 用户消息里链接的网页摘要，独立 token 预算 */
  fetchContext?: string | null
  /** 展示在消息上的动作 */
  actions?: ConnectorActionMeta[]
}

export interface ConnectorRuntime {
  id: string
  kind: 'builtin' | 'external'
  manifest: ConnectorManifest
  status: ConnectorPluginStatus
  statusMessage: string | null
  installedAt: number | null
  /** 注册到上游的 function calling 定义，内置插件沿用历史工具名 */
  toolDefs: ChatToolDef[]
  /** 完整调用名 → 清单里声明的工具名 */
  toolMap: Map<string, string>
  /** 工具完整名 → 进度提示文案 */
  toolLabels: Record<string, string>
  /** 工具定义的排列顺序，数字小的在前 */
  toolOrder: number
  /** 关键词模式的执行顺序，数字小的在前 */
  keywordPriority: number
  /** 补齐默认值并裁剪越界值；base 是已保存的配置，用于增量更新 */
  normalizeConfig(raw: ConnectorConfig | undefined, base?: ConnectorConfig): ConnectorConfig
  /** 校验凭据；current 是已保存的凭据，编辑时留空表示沿用 */
  validateSecrets(next: Record<string, string>, current: Record<string, string>): void
  test(inv: ConnectorInvocation): Promise<ConnectorTestResult>
  callTool?(
    inv: ConnectorInvocation,
    toolName: string,
    args: Record<string, unknown>,
    ctx: ToolCallContext,
  ): Promise<string>
  keyword?(inv: ConnectorInvocation, input: KeywordInput): Promise<KeywordContribution | null>
  dispose?(): void | Promise<void>
}

/** 内置连接器适配器的构造入参，省略运行时里由注册表统一填的字段 */
export type BuiltinRuntimeInput = Omit<
  ConnectorRuntime,
  'kind' | 'status' | 'statusMessage' | 'installedAt'
>
