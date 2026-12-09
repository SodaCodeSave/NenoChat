import { testDatabaseUrl } from './helpers/pg'
import http from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import type { WorldDefinition } from '@nenochat/shared'
import { layoutIssues } from '@nenochat/shared'

const dataDir = mkdtempSync(path.join(tmpdir(), 'nenochat-world-gen-'))
process.env.NODE_ENV = 'test'
process.env.DATA_DIR = dataDir
process.env.DATABASE_URL = testDatabaseUrl(import.meta.url)
process.env.LOG_LEVEL = 'fatal'
process.env.JWT_SECRET = 'test-jwt-secret-at-least-16-chars'
process.env.SECRET_KEY = 'test-aes-secret-at-least-16-chars'

let app: FastifyInstance
let upstream: http.Server
let token = ''
/** 替身下一轮返回的内容，用例自己换 */
let nextReply = ''

function device(id: string) {
  return { id, name: `设备-${id}`, platform: 'win32', appVersion: '0.1.0' }
}

async function api<T = any>(
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  url: string,
  options: { token?: string; body?: unknown } = {},
): Promise<{ status: number; json: T }> {
  const res = await app.inject({
    method,
    url: `/api/v1${url}`,
    headers: {
      'content-type': 'application/json',
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
    },
    ...(options.body !== undefined ? { payload: JSON.stringify(options.body) } : {}),
  })
  return { status: res.statusCode, json: res.json() as T }
}

const GOOD_CITY = {
  name: '雾港',
  tz: 'Asia/Shanghai',
  currency: '铜币',
  startingBalance: 400,
  locations: [
    { key: 'cafe_place', name: '雾港咖啡馆', kind: 'business', description: '窗子对着海', x: 40, y: 40, w: 380, h: 300 },
    { key: 'street', name: '栈桥街', kind: 'public', description: '湿漉漉的石板路', x: 40, y: 380, w: 920, h: 200 },
    { key: 'home', name: '阁楼', kind: 'home', description: '屋顶漏风', x: 520, y: 40, w: 280, h: 300 },
  ],
  businesses: [
    {
      key: 'cafe',
      name: '雾港咖啡馆',
      kind: 'cafe',
      locationKey: 'cafe_place',
      description: '海雾天里唯一亮着灯的地方',
      openMinute: 420,
      closeMinute: 1260,
      staff: [
        { key: 'barista', name: '阿雾', title: '咖啡师', speechStyle: '声音很轻', bio: '从小在码头长大', jobKey: 'barista_job' },
      ],
      products: [
        { key: 'latte', name: '海盐拿铁', kind: 'drink', price: 22, stock: 30, onSale: true },
        { key: 'toast', name: '烤吐司', kind: 'food', price: 12, stock: null, onSale: true },
      ],
      jobs: [
        {
          key: 'barista_job',
          title: '咖啡师',
          description: '看吧台',
          hourlyWage: 110,
          weekdays: [1, 2, 3, 4, 5, 6],
          startMinute: 480,
          endMinute: 1260,
          openings: 1,
          staffKey: 'barista',
        },
      ],
    },
  ],
}

function sseJson(res: http.ServerResponse, content: string): void {
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(
    JSON.stringify({
      id: 'chatcmpl-world',
      choices: [{ index: 0, message: { role: 'assistant', content } }],
      usage: { prompt_tokens: 300, completion_tokens: 400, total_tokens: 700 },
    }),
  )
}

function startUpstream(): Promise<void> {
  upstream = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => {
      raw += chunk
    })
    req.on('end', () => {
      // 造城一律走非流式 JSON 请求
      void raw
      sseJson(res, nextReply)
    })
  })
  return new Promise((resolve) => {
    upstream.listen(0, '127.0.0.1', () => resolve())
  })
}

beforeAll(async () => {
  await startUpstream()
  const port = (upstream.address() as { port: number }).port

  const { buildApp } = await import('../src/app')
  app = await buildApp()
  await app.ready()

  const registered = await api<{ tokens: { accessToken: string } }>('POST', '/auth/register', {
    body: { username: 'world_builder', password: 'pass12345', displayName: '阿禾', device: device('dev-gen-1') },
  })
  token = registered.json.tokens.accessToken

  await api('POST', '/ai/providers', {
    token,
    body: {
      name: '造城商',
      baseUrl: `http://127.0.0.1:${port}/v1`,
      model: 'gpt-4o-mini',
      apiKey: 'sk-world-gen',
      keyLocation: 'local',
    },
  })
})

afterAll(async () => {
  await app.close()
  await new Promise<void>((resolve) => upstream.close(() => resolve()))
  rmSync(dataDir, { recursive: true, force: true })
})

describe('Agent 造城', () => {
  it('一句描述换回一份完整定义', async () => {
    nextReply = JSON.stringify(GOOD_CITY)
    const draft = await api<{ definition: WorldDefinition; warnings: string[] }>('POST', '/world/generate', {
      token,
      body: { prompt: '海边的小港城，有一家咖啡馆和一条栈桥街' },
    })

    expect(draft.status).toBe(200)
    expect(draft.json.definition.name).toBe('雾港')
    expect(draft.json.definition.locations).toHaveLength(3)
    expect(draft.json.definition.businesses[0].staff[0].name).toBe('阿雾')
    expect(draft.json.warnings).toEqual([])
  })

  it('模型套了 Markdown 代码块也能解析', async () => {
    nextReply = '好的，这是城市：\n```json\n' + JSON.stringify(GOOD_CITY) + '\n```\n希望你喜欢。'
    const draft = await api<{ definition: WorldDefinition }>('POST', '/world/generate', {
      token,
      body: { prompt: '随便一个海边小城' },
    })
    expect(draft.status).toBe(200)
    expect(draft.json.definition.name).toBe('雾港')
  })

  it('坐标重叠不报错，而是重排并说明', async () => {
    const overlapping = structuredClone(GOOD_CITY)
    overlapping.locations = overlapping.locations.map((row) =>
      row.key === 'home' ? { ...row, x: 40, y: 40 } : row,
    )
    nextReply = JSON.stringify(overlapping)

    const draft = await api<{ definition: WorldDefinition; warnings: string[] }>('POST', '/world/generate', {
      token,
      body: { prompt: '海边小城，阁楼和咖啡馆挤在一起' },
    })
    expect(draft.status).toBe(200)
    expect(draft.json.warnings.join('')).toContain('重新排布')
    expect(layoutIssues(draft.json.definition.locations)).toEqual([])
  })

  it('两次都缺店铺就如实拒绝，不留半成品', async () => {
    nextReply = JSON.stringify({ ...GOOD_CITY, businesses: [] })
    const draft = await api<{ errors?: string[]; message?: string }>('POST', '/world/generate', {
      token,
      body: { prompt: '一个没有店的城市' },
    })
    expect(draft.status).toBe(400)
    expect(JSON.stringify(draft.json)).toContain('至少要有一家店')
  })

  it('生成的定义可以直接确认建城', async () => {
    nextReply = JSON.stringify(GOOD_CITY)
    const draft = await api<{ definition: WorldDefinition }>('POST', '/world/generate', {
      token,
      body: { prompt: '海边小城' },
    })
    const created = await api<{ worldId: string }>('POST', '/world/definition', {
      token,
      body: { definition: draft.json.definition },
    })
    expect(created.status).toBe(200)

    const map = await api<{ map: any }>('GET', `/world/${created.json.worldId}`, { token })
    expect(map.json.map.world.name).toBe('雾港')
    // 货架按价格升序排，不按定义里的书写顺序；断言到「有这件商品」为止
    expect(map.json.map.businesses[0].products.map((row: any) => row.name)).toContain('海盐拿铁')
  })
})
