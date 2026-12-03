import { testDatabaseUrl } from './helpers/pg'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'

/**
 * 内置助手开关：默认关闭、管理员切换、能力下发与关闭后的会话拦截。
 */

const dataDir = mkdtempSync(path.join(tmpdir(), 'nenochat-agent-switch-'))
process.env.NODE_ENV = 'test'
process.env.DATA_DIR = dataDir
process.env.DATABASE_URL = testDatabaseUrl(import.meta.url)
process.env.LOG_LEVEL = 'fatal'
process.env.JWT_SECRET = 'test-jwt-secret-at-least-16-chars'
process.env.SECRET_KEY = 'test-aes-secret-at-least-16-chars'

let app: FastifyInstance
let adminToken = ''
let userToken = ''
let agentConversationId = ''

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

async function register(username: string) {
  const res = await api('POST', '/auth/register', {
    body: { username, password: 'pass12345', displayName: username, device: device(`dev-${username}`) },
  })
  expect(res.status).toBe(200)
  return { id: res.json.user.id as string, token: res.json.tokens.accessToken as string }
}

beforeAll(async () => {
  const { buildApp } = await import('../src/app')
  app = await buildApp()
  await app.ready()
  adminToken = (await register('agent_switch_admin')).token
  userToken = (await register('agent_switch_user')).token
})

afterAll(async () => {
  await app.close()
  const { closeDb } = await import('../src/db')
  closeDb()
  try {
    rmSync(dataDir, { recursive: true, force: true })
  } catch {
    /* 忽略 */
  }
})

describe('内置助手开关', () => {
  it('默认关闭，能力位为 false 且助手接口不可用', async () => {
    const info = await api('GET', '/server/info')
    expect(info.status).toBe(200)
    expect(info.json.features.agent).toBe(false)

    const settings = await api('GET', '/admin/settings', { token: adminToken })
    expect(settings.json.agentEnabled).toBe(false)

    expect((await api('POST', '/agent/ensure', { token: userToken })).status).toBe(403)
    expect((await api('GET', '/agent/state', { token: userToken })).status).toBe(403)
  })

  it('普通用户无法切换', async () => {
    const res = await api('PATCH', '/admin/settings/agent', {
      token: userToken,
      body: { enabled: true },
    })
    expect(res.status).toBe(403)
  })

  it('管理员开启后助手可用并创建会话', async () => {
    const patch = await api('PATCH', '/admin/settings/agent', {
      token: adminToken,
      body: { enabled: true },
    })
    expect(patch.status).toBe(200)
    expect(patch.json.agentEnabled).toBe(true)

    const info = await api('GET', '/server/info')
    expect(info.json.features.agent).toBe(true)

    const ensured = await api('POST', '/agent/ensure', { token: userToken })
    expect(ensured.status).toBe(200)
    agentConversationId = ensured.json.state.conversationId
    expect(agentConversationId).toBeTruthy()

    const list = await api('GET', '/conversations', { token: userToken })
    expect(list.json.conversations.some((c: any) => c.id === agentConversationId)).toBe(true)
  })

  it('关闭后隐藏会话、拒绝对话，数据保留', async () => {
    const patch = await api('PATCH', '/admin/settings/agent', {
      token: adminToken,
      body: { enabled: false },
    })
    expect(patch.status).toBe(200)

    const info = await api('GET', '/server/info')
    expect(info.json.features.agent).toBe(false)

    const list = await api('GET', '/conversations', { token: userToken })
    expect(list.json.conversations.some((c: any) => c.id === agentConversationId)).toBe(false)

    const detail = await api('GET', `/conversations/${agentConversationId}`, { token: userToken })
    expect(detail.status).toBe(403)

    const send = await api('POST', '/messages', {
      token: userToken,
      body: {
        conversationId: agentConversationId,
        clientNonce: `agent-switch-${Date.now()}`,
        type: 'text',
        content: '还能说话吗',
      },
    })
    expect(send.status).toBe(403)

    expect((await api('POST', '/agent/ensure', { token: userToken })).status).toBe(403)
    const actionResult = await api('POST', '/agent/actions/result', {
      token: userToken,
      body: { conversationId: agentConversationId, results: [{ type: 'theme', ok: true }] },
    })
    expect(actionResult.status).toBe(403)
  })

  it('重新开启后会话恢复，切换写入审计', async () => {
    const patch = await api('PATCH', '/admin/settings/agent', {
      token: adminToken,
      body: { enabled: true },
    })
    expect(patch.status).toBe(200)

    const list = await api('GET', '/conversations', { token: userToken })
    expect(list.json.conversations.some((c: any) => c.id === agentConversationId)).toBe(true)

    const audit = await api('GET', '/admin/audit', { token: adminToken })
    expect(audit.json.items.some((a: any) => a.action === 'settings.agent')).toBe(true)
  })
})
