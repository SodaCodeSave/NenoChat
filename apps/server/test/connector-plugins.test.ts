import { testDatabaseUrl } from './helpers/pg'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { strToU8, zipSync } from 'fflate'
import type { FastifyInstance } from 'fastify'

/**
 * 外部连接器：开关、导入、加载、工具调用、卸载。
 * 这条流程是整套插件能力的骨架：开关、导入、沙箱隔离、工具调用、卸载，任何一步失守都会让不可信代码跑起来。
 */

const dataDir = mkdtempSync(path.join(tmpdir(), 'nenochat-connector-plugins-'))
process.env.NODE_ENV = 'test'
process.env.DATA_DIR = dataDir
process.env.DATABASE_URL = testDatabaseUrl(import.meta.url)
process.env.LOG_LEVEL = 'fatal'
process.env.JWT_SECRET = 'test-jwt-secret-at-least-16-chars'
process.env.SECRET_KEY = 'test-aes-secret-at-least-16-chars'

let app: FastifyInstance
let adminToken = ''
let adminId = ''
let memberToken = ''

const DEMO_ID = 'demo_echo'
const PROBE_ID = 'net_probe'
const SANDBOX_ID = 'sandbox_probe'

const DEMO_MANIFEST = {
  id: DEMO_ID,
  name: '示例回声',
  version: '1.0.0',
  apiVersion: 1,
  description: '把输入原样加前缀返回，用于验证外部连接器链路',
  modes: ['tool', 'keyword'],
  permissions: { network: ['api.example.com'], readMessage: true },
  config: [
    { key: 'prefix', label: '前缀', type: 'string', default: '回声：' },
    { key: 'times', label: '重复次数', type: 'number', default: 1, min: 1, max: 3 },
  ],
  secrets: [{ key: 'token', label: 'Token' }],
  tools: [{ name: 'echo', description: '回显文本' }],
}

const DEMO_ENTRY = `
export default {
  async test(ctx) {
    return { ok: true, message: '示例连接器自检通过，前缀是 ' + ctx.config.prefix }
  },
  async callTool(ctx, { name, args }) {
    if (name !== 'echo') throw new Error('未知工具：' + name)
    const repeat = Math.max(1, Math.min(3, Number(ctx.config.times) || 1))
    return String(ctx.config.prefix ?? '') + String(args.text ?? '').repeat(repeat)
  },
  async keyword(ctx, { text }) {
    return { context: '【示例插件】收到：' + text, detail: 'echo' }
  },
}
`

const PROBE_MANIFEST = {
  id: PROBE_ID,
  name: '网络探针',
  version: '0.1.0',
  apiVersion: 1,
  modes: ['tool'],
  permissions: { network: [] },
  config: [],
  secrets: [],
  tools: [{ name: 'probe', description: '访问未授权主机' }],
}

const PROBE_ENTRY = `
export default {
  async callTool(ctx) {
    await ctx.fetch('https://example.com/')
    return '不应该成功'
  },
}
`

const SANDBOX_MANIFEST = {
  id: SANDBOX_ID,
  name: '沙箱探针',
  version: '0.1.0',
  apiVersion: 1,
  modes: ['tool'],
  permissions: { network: [] },
  config: [],
  secrets: [],
  tools: [{ name: 'probe', description: '尝试各种越权操作并回报结果' }],
}

const SANDBOX_ENTRY = `
export default {
  async callTool(ctx) {
    const report = {}
    try { await import('node:fs'); report.fsImport = 'LOADED' } catch (e) { report.fsImport = 'BLOCKED' }
    try { await import('node:child_process'); report.spawn = 'LOADED' } catch (e) { report.spawn = 'BLOCKED' }
    try { await import('node:net'); report.net = 'LOADED' } catch (e) { report.net = 'BLOCKED' }
    try { await import('node:worker_threads'); report.worker = 'LOADED' } catch (e) { report.worker = 'BLOCKED' }
    try { process.binding('fs'); report.binding = 'OK' } catch (e) { report.binding = 'BLOCKED' }
    try { process.kill(process.ppid, 0); report.kill = 'OK' } catch (e) { report.kill = 'BLOCKED' }
    report.globalFetch = typeof fetch
    try { await ctx.fetch('https://example.com'); report.ctxFetch = 'OK' } catch (e) { report.ctxFetch = 'BLOCKED' }
    report.pid = process.pid
    return JSON.stringify(report)
  },
}
`

function device(id: string) {
  return { id, name: `设备-${id}`, platform: 'win32', appVersion: '0.1.0' }
}

async function api(
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  url: string,
  options: { token?: string; body?: unknown } = {},
): Promise<{ status: number; json: any }> {
  const res = await app.inject({
    method,
    url: `/api/v1${url}`,
    headers: {
      'content-type': 'application/json',
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
    },
    ...(options.body !== undefined ? { payload: JSON.stringify(options.body) } : {}),
  })
  return { status: res.statusCode, json: res.json() }
}

async function register(username: string): Promise<{ token: string; id: string }> {
  const res = await api('POST', '/auth/register', {
    body: {
      username,
      password: 'pass12345',
      displayName: username,
      device: device(`dev-${username}`),
    },
  })
  expect(res.status).toBe(200)
  return { token: res.json.tokens.accessToken, id: res.json.user.id }
}

function zipOf(files: Record<string, string>): string {
  const entries: Record<string, Uint8Array> = {}
  for (const [name, content] of Object.entries(files)) entries[name] = strToU8(content)
  return Buffer.from(zipSync(entries)).toString('base64')
}

beforeAll(async () => {
  const { buildApp } = await import('../src/app')
  app = await buildApp()
  await app.ready()

  const admin = await register('plugin_admin')
  adminToken = admin.token
  adminId = admin.id
  const member = await register('plugin_member')
  memberToken = member.token
})

afterAll(async () => {
  await app.close()
  const { closeDb } = await import('../src/db')
  closeDb()
  try {
    rmSync(dataDir, { recursive: true, force: true })
  } catch {
    /* 临时目录残留不影响结果 */
  }
})

describe('外部连接器', () => {
  it('默认关闭，内置插件照常出现在目录里', async () => {
    const res = await api('GET', '/connectors/plugins', { token: adminToken })
    expect(res.status).toBe(200)
    expect(res.json.importEnabled).toBe(false)
    const builtins = res.json.plugins.filter((item: any) => item.kind === 'builtin')
    // 网页搜索已独立成 /web-search，连接器里只剩 B 站 / 天气 / MiMo / RSS
    expect(builtins).toHaveLength(4)
    expect(builtins.map((item: any) => item.id)).not.toContain('deepseek_search')

    const info = await api('GET', '/server/info')
    expect(info.json.features.externalConnectors).toBe(false)
  })

  it('普通成员不能导入插件', async () => {
    const res = await api('POST', '/connectors/plugins/import', {
      token: memberToken,
      body: { manifest: DEMO_MANIFEST, entry: DEMO_ENTRY },
    })
    expect(res.status).toBe(403)
  })

  it('开关关闭时导入被拒绝，并说明原因', async () => {
    const res = await api('POST', '/connectors/plugins/import', {
      token: adminToken,
      body: { manifest: DEMO_MANIFEST, entry: DEMO_ENTRY },
    })
    expect(res.status).toBe(403)
    expect(String(res.json.error.message)).toContain('已关闭外部连接器')
  })

  it('开启开关后导入成功，工具名带插件命名空间', async () => {
    const toggle = await api('PATCH', '/admin/settings/external-connectors', {
      token: adminToken,
      body: { enabled: true },
    })
    expect(toggle.status).toBe(200)
    expect(toggle.json.externalConnectorsEnabled).toBe(true)

    const info = await api('GET', '/server/info')
    expect(info.json.features.externalConnectors).toBe(true)

    const imported = await api('POST', '/connectors/plugins/import', {
      token: adminToken,
      body: { manifest: DEMO_MANIFEST, entry: DEMO_ENTRY },
    })
    expect(imported.status).toBe(200)
    expect(imported.json.plugin.status).toBe('ready')
    expect(imported.json.plugin.kind).toBe('external')

    const { getRuntime } = await import('../src/connectors/registry')
    const runtime = getRuntime(DEMO_ID)
    expect(runtime).not.toBeNull()
    expect(runtime!.toolDefs.map((tool) => tool.function.name)).toEqual([
      `connector_${DEMO_ID}_echo`,
    ])
  })

  it('为插件建实例时只保留清单声明的配置键', async () => {
    const created = await api('POST', '/connectors', {
      token: adminToken,
      body: {
        type: DEMO_ID,
        name: '回声实例',
        config: { prefix: '回：', times: 9, evil: 'drop-me' },
        secret: { token: 'secret-token' },
      },
    })
    expect(created.status).toBe(200)
    expect(created.json.connector.config.prefix).toBe('回：')
    // times 超出清单上限被裁剪
    expect(created.json.connector.config.times).toBe(3)
    // 未声明的键不会落库
    expect(created.json.connector.config.evil).toBeUndefined()

    const tested = await api('POST', `/connectors/${created.json.connector.id}/test`, {
      token: adminToken,
    })
    expect(tested.status).toBe(200)
    expect(tested.json.ok).toBe(true)
    expect(tested.json.message).toContain('示例连接器自检通过')

    adminId = created.json.connector.ownerId
  })

  it('插件工具通过统一工具集执行，结果直接回给模型', async () => {
    const { buildConnectorToolset } = await import('../src/services/connector-tools')
    const { getDb } = await import('../src/db')
    const toolset = await buildConnectorToolset(getDb(), adminId)
    const name = `connector_${DEMO_ID}_echo`
    expect(toolset.tools.map((tool) => tool.function.name)).toContain(name)

    const output = await toolset.call(name, JSON.stringify({ text: '嗨' }))
    expect(output).toBe('回：嗨嗨嗨')
  })

  it('关键词模式钩子返回资料块', async () => {
    const { buildConnectorContext } = await import('../src/services/connector-context')
    const { getDb } = await import('../src/db')
    const db = getDb()
    await api('PATCH', `/connectors/${(await api('GET', '/connectors', { token: adminToken })).json.connectors[0].id}`, {
      token: adminToken,
      body: { config: { mode: 'keyword' } },
    })
    const result = await buildConnectorContext(db, adminId, '测试关键词')
    expect(result.context).toContain('【示例插件】收到：测试关键词')
  })

  it('清单版本不兼容时拒绝导入', async () => {
    const res = await api('POST', '/connectors/plugins/import', {
      token: adminToken,
      body: {
        manifest: { ...DEMO_MANIFEST, id: 'bad_version', apiVersion: 2 },
        entry: DEMO_ENTRY,
      },
    })
    expect(res.status).toBe(400)
    expect(String(res.json.error.message)).toContain('apiVersion')
  })

  it('未声明网络权限的插件访问外部主机被拦截', async () => {
    const imported = await api('POST', '/connectors/plugins/import', {
      token: adminToken,
      body: { package: zipOf({ 'connector.json': JSON.stringify(PROBE_MANIFEST), 'index.mjs': PROBE_ENTRY }) },
    })
    expect(imported.status).toBe(200)

    const created = await api('POST', '/connectors', {
      token: adminToken,
      body: { type: PROBE_ID, name: '探针', config: {} },
    })
    expect(created.status).toBe(200)

    const { getRuntime } = await import('../src/connectors/registry')
    const runtime = getRuntime(PROBE_ID)!
    await expect(
      runtime.callTool!(
        {
          row: {
            id: created.json.connector.id,
            owner_id: adminId,
            type: PROBE_ID,
            name: '探针',
            enabled: 1,
            config: '{}',
            secret_enc: null,
            last_test_at: null,
            last_test_ok: null,
            last_test_message: null,
            created_at: 0,
            updated_at: 0,
            deleted_at: null,
          },
          ownerId: adminId,
          config: {},
          secret: {},
        },
        `connector_${PROBE_ID}_probe`,
        {},
        { db: (await import('../src/db')).getDb(), ownerId: adminId, record: () => undefined },
      ),
    ).rejects.toThrow(/网络权限/)
  })

  it('插件在独立子进程里运行，文件读写与危险调用全部被拒绝', async () => {
    const imported = await api('POST', '/connectors/plugins/import', {
      token: adminToken,
      body: {
        manifest: SANDBOX_MANIFEST,
        entry: SANDBOX_ENTRY,
      },
    })
    expect(imported.status).toBe(200)

    const created = await api('POST', '/connectors', {
      token: adminToken,
      body: { type: SANDBOX_ID, name: '沙箱探针', config: {} },
    })
    expect(created.status).toBe(200)

    const { buildConnectorToolset } = await import('../src/services/connector-tools')
    const { getDb } = await import('../src/db')
    const toolset = await buildConnectorToolset(getDb(), adminId)
    const name = `connector_${SANDBOX_ID}_probe`

    const first = JSON.parse(await toolset.call(name, '{}'))
    // node: 内建模块一律拒绝导入
    expect(first.fsImport).toBe('BLOCKED')
    expect(first.spawn).toBe('BLOCKED')
    expect(first.net).toBe('BLOCKED')
    expect(first.worker).toBe('BLOCKED')
    // 绕过导入层的尝试同样被权限模型挡住
    expect(first.binding).toBe('BLOCKED')
    expect(first.kill).toBe('BLOCKED')
    // 全局 fetch 被移除，出网只能走带白名单的 ctx.fetch
    expect(first.globalFetch).toBe('undefined')
    expect(first.ctxFetch).toBe('BLOCKED')
    // 子进程 ≠ 宿主进程
    expect(first.pid).not.toBe(process.pid)

    // 每次调用都是新进程：模块内状态不会跨调用残留
    const second = JSON.parse(await toolset.call(name, '{}'))
    expect(second.pid).not.toBe(first.pid)
  })

  it('关闭开关后已加载的插件立即停止运行，但安装记录保留', async () => {
    const toggle = await api('PATCH', '/admin/settings/external-connectors', {
      token: adminToken,
      body: { enabled: false },
    })
    expect(toggle.status).toBe(200)

    const { getRuntime } = await import('../src/connectors/registry')
    expect(getRuntime(DEMO_ID)).toBeNull()

    const plugins = await api('GET', '/connectors/plugins', { token: adminToken })
    const demo = plugins.json.plugins.find((item: any) => item.id === DEMO_ID)
    expect(demo.status).toBe('disabled')
    expect(String(demo.statusMessage)).toContain('关闭外部连接器')
  })

  it('重新开启后自动恢复加载', async () => {
    const toggle = await api('PATCH', '/admin/settings/external-connectors', {
      token: adminToken,
      body: { enabled: true },
    })
    expect(toggle.status).toBe(200)
    expect(toggle.json.loaded).toBeGreaterThanOrEqual(2)

    const { getRuntime } = await import('../src/connectors/registry')
    expect(getRuntime(DEMO_ID)).not.toBeNull()
  })

  it('卸载后插件从目录消失，也不能再建实例', async () => {
    const removed = await api('DELETE', `/connectors/plugins/${PROBE_ID}`, { token: adminToken })
    expect(removed.status).toBe(200)

    const plugins = await api('GET', '/connectors/plugins', { token: adminToken })
    expect(plugins.json.plugins.some((item: any) => item.id === PROBE_ID)).toBe(false)

    const created = await api('POST', '/connectors', {
      token: adminToken,
      body: { type: PROBE_ID, name: '探针', config: {} },
    })
    expect(created.status).toBe(400)
  })
})
