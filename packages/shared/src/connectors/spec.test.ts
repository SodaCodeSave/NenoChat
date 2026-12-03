import { describe, expect, it } from 'vitest'
import {
  CONNECTOR_API_VERSION,
  ConnectorManifestSchema,
  connectorToolName,
  isHostAllowed,
  toChatToolDefs,
} from './spec'

function base(overrides: Record<string, unknown> = {}) {
  return {
    id: 'demo_echo',
    name: '示例',
    version: '1.0.0',
    apiVersion: CONNECTOR_API_VERSION,
    modes: ['tool'],
    tools: [{ name: 'echo', description: '回显' }],
    ...overrides,
  }
}

describe('连接器清单规范', () => {
  it('最小清单可用，缺省字段被补齐', () => {
    const parsed = ConnectorManifestSchema.parse(base())
    expect(parsed.config).toEqual([])
    expect(parsed.secrets).toEqual([])
    expect(parsed.permissions.network).toEqual([])
    expect(parsed.permissions.readMessage).toBe(false)
  })

  it('拒绝不匹配的 apiVersion', () => {
    const result = ConnectorManifestSchema.safeParse(base({ apiVersion: 99 }))
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.issues[0]?.message).toContain('apiVersion')
    }
  })

  it('声明工具模式却没有工具时报错', () => {
    const result = ConnectorManifestSchema.safeParse(base({ modes: ['tool'], tools: [] }))
    expect(result.success).toBe(false)
  })

  it('关键词模式必须声明读取消息权限', () => {
    const result = ConnectorManifestSchema.safeParse(base({ modes: ['keyword'], tools: [] }))
    expect(result.success).toBe(false)
    const ok = ConnectorManifestSchema.safeParse(
      base({ modes: ['keyword'], tools: [], permissions: { readMessage: true } }),
    )
    expect(ok.success).toBe(true)
  })

  it('配置键与凭据键不能重名，否则配置会明文下发', () => {
    const result = ConnectorManifestSchema.safeParse(
      base({
        config: [{ key: 'apiKey', label: 'Key', type: 'string' }],
        secrets: [{ key: 'apiKey', label: 'Key' }],
      }),
    )
    expect(result.success).toBe(false)
  })

  it('枚举字段必须给出可选值', () => {
    const result = ConnectorManifestSchema.safeParse(
      base({ config: [{ key: 'tone', label: '语气', type: 'enum' }] }),
    )
    expect(result.success).toBe(false)
  })

  it('非法的插件 id 与工具名被拒绝', () => {
    expect(ConnectorManifestSchema.safeParse(base({ id: 'Demo' })).success).toBe(false)
    expect(ConnectorManifestSchema.safeParse(base({ id: 'x' })).success).toBe(false)
    expect(
      ConnectorManifestSchema.safeParse(
        base({ tools: [{ name: 'Echo Tool', description: '带空格' }] }),
      ).success,
    ).toBe(false)
  })
})

describe('主机白名单', () => {
  it('精确匹配与通配子域', () => {
    expect(isHostAllowed('api.example.com', ['api.example.com'])).toBe(true)
    expect(isHostAllowed('a.example.com', ['*.example.com'])).toBe(true)
    expect(isHostAllowed('example.com', ['*.example.com'])).toBe(false)
    expect(isHostAllowed('evil.com', ['*.example.com'])).toBe(false)
    expect(isHostAllowed('anything.dev', ['*'])).toBe(true)
    expect(isHostAllowed('anything.dev', [])).toBe(false)
  })
})

describe('工具命名', () => {
  it('外部工具带插件命名空间，内置工具保持原名', () => {
    const defs = toChatToolDefs('demo_echo', [{ name: 'echo', description: '回显' }], true)
    expect(defs[0]?.function.name).toBe(connectorToolName('demo_echo', 'echo'))
    expect(defs[0]?.function.name).toBe('connector_demo_echo_echo')
    const plain = toChatToolDefs('demo_echo', [{ name: 'echo', description: '回显' }], false)
    expect(plain[0]?.function.name).toBe('echo')
    expect(defs[0]?.function.parameters).toEqual({ type: 'object', properties: {} })
  })
})
