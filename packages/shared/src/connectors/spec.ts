import { z } from 'zod'
import type { ChatToolDef } from '../ai/prompt'
import type { ConnectorMode } from '../entities'

/**
 * 外部连接器规范（v1）。
 *
 * 一个连接器包 = `connector.json`（本文件定义的清单）+ 一个 ES 模块入口。
 * 清单只描述「是什么、要什么权限、暴露什么工具」，实现写在入口模块里。
 * 服务端不读清单以外的东西，也不相信清单自称的能力：权限声明在调用时强制校验。
 */

/** 规范主版本：清单 apiVersion 与服务端支持的版本必须一致才会加载 */
export const CONNECTOR_API_VERSION = 1

/** 清单文件名，固定，不区分大小写查找 */
export const CONNECTOR_MANIFEST_FILE = 'connector.json'

/** 入口模块候选名，按顺序取第一个存在的 */
export const CONNECTOR_ENTRY_FILES = ['index.mjs', 'index.js'] as const

/** 插件 id：小写字母开头，只含小写字母、数字与下划线，长度 3-48 */
export const CONNECTOR_PLUGIN_ID_PATTERN = /^[a-z][a-z0-9_]{2,47}$/

/** 工具名：与服务端命名空间拼接后不超过 64 字符 */
export const CONNECTOR_TOOL_NAME_PATTERN = /^[a-z][a-z0-9_]{1,39}$/

/** 配置键与凭据键共用的字段名规则 */
export const CONNECTOR_FIELD_KEY_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]{0,47}$/

/** 语义化版本，预发布段可带连字符 */
const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/

/** 网络权限：精确主机、通配子域（*.example.com）或 `*`（放行全部，高风险） */
const HOST_PATTERN = /^(?:\*|(?:\*\.)?[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+)$/

export const ConnectorPluginIdSchema = z
  .string()
  .trim()
  .regex(CONNECTOR_PLUGIN_ID_PATTERN, 'id 只能是小写字母、数字与下划线，且以字母开头')

export const ConnectorConfigFieldSchema = z
  .object({
    /** 写进 config 的键名 */
    key: z.string().regex(CONNECTOR_FIELD_KEY_PATTERN, '配置键名不合法'),
    /** 界面上显示的标签 */
    label: z.string().trim().min(1).max(64),
    type: z.enum(['string', 'text', 'number', 'boolean', 'url', 'enum']),
    required: z.boolean().optional(),
    /** 缺省值；保存时用它补齐未填写的字段 */
    default: z.union([z.string(), z.number(), z.boolean(), z.null()]).optional(),
    hint: z.string().max(256).optional(),
    placeholder: z.string().max(128).optional(),
    min: z.number().optional(),
    max: z.number().optional(),
    maxLength: z.number().int().positive().max(8192).optional(),
    /** type=enum 时的可选项 */
    options: z
      .array(z.object({ value: z.string().trim().min(1).max(64), label: z.string().trim().min(1).max(64) }))
      .max(32)
      .optional(),
  })
  .superRefine((field, ctx) => {
    if (field.type === 'enum' && (field.options?.length ?? 0) === 0) {
      ctx.addIssue({ code: 'custom', message: `配置项 ${field.key} 是枚举类型，必须提供 options` })
    }
    if (field.min !== undefined && field.max !== undefined && field.min > field.max) {
      ctx.addIssue({ code: 'custom', message: `配置项 ${field.key} 的 min 大于 max` })
    }
  })

export const ConnectorSecretFieldSchema = z.object({
  /** 写进 secret 的键名，加密存储，客户端只见掩码 */
  key: z.string().regex(CONNECTOR_FIELD_KEY_PATTERN, '凭据键名不合法'),
  label: z.string().trim().min(1).max(64),
  required: z.boolean().optional(),
  hint: z.string().max(256).optional(),
  maxLength: z.number().int().positive().max(16384).optional(),
})

export const ConnectorToolSpecSchema = z.object({
  name: z.string().regex(CONNECTOR_TOOL_NAME_PATTERN, '工具名不合法'),
  description: z.string().trim().min(1).max(1024),
  /** JSON Schema，缺省为空对象参数 */
  parameters: z.record(z.string(), z.unknown()).optional(),
})

export const ConnectorPermissionsSchema = z.object({
  /** 允许访问的主机列表；为空表示不允许任何外部请求 */
  network: z.array(z.string().trim().regex(HOST_PATTERN, '主机规则不合法')).max(32).default([]),
  /** 关键词模式需要读用户消息原文，声明后才能拿到 text */
  readMessage: z.boolean().default(false),
})

export const ConnectorManifestSchema = z
  .object({
    id: ConnectorPluginIdSchema,
    name: z.string().trim().min(1).max(64),
    version: z.string().trim().regex(SEMVER_PATTERN, 'version 必须是 x.y.z 形式'),
    apiVersion: z.number().int().positive(),
    description: z.string().trim().max(200).optional(),
    author: z.string().trim().max(64).optional(),
    homepage: z.string().trim().url().max(512).optional(),
    /** 图标：包内相对路径或 data URI，客户端内联渲染 */
    icon: z.string().trim().max(256).optional(),
    modes: z.array(z.enum(['tool', 'keyword'])).min(1).max(2).default(['tool']),
    permissions: ConnectorPermissionsSchema.default({ network: [], readMessage: false }),
    config: z.array(ConnectorConfigFieldSchema).max(24).default([]),
    secrets: z.array(ConnectorSecretFieldSchema).max(8).default([]),
    tools: z.array(ConnectorToolSpecSchema).max(8).default([]),
    limits: z
      .object({
        timeoutMs: z.number().int().min(1000).max(120_000).optional(),
        maxResponseBytes: z.number().int().min(1024).max(16 * 1024 * 1024).optional(),
      })
      .optional(),
    /** 关键词模式的执行顺序，数字小的先跑；缺省排在所有内置连接器之后 */
    keyword: z.object({ priority: z.number().int().min(0).max(1000).optional() }).optional(),
  })
  .superRefine((manifest, ctx) => {
    if (manifest.apiVersion !== CONNECTOR_API_VERSION) {
      ctx.addIssue({
        code: 'custom',
        path: ['apiVersion'],
        message: `只支持 apiVersion ${CONNECTOR_API_VERSION}，收到 ${manifest.apiVersion}`,
      })
    }
    if (manifest.modes.includes('tool') && manifest.tools.length === 0) {
      ctx.addIssue({ code: 'custom', path: ['tools'], message: '声明了工具模式就必须至少定义一个工具' })
    }
    if (manifest.modes.includes('keyword') && manifest.permissions.readMessage !== true) {
      ctx.addIssue({
        code: 'custom',
        path: ['permissions'],
        message: '关键词模式需要读取用户消息，必须声明 permissions.readMessage = true',
      })
    }

    const seenConfig = new Set<string>()
    for (const field of manifest.config) {
      if (seenConfig.has(field.key)) {
        ctx.addIssue({ code: 'custom', path: ['config'], message: `配置键 ${field.key} 重复` })
      }
      seenConfig.add(field.key)
    }
    const seenSecret = new Set<string>()
    for (const field of manifest.secrets) {
      if (seenSecret.has(field.key)) {
        ctx.addIssue({ code: 'custom', path: ['secrets'], message: `凭据键 ${field.key} 重复` })
      }
      if (seenConfig.has(field.key)) {
        ctx.addIssue({
          code: 'custom',
          path: ['secrets'],
          message: `凭据键 ${field.key} 与配置键重名，配置会明文下发客户端`,
        })
      }
      seenSecret.add(field.key)
    }
    const seenTool = new Set<string>()
    for (const tool of manifest.tools) {
      if (seenTool.has(tool.name)) {
        ctx.addIssue({ code: 'custom', path: ['tools'], message: `工具名 ${tool.name} 重复` })
      }
      seenTool.add(tool.name)
    }
  })

export type ConnectorConfigField = z.infer<typeof ConnectorConfigFieldSchema>
export type ConnectorSecretField = z.infer<typeof ConnectorSecretFieldSchema>
export type ConnectorToolSpec = z.infer<typeof ConnectorToolSpecSchema>
export type ConnectorPermissions = z.infer<typeof ConnectorPermissionsSchema>
export type ConnectorManifest = z.infer<typeof ConnectorManifestSchema>
export type ConnectorConfigFieldType = ConnectorConfigField['type']

/** 插件在服务端的运行状态 */
export type ConnectorPluginStatus = 'ready' | 'error' | 'disabled'

/** 下发给客户端/后台的插件视图，不含任何代码与凭据 */
export interface ConnectorPluginView {
  id: string
  name: string
  version: string
  apiVersion: number
  /** builtin 由服务端内置，external 从包导入 */
  kind: 'builtin' | 'external'
  description: string
  author?: string | null
  homepage?: string | null
  /** 内置插件自带图标；外部插件给 data URI，缺省由客户端用通用图标 */
  icon?: string | null
  modes: ConnectorMode[]
  config: ConnectorConfigField[]
  secrets: ConnectorSecretField[]
  tools: Array<{ name: string; description: string }>
  permissions: { network: string[]; readMessage: boolean }
  status: ConnectorPluginStatus
  statusMessage?: string | null
  installedAt?: number | null
}

/** 外部工具的完整调用名：connector_<插件 id>_<工具名> */
export function connectorToolName(pluginId: string, toolName: string): string {
  return `connector_${pluginId}_${toolName}`
}

/** 把清单里的工具声明翻成上游 function calling 需要的结构 */
export function toChatToolDefs(pluginId: string, tools: ConnectorToolSpec[], namespaced: boolean): ChatToolDef[] {
  return tools.map((tool) => ({
    type: 'function' as const,
    function: {
      name: namespaced ? connectorToolName(pluginId, tool.name) : tool.name,
      description: tool.description,
      parameters: tool.parameters ?? { type: 'object', properties: {} },
    },
  }))
}

/** 主机是否被网络权限放行；`*` 放行一切，`*.example.com` 不匹配 example.com 本身 */
export function isHostAllowed(host: string, rules: readonly string[]): boolean {
  const target = host.toLowerCase()
  for (const rule of rules) {
    const normalized = rule.toLowerCase()
    if (normalized === '*') return true
    if (normalized.startsWith('*.')) {
      const suffix = normalized.slice(1)
      if (target.endsWith(suffix) && target.length > suffix.length) return true
      continue
    }
    if (target === normalized) return true
  }
  return false
}
