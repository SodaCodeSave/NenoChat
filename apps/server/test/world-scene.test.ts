import { testDatabaseUrl } from './helpers/pg'
import http from 'node:http'
import { Client } from 'pg'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance, AddressInfo } from 'node:net'

const dataDir = mkdtempSync(path.join(tmpdir(), 'nenochat-scene-'))
process.env.NODE_ENV = 'test'
process.env.DATA_DIR = dataDir
process.env.DATABASE_URL = testDatabaseUrl(import.meta.url)
process.env.LOG_LEVEL = 'fatal'
process.env.JWT_SECRET = 'test-jwt-secret-at-least-16-chars'
process.env.SECRET_KEY = 'test-aes-secret-at-least-16-chars'

let app: FastifyInstance
let upstream: http.Server
let token = ''
let worldId = ''
let conversationId = ''
let personaId = ''
let selfActorId = ''
let baristaActorId = ''
let latteId = ''
let cafeLocationId = ''
let storeLocationId = ''
let zhouActorId = ''

/** 上游替身收到的请求，按顺序记下来给断言用；system 是所有块拼起来的全文 */
const upstreamCalls: Array<{
  isNpc: boolean
  tools: string[]
  system: string
  messages: Array<{ role: string; content: string | null }>
}> = []

function device(id: string) {
  return { id, name: `设备-${id}`, platform: 'win32', appVersion: '0.1.0' }
}

async function api<T = any>(
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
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

function sse(res: http.ServerResponse, chunks: unknown[]): void {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  for (const chunk of chunks) res.write(`data: ${JSON.stringify(chunk)}\n\n`)
  res.write('data: [DONE]\n\n')
  res.end()
}

/**
 * 上游替身：只认两种场景。
 * - NPC 的请求（系统提示里有「你现在是」）先要一次 purchase_product，拿到工具结果后再说话
 * - 主角色的请求直接给一句普通回复
 */
function startUpstream(): Promise<void> {
  upstream = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => {
      raw += chunk
    })
    req.on('end', () => {
      const body = JSON.parse(raw || '{}') as {
        stream?: boolean
        messages?: Array<{ role: string; content: string | null }>
        tools?: Array<{ function: { name: string } }>
      }
      const system = (body.messages ?? [])
        .filter((message) => message.role === 'system')
        .map((message) => (typeof message.content === 'string' ? message.content : ''))
        .join('\n')
      const isNpc = system.includes('你现在是')
      const toolNames = (body.tools ?? []).map((tool) => tool.function.name)
      upstreamCalls.push({
        isNpc,
        tools: toolNames,
        system,
        messages: (body.messages ?? []).map((message) => ({
          role: message.role,
          content: typeof message.content === 'string' ? message.content : null,
        })),
      })

      const hasToolResult = (body.messages ?? []).some((message) => message.role === 'tool')
      // 按用户这句话决定要不要动服务端：点单买东西、说要来上班
      const lastUser = [...(body.messages ?? [])].reverse().find((message) => message.role === 'user')
      const userText = typeof lastUser?.content === 'string' ? lastUser.content : ''
      const homeReply = /散步测试([甲乙丙丁戊己庚])/.exec(userText)?.[1]
      const homeText = userText.includes('你自己回家') ? '*我们到家了。*' : ({
        甲: '*我牵着你的手，把你带回了家。*',
        乙: '*我们到家了。*',
        丙: '我们要不要回家？',
        丁: '*我陪你回到公寓。*',
        戊: '*我们到家了。*',
        己: '*我一个人回到公寓了。*',
        庚: '昨天我们一起回到了家。',
      } as Record<string, string>)[homeReply ?? '']
      const field = !hasToolResult
        ? isNpc && userText.includes('拿铁')
          // 同一笔单即使模型把名称缩短、数量报错，也不能再扣一次。
          ? { name: 'purchase_product', args: { productName: '铁', quantity: 2 } }
          : isNpc && (userText.includes('咖啡师') || userText.includes('工作'))
            ? { name: 'apply_for_job', args: { jobTitle: '咖啡师' } }
            : !isNpc && (userText.includes('去河岸咖啡') || userText.includes('你忘了吗，你要去咖啡厅面试店员呀') || homeReply === '戊')
              ? { name: 'move_to_location', args: { locationName: '河岸咖啡' } }
              : userText.includes('工时检查')
                ? { name: 'start_work_shift', args: {} }
                : null
        : null
      const toolText = (body.messages ?? []).find((message) => message.role === 'tool')?.content
      const reply = typeof toolText === 'string' && toolText.startsWith('失败：')
        ? toolText.slice('失败：'.length)
        : isNpc
          ? '给你，拿铁一杯。'
          : homeText ?? '嗯，我在忙，等我一下。'
      const toolCall = {
        id: 'call-1',
        type: 'function',
        function: field ? { name: field.name, arguments: JSON.stringify(field.args) } : undefined,
      }

      if (body.stream) {
        sse(res, [{
          id: 'chatcmpl-stream',
          choices: [{
            index: 0,
            delta: field ? { tool_calls: [{ index: 0, ...toolCall }] } : { content: reply },
          }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        }])
        return
      }

      const payload = {
        id: field ? 'chatcmpl-tool' : 'chatcmpl-text',
        choices: [{
          index: 0,
          message: field
            ? { role: 'assistant', content: null, tool_calls: [toolCall] }
            : { role: 'assistant', content: reply },
        }],
        usage: { prompt_tokens: 20, completion_tokens: 8, total_tokens: 28 },
      }

      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(payload))
    })
  })

  return new Promise((resolve) => {
    upstream.listen(0, '127.0.0.1', () => resolve())
  })
}

async function setBusinessOpen(businessId: string): Promise<void> {
  const client = new Client({ connectionString: process.env.DATABASE_URL })
  await client.connect()
  try {
    await client.query('UPDATE world_businesses SET open_minute = 0, close_minute = 0 WHERE id = $1', [
      businessId,
    ])
  } finally {
    await client.end()
  }
}

beforeAll(async () => {
  await startUpstream()
  const port = (upstream.address() as AddressInfo).port

  const { buildApp } = await import('../src/app')
  app = await buildApp()
  await app.ready()

  const reg = await api<{ tokens: { accessToken: string } }>('POST', '/auth/register', {
    body: { username: 'scene_user', password: 'pass12345', displayName: '小禾', device: device('dev-scene') },
  })
  token = reg.json.tokens.accessToken
  // 固定聊天用例的站位，避免地图读取把不在用户身边的 AI 按现实时间移去下个作息地点。
  expect((await api('PATCH', '/settings', {
    token, body: { worldRoutinesEnabled: false, worldNeedsEnabled: false },
  })).status).toBe(200)

  const created = await api<{ worldId: string; actorId: string }>('POST', '/world', {
    token,
    body: { name: '场景小镇' },
  })
  worldId = created.json.worldId
  selfActorId = created.json.actorId

  const map = await api<{ map: any }>('GET', `/world/${worldId}`, { token })
  const cafe = map.json.map.businesses.find((row: any) => row.key === 'riverside_cafe')
  const store = map.json.map.businesses.find((row: any) => row.key === 'town_store')
  baristaActorId = map.json.map.actors.find((row: any) => row.name === '林夏').id
  zhouActorId = map.json.map.actors.find((row: any) => row.name === '周叔').id
  latteId = cafe.products.find((row: any) => row.key === 'cafe_latte').id
  cafeLocationId = cafe.locationId
  storeLocationId = store.locationId
  await setBusinessOpen(cafe.id)

  const provider = await api<{ provider: { id: string } }>('POST', '/ai/providers', {
    token,
    body: {
      name: '替身上游',
      baseUrl: `http://127.0.0.1:${port}/v1`,
      model: 'stub-model',
      apiKey: 'sk-stub',
      keyLocation: 'server',
    },
  })
  const providerId = provider.json.provider.id

  const persona = await api<{ persona: { id: string } }>('POST', '/ai/personas', {
    token,
    body: { name: '小禾', systemPrompt: '你是小禾，温柔的朋友。', replyStyle: 'chatty', defaultChatMode: 'roleplay' },
  })
  personaId = persona.json.persona.id
  const conv = await api<{ conversation: { id: string } }>('POST', '/ai/conversations', {
    token,
    body: { personaId: persona.json.persona.id, providerId },
  })
  conversationId = conv.json.conversation.id

  // 场景会话 + 接入世界 + 人挪到咖啡厅，才有「同地点」的关系
  await api('PATCH', `/ai/conversations/${conversationId}/chat-mode`, {
    token,
    body: { chatMode: 'roleplay' },
  })
  await api('POST', `/ai/sessions/${conversationId}/world`, { token, body: { worldId } })
  await api('POST', `/world/${worldId}/move`, { token, body: { locationId: cafeLocationId, actorId: selfActorId } })
})

afterAll(async () => {
  await app.close()
  const { closeDb } = await import('../src/db')
  await closeDb()
  await new Promise<void>((resolve) => upstream.close(() => resolve()))
  try {
    rmSync(dataDir, { recursive: true, force: true })
  } catch {
    /* 忽略 */
  }
})

describe('@ 店员点单', () => {
  it('NPC 用自己的身份应答、真实扣款，主角色只在有事件时才接话', async () => {
    const before = await api<{ map: any }>('GET', `/world/${worldId}`, { token })
    const balanceBefore = before.json.map.wallet.balance
    expect(latteId).toBeTruthy()

    const nonce = 'scene-order-1'
    await api('POST', '/messages', {
      token,
      body: {
        conversationId,
        clientNonce: nonce,
        type: 'text',
        content: '@林夏 来一杯拿铁',
        meta: { actorMentions: [baristaActorId] },
      },
    })
    const generated = await api('POST', '/ai/generations', {
      token,
      body: { conversationId, content: '@林夏 来一杯拿铁', clientNonce: nonce },
    })
    expect(generated.status).toBe(200)

    const messages = await api<{ messages: Array<any> }>(
      'GET',
      `/conversations/${conversationId}/messages?limit=30`,
      { token },
    )
    const actorMessages = messages.json.messages.filter((message) => message.senderType === 'actor')
    expect(actorMessages.length).toBeGreaterThan(0)
    expect(actorMessages[actorMessages.length - 1].meta.actor.name).toBe('林夏')
    expect(actorMessages[actorMessages.length - 1].meta.actor.role).toBe('咖啡师')
    expect(messages.json.messages.filter((message) =>
      message.senderType === 'system' && message.content.includes('买下拿铁')).map((message) => message.content),
    ).toEqual([expect.stringContaining('买下拿铁×1，付了 22')])

    // 钱真的扣了，库存真的动了，流水真的有一条
    const after = await api<{ map: any }>('GET', `/world/${worldId}`, { token })
    expect(after.json.map.wallet.balance).toBe(balanceBefore - 22)
    const cafe = after.json.map.businesses.find((row: any) => row.key === 'riverside_cafe')
    // NPC 顾客同槽也可能买走一杯，所以只断言「确实少了一」以上
    expect(cafe.products.find((row: any) => row.key === 'cafe_latte').stock).toBeLessThan(40)

    const ledger = await api<{ transactions: any[] }>('GET', `/world/${worldId}/transactions`, { token })
    expect(ledger.json.transactions[0].amount).toBe(-22)
    expect(ledger.json.transactions[0].memo).toContain('拿铁')

    // 交易产生了事件，所以主角色也接了话（不然只会看到店员一个人说）
    const aiMessages = messages.json.messages.filter((message) => message.senderType === 'ai')
    expect(aiMessages.length).toBeGreaterThan(0)

    // NPC 那轮确实拿到了世界工具，而不是被主角色代为扮演
    const npcCall = upstreamCalls.find((call) => call.isNpc)
    expect(npcCall?.tools).toContain('purchase_product')
    // NPC 知道对面是「和你聊天的人」，不是泛泛的「镇上的住客」
    expect(npcCall?.system).toContain('和你聊天的人')
    expect(npcCall?.system).not.toContain('镇上的住客')
    // NPC 也要拿到世界时间规则，不能套用「剧情时间以对话为准」
    expect(npcCall?.system).toContain('【世界状态】和【此刻】给出的为准')
    expect(npcCall?.system).toContain('- 已确认：你在河岸咖啡买下拿铁×1')
    expect(upstreamCalls.find((call) => call.isNpc && call.messages.some((message) => message.role === 'tool'))
      ?.messages.find((message) => message.role === 'tool')?.content).toContain('买下拿铁×1')

    // 本轮用户消息在 NPC 上下文里只出现一次（历史已排除当前消息）
    const npcUserText = (npcCall?.messages ?? [])
      .filter((message) => message.role === 'user')
      .map((message) => message.content ?? '')
      .join('\n')
    expect(npcUserText.split('@林夏 来一杯拿铁').length - 1).toBe(1)
    // 主角色读到 NPC 台词时带说话人前缀，不会误当成用户说的
    const primaryCall = upstreamCalls.find((call) => !call.isNpc)
    const responsiveWorldTools = ['draft_appointment', 'respond_to_appointment', 'respond_to_household', 'propose_claimed_shop']
    expect(primaryCall?.tools).toEqual(expect.arrayContaining(responsiveWorldTools))
    expect(npcCall?.tools?.some((tool) => responsiveWorldTools.includes(tool))).toBe(false)
    expect(
      primaryCall?.messages.some(
        (message) => message.role === 'user' && message.content?.includes('（林夏：'),
      ),
    ).toBe(true)
  })

  it('熟客提示只取本人在该店的有效购买，闲聊不会产生购买', async () => {
    const db = new Client({ connectionString: process.env.DATABASE_URL })
    await db.connect()
    try {
      const { lastShopPurchase } = await import('../src/services/world-regular-customer')
      const shops = await db.query('SELECT id, biz_key FROM world_businesses WHERE world_id = $1', [worldId])
      const cafe = shops.rows.find((row) => row.biz_key === 'riverside_cafe').id
      const store = shops.rows.find((row) => row.biz_key === 'town_store').id
      const storeProduct = (await db.query('SELECT id FROM world_products WHERE business_id = $1 LIMIT 1', [store])).rows[0].id
      expect(await lastShopPurchase(db, worldId, selfActorId, cafe)).toBe('拿铁')
      expect(await lastShopPurchase(db, worldId, selfActorId, store)).toBeNull()
      expect(await lastShopPurchase(db, worldId, zhouActorId, cafe)).toBeNull()
      expect(await lastShopPurchase(db, 'other-world', selfActorId, cafe)).toBeNull()
      await db.query('BEGIN')
      await db.query(`INSERT INTO world_transactions
        (id, world_id, actor_id, kind, amount, balance_after, business_id, product_id, idempotency_key, created_at)
        VALUES ('regular-mismatch', $1, $2, 'purchase', -1, 0, $3, $4, 'regular-mismatch', $5)`,
        [worldId, selfActorId, cafe, storeProduct, Date.now() + 100000])
      expect(await lastShopPurchase(db, worldId, selfActorId, cafe)).toBe('拿铁')
      await db.query('ROLLBACK')

      const recent = await api<{ map: { businesses: Array<{ id: string; lastPurchaseProductId: string | null }> } }>('GET', '/world/' + worldId, { token })
      expect(recent.status).toBe(200)
      expect(recent.json.map.businesses.find((row) => row.id === cafe)?.lastPurchaseProductId).toBeTruthy()
      expect(recent.json.map.businesses.find((row) => row.id === store)?.lastPurchaseProductId).toBeNull()

      const before = (await db.query('SELECT count(*)::int AS n FROM world_transactions WHERE actor_id = $1', [selfActorId])).rows[0].n
      const content = '@林夏 你好'
      const clientNonce = 'scene-regular-greeting'
      upstreamCalls.length = 0
      await api('POST', '/messages', { token, body: { conversationId, clientNonce, type: 'text', content, meta: { actorMentions: [baristaActorId] } } })
      expect((await api('POST', '/ai/generations', { token, body: { conversationId, clientNonce, content } })).status).toBe(200)
      const prompt = upstreamCalls.find((call) => call.isNpc)?.system
      expect(prompt).toContain('店铺记录：对方上次在本店买过"拿铁"')
      expect(prompt).toContain('不代表你亲眼见过')
      expect(prompt).toContain('不要据此自动下单、扣款')
      expect((await db.query('SELECT count(*)::int AS n FROM world_transactions WHERE actor_id = $1', [selfActorId])).rows[0].n).toBe(before)
    } finally {
      await db.end()
    }
  })

  it('店没开时只落一条权威拒绝，NPC 拿到同一个结果，不扣款', async () => {
    const snapshot = await api('GET', `/world/${worldId}`, { token })
    const business = snapshot.json.map.businesses.find((row: any) => row.key === 'riverside_cafe')
    const [hour, minute] = String(snapshot.json.map.clock.hhmm).split(':').map(Number)
    const open = ((hour ?? 0) * 60 + (minute ?? 0) + 600) % 1440
    const db = new Client({ connectionString: process.env.DATABASE_URL })
    await db.connect()
    try {
      await db.query('UPDATE world_businesses SET open_minute = $1, close_minute = $2 WHERE id = $3',
        [open, (open + 20) % 1440, business.id])
      const content = '@林夏 我买一杯拿铁'
      const clientNonce = 'scene-closed-shop-action'
      upstreamCalls.length = 0
      const sent = await api('POST', '/messages', { token, body: {
        conversationId, clientNonce, type: 'text', content, meta: { actorMentions: [baristaActorId], worldActionSuggestion: { kind: 'open_shops', worldId } },
      } })
      expect(sent.status).toBeLessThan(300)
      expect((await api('POST', '/ai/generations', {
        token, body: { conversationId, clientNonce, content },
      })).status).toBe(200)
      const history = await api('GET', `/conversations/${conversationId}/messages?limit=50`, { token })
      expect(history.json.messages.filter((row: any) =>
        row.senderType === 'system' && row.content.includes('现在没营业'))).toHaveLength(1)
      const receipt = history.json.messages.find((row: any) => row.senderType === 'system' && row.content.includes('现在没营业'))
      expect(receipt.meta.worldActionSuggestion).toEqual({ kind: 'open_shops', worldId })
      const state = async () => (await db.query(`SELECT
        (SELECT json_agg(t ORDER BY t.id) FROM world_transactions t WHERE t.world_id = $1) AS transactions,
        (SELECT json_agg(a ORDER BY a.id) FROM world_actors a WHERE a.world_id = $1) AS actors,
        (SELECT json_agg(s ORDER BY s.id) FROM world_shift_sessions s WHERE s.world_id = $1) AS shifts,
        (SELECT count(*) FROM messages WHERE conversation_id = $2) AS messages`, [worldId, conversationId])).rows[0]
      const beforeOptions = await state()
      const options = await api('GET', `/world/${worldId}/action-receipts/${receipt.id}/options`, { token })
      expect(options.status).toBe(200)
      expect(options.json.options.some((shop: any) => shop.name === business.name)).toBe(false)
      expect(options.json.options.length).toBeGreaterThan(0)
      expect(await state()).toEqual(beforeOptions)
      expect((await api('GET', `/world/${worldId}/action-receipts/${receipt.id}/options`)).status).toBe(401)
      const userMessage = history.json.messages.find((row: any) => row.clientNonce === clientNonce)
      expect(userMessage.meta?.worldActionSuggestion).toBeUndefined()
      expect((await api('GET', `/world/${worldId}/action-receipts/${userMessage.id}/options`, { token })).status).toBe(404)
      expect((await api('GET', `/world/not-this-world/action-receipts/${receipt.id}/options`, { token })).status).toBe(404)
      const outsider = await api('POST', '/auth/register', { body: {
        username: 'receipt_outsider', password: 'pass12345', displayName: '路人', device: device('receipt-outsider'),
      } })
      expect((await api('GET', `/world/${worldId}/action-receipts/${receipt.id}/options`,
        { token: outsider.json.tokens.accessToken })).status).toBe(404)

      expect(upstreamCalls.find((call) => call.isNpc)?.system).toContain('- 未完成：这次没买成')
      expect(upstreamCalls.find((call) => call.isNpc && call.messages.some((message) => message.role === 'tool'))
        ?.messages.find((message) => message.role === 'tool')?.content).toContain('现在没营业，没有扣款')
      const after = await api('GET', `/world/${worldId}`, { token })
      expect(after.json.map.wallet.balance).toBe(snapshot.json.map.wallet.balance)
    } finally {
      await db.end()
      await setBusinessOpen(business.id)
    }
  })

  it('未排班时会给出真实未打卡结果，不编造开始计薪', async () => {
    const content = '帮我看一下工时检查'
    const clientNonce = 'scene-unassigned-shift-action'
    upstreamCalls.length = 0
    const sent = await api('POST', '/messages', { token, body: { conversationId, clientNonce, type: 'text', content } })
    expect(sent.status).toBeLessThan(300)
    expect((await api('POST', '/ai/generations', { token, body: { conversationId, clientNonce, content } })).status).toBe(200)
    const history = await api('GET', `/conversations/${conversationId}/messages?limit=50`, { token })
    expect(history.json.messages.filter((row: any) =>
      row.senderType === 'system' && row.content === '*没有打卡上班：现在没有可开始的班次，没有开始计薪*')).toHaveLength(1)
    expect(upstreamCalls.find((call) => call.messages.some((message) => message.role === 'tool'))
      ?.messages.find((message) => message.role === 'tool')?.content).toContain('失败：没有打卡上班')
  })

  it('没有交易时主角色不重复接话，只留店员那一句', async () => {
    const before = await api<{ messages: Array<any> }>(
      'GET',
      `/conversations/${conversationId}/messages?limit=50`,
      { token },
    )
    const aiBefore = before.json.messages.filter((message) => message.senderType === 'ai').length
    const actorBefore = before.json.messages.filter((message) => message.senderType === 'actor').length

    await api('POST', '/messages', {
      token,
      body: {
        conversationId,
        clientNonce: 'scene-ask-1',
        type: 'text',
        content: '@林夏 今天人多吗',
        meta: { actorMentions: [baristaActorId] },
      },
    })
    const generated = await api('POST', '/ai/generations', {
      token,
      body: { conversationId, content: '@林夏 今天人多吗', clientNonce: 'scene-ask-1' },
    })
    expect(generated.status).toBe(200)
    expect(generated.json.generation.segments).toBe(0)

    const after = await api<{ messages: Array<any> }>(
      'GET',
      `/conversations/${conversationId}/messages?limit=50`,
      { token },
    )
    expect(after.json.messages.filter((message) => message.senderType === 'actor').length).toBe(
      actorBefore + 1,
    )
    // 没有世界事件，主角色不插话，省掉一次上游调用
    expect(after.json.messages.filter((message) => message.senderType === 'ai').length).toBe(aiBefore)
  })

  it('@ 店员说要来做咖啡师，雇佣关系真的落库', async () => {
    await api('POST', '/messages', {
      token,
      body: {
        conversationId,
        clientNonce: 'scene-job-1',
        type: 'text',
        content: '@林夏 我想来店里做咖啡师',
        meta: { actorMentions: [baristaActorId] },
      },
    })
    const generated = await api('POST', '/ai/generations', {
      token,
      body: { conversationId, content: '@林夏 我想来店里做咖啡师', clientNonce: 'scene-job-1' },
    })
    expect(generated.status).toBe(200)

    const schedule = await api<{ schedule: any[] }>('GET', `/world/${worldId}/schedule`, { token })
    expect(schedule.json.schedule.some((row) => row.title === '咖啡师')).toBe(true)
    expect(schedule.json.schedule[0].businessName).toBe('河岸咖啡')
  })

  it('主角色的上下文里有镇上的地方和人，不用现编', async () => {
    upstreamCalls.length = 0
    await api('POST', '/messages', {
      token,
      body: {
        conversationId,
        clientNonce: 'scene-atlas-1',
        type: 'text',
        content: '河岸咖啡今天人多吗',
      },
    })
    const generated = await api('POST', '/ai/generations', {
      token,
      body: { conversationId, content: '河岸咖啡今天人多吗', clientNonce: 'scene-atlas-1' },
    })
    expect(generated.status).toBe(200)

    const primary = upstreamCalls.find((call) => !call.isNpc)
    expect(primary).toBeTruthy()
    // 地名与真人名都在常驻块里：这是「她知道河岸咖啡是什么」的唯一来源
    expect(primary!.system).toContain('【你住的镇子】')
    expect(primary!.system).toContain('河岸咖啡')
    expect(primary!.system).toContain('林夏')
    expect(primary!.system).toContain('周叔')
    expect(primary!.system).toContain('不要另编地名或人名')
  })

  it.each([
    '你忘了吗，你要去咖啡厅面试店员呀，不然你都没钱吃饭',
    '你自己回家休息吧',
  ])('提醒角色独自行动不会移动用户：%s', async (content) => {
    const client = new Client({ connectionString: process.env.DATABASE_URL })
    await client.connect()
    try {
      const session = await client.query('SELECT actor_id FROM ai_sessions WHERE conversation_id = $1', [conversationId])
      const companionId = String(session.rows[0].actor_id)
      await client.query('UPDATE world_shifts SET active = 0 WHERE actor_id = ANY($1::text[])', [[selfActorId, companionId]])
      await client.query("UPDATE world_actors SET location_id = $1, activity_kind = 'idle' WHERE id = ANY($2::text[])", [storeLocationId, [selfActorId, companionId]])
      const clientNonce = content.includes('面试') ? 'solo-reminder-cafe' : 'solo-reminder-home'
      expect((await api('POST', '/messages', { token, body: { conversationId, clientNonce, type: 'text', content } })).status).toBeLessThan(300)
      expect((await api('POST', '/ai/generations', { token, body: { conversationId, clientNonce, content } })).status).toBe(200)
      const actors = await client.query('SELECT location_id FROM world_actors WHERE id = ANY($1::text[])', [[selfActorId, companionId]])
      expect(actors.rows.map((row) => row.location_id)).toEqual([storeLocationId, storeLocationId])
      const { resetForTests } = await import('../src/http/plugins/rate-limit')
      resetForTests()
    } finally {
      await client.end()
    }
  })

  it('说「我们去河岸咖啡」会真的移动，站在一起的角色一起过去', async () => {
    const client = new Client({ connectionString: process.env.DATABASE_URL })
    await client.connect()
    let companionId = ''
    let homeId = ''
    try {
      const session = await client.query('SELECT actor_id FROM ai_sessions WHERE conversation_id = $1', [
        conversationId,
      ])
      companionId = String(session.rows[0].actor_id)
      const home = await client.query(
        "SELECT id FROM world_locations WHERE world_id = $1 AND kind = 'home' LIMIT 1",
        [worldId],
      )
      homeId = String(home.rows[0].id)

      // 让两人都在公寓、都没有班次，才谈得上「一起过去」
      await client.query('UPDATE world_shifts SET active = 0 WHERE actor_id = ANY($1::text[])', [
        [selfActorId, companionId],
      ])
      await client.query(
        "UPDATE world_actors SET location_id = $1, activity_kind = 'idle' WHERE id = ANY($2::text[])",
        [homeId, [selfActorId, companionId]],
      )
    } finally {
      await client.end()
    }

    await api('POST', '/messages', {
      token,
      body: {
        conversationId,
        clientNonce: 'scene-move-1',
        type: 'text',
        content: '我们去河岸咖啡吧',
      },
    })
    const generated = await api('POST', '/ai/generations', {
      token,
      body: { conversationId, content: '我们去河岸咖啡吧', clientNonce: 'scene-move-1' },
    })
    expect(generated.status).toBe(200)

    const after = await api<{ map: any }>('GET', `/world/${worldId}`, { token })
    const self = after.json.map.actors.find((row: any) => row.isSelf)
    const companion = after.json.map.actors.find((row: any) => row.id === companionId)
    expect(self.locationId).toBe(cafeLocationId)
    expect(companion.locationId).toBe(cafeLocationId)
  })

  it.each([
    { name: '散步测试甲', streamEnabled: true, outcome: 'home' },
    { name: '散步测试乙', streamEnabled: false, outcome: 'home' },
    { name: '散步测试丙', streamEnabled: true, outcome: 'no-op' },
    { name: '散步测试丁', streamEnabled: true, outcome: 'separate' },
    { name: '散步测试戊', streamEnabled: true, outcome: 'tool' },
    { name: '散步测试己', streamEnabled: false, outcome: 'no-op' },
    { name: '散步测试庚', streamEnabled: false, outcome: 'no-op' },
  ])('主角色实际带用户到家才联动位置：$name（$outcome）', async ({ name, streamEnabled, outcome }) => {
    const settings = await api('PATCH', '/ai/settings', {
      token, body: { streamEnabled, segmentEnabled: false },
    })
    expect(settings.status).toBe(200)
    const client = new Client({ connectionString: process.env.DATABASE_URL })
    await client.connect()
    let companionId = ''
    let homeId = ''
    try {
      const session = await client.query('SELECT actor_id FROM ai_sessions WHERE conversation_id = $1', [conversationId])
      companionId = String(session.rows[0].actor_id)
      const home = await client.query(
        "SELECT id FROM world_locations WHERE world_id = $1 AND kind = 'home' LIMIT 1",
        [worldId],
      )
      homeId = String(home.rows[0].id)
      await client.query('UPDATE world_shifts SET active = 0 WHERE actor_id = ANY($1::text[])', [
        [selfActorId, companionId],
      ])
      await client.query(
        "UPDATE world_actors SET location_id = $1, activity_kind = 'idle' WHERE id = ANY($2::text[])",
        [outcome === 'tool' ? storeLocationId : cafeLocationId, [selfActorId, companionId]],
      )
      if (outcome === 'separate') {
        await client.query('UPDATE world_actors SET location_id = $1 WHERE id = $2', [storeLocationId, selfActorId])
      }
    } finally {
      await client.end()
    }

    const historyBefore = await api('GET', `/conversations/${conversationId}/messages?limit=50`, { token })
    const priorAnnouncements = historyBefore.json.messages.filter((row: any) =>
      row.senderType === 'system' && row.content === '*你们一起到了公寓*').length
    const clientNonce = `scene-home-${name.charCodeAt(name.length - 1)}`
    const sent = await api('POST', '/messages', {
      token, body: { conversationId, clientNonce, type: 'text', content: name },
    })
    expect(sent.status).toBeLessThan(300)
    const generated = await api('POST', '/ai/generations', {
      token, body: { conversationId, content: name, clientNonce },
    })
    expect(generated.status).toBe(200)

    const after = await api<{ map: any }>('GET', `/world/${worldId}`, { token })
    const self = after.json.map.actors.find((row: any) => row.isSelf)
    const companion = after.json.map.actors.find((row: any) => row.id === companionId)
    expect(self.locationId).toBe(outcome === 'home' ? homeId : outcome === 'separate' ? storeLocationId : cafeLocationId)
    expect(companion.locationId).toBe(outcome === 'home' ? homeId : cafeLocationId)
    const history = await api('GET', `/conversations/${conversationId}/messages?limit=50`, { token })
    expect(history.json.messages.filter((row: any) =>
      row.senderType === 'system' && row.content === '*你们一起到了公寓*').length).toBe(
      priorAnnouncements + (outcome === 'home' ? 1 : 0),
    )
  })

  it('模型没调移动工具时，服务端照样按去意挪位置', async () => {
    const client = new Client({ connectionString: process.env.DATABASE_URL })
    await client.connect()
    try {
      const home = await client.query(
        "SELECT id FROM world_locations WHERE world_id = $1 AND kind = 'home' LIMIT 1",
        [worldId],
      )
      const session = await client.query('SELECT actor_id FROM ai_sessions WHERE conversation_id = $1', [
        conversationId,
      ])
      const companionId = String(session.rows[0].actor_id)
      await client.query('UPDATE world_shifts SET active = 0 WHERE actor_id = $1', [companionId])
      await client.query(
        "UPDATE world_actors SET location_id = $1, activity_kind = 'idle' WHERE id = ANY($2::text[])",
        [String(home.rows[0].id), [selfActorId, companionId]],
      )
    } finally {
      await client.end()
    }

    // 替身只对「去河岸咖啡」出工具调用；这句说的是便利店，模型会直接回文本
    await api('POST', '/messages', {
      token,
      body: {
        conversationId,
        clientNonce: 'scene-intent-1',
        type: 'text',
        content: '我去便利店买瓶水',
      },
    })
    const generated = await api('POST', '/ai/generations', {
      token,
      body: { conversationId, content: '我去便利店买瓶水', clientNonce: 'scene-intent-1' },
    })
    expect(generated.status).toBe(200)

    const map = await api<{ map: any }>('GET', `/world/${worldId}`, { token })
    const self = map.json.map.actors.find((row: any) => row.isSelf)
    // 位置必须跟着话走：不依赖模型是否愿意调用工具
    expect(self.locationName).toBe('二十四小时便利店')
  })

  it('重复提交同一轮 nonce 不会二次扣款', async () => {
    const before = await api<{ map: any }>('GET', `/world/${worldId}`, { token })
    const balanceBefore = before.json.map.wallet.balance

    await api('POST', '/ai/generations', {
      token,
      body: { conversationId, content: '再来说句话', clientNonce: 'scene-order-1' },
    })
    const after = await api<{ map: any }>('GET', `/world/${worldId}`, { token })
    expect(after.json.map.wallet.balance).toBe(balanceBefore)
  })

  /*
   * 真实出过的事故：@周叔 买水，模型自己回了个「三块钱」，用户说付了，
   * 结果一分没扣、背包里也没有。根因是购买完全依赖模型自愿调工具。
   * 这条用例里的替身对「水」永远不调工具——服务端必须自己把钱扣掉。
   */
  it('模型不调工具时，@店员说买水也真的扣款、真的进背包', async () => {
    await api('POST', `/world/${worldId}/move`, {
      token,
      body: { locationId: storeLocationId, actorId: selfActorId },
    })
    const before = await api<{ map: any }>('GET', `/world/${worldId}`, { token })
    const balanceBefore = before.json.map.wallet.balance
    const inventoryBefore = await api<{ items: any[] }>('GET', `/world/${worldId}/inventory`, { token })
    const waterBefore =
      inventoryBefore.json.items.find((row: any) => row.name === '矿泉水')?.quantity ?? 0
    upstreamCalls.length = 0

    await api('POST', '/messages', {
      token,
      body: {
        conversationId,
        clientNonce: 'scene-water-1',
        type: 'text',
        content: '@周叔 帮我拿一瓶水',
        meta: { actorMentions: [zhouActorId] },
      },
    })
    const generated = await api('POST', '/ai/generations', {
      token,
      body: { conversationId, content: '@周叔 帮我拿一瓶水', clientNonce: 'scene-water-1' },
    })
    expect(generated.status).toBe(200)

    // 钱、货、流水三样都得对上真实价目（矿泉水 6）
    const after = await api<{ map: any }>('GET', `/world/${worldId}`, { token })
    expect(after.json.map.wallet.balance).toBe(balanceBefore - 6)

    const inventoryAfter = await api<{ items: any[] }>('GET', `/world/${worldId}/inventory`, { token })
    expect(inventoryAfter.json.items.find((row: any) => row.name === '矿泉水')?.quantity).toBe(
      waterBefore + 1,
    )

    const ledger = await api<{ transactions: any[] }>('GET', `/world/${worldId}/transactions`, { token })
    expect(ledger.json.transactions[0].amount).toBe(-6)
    expect(ledger.json.transactions[0].memo).toContain('矿泉水')

    // 用户看得到「买了什么、花了多少」，而不是只有一句寒暄
    const messages = await api<{ messages: Array<any> }>(
      'GET',
      `/conversations/${conversationId}/messages?limit=30`,
      { token },
    )
    expect(
      messages.json.messages.some(
        (message: any) =>
          message.senderType === 'system' && message.content.includes('矿泉水') && message.content.includes('6'),
      ),
    ).toBe(true)

    // 店员这一轮的上下文里直接有真实价目，用不着靠记忆报价
    const npcCall = upstreamCalls.find((call) => call.isNpc)
    expect(npcCall?.system).toContain('店里的价目')
    expect(npcCall?.system).toContain('矿泉水 6')
  })

  it('提示词预览在扮演模式下带上世界概览、世界状态与世界时间规则', async () => {
    const preview = await api<{ messages: Array<{ content: string }> }>('POST', '/ai/prompt/preview', {
      token,
      body: { personaId, chatMode: 'roleplay', userInput: '今天人多吗' },
    })
    expect(preview.status).toBe(200)
    const text = preview.json.messages.map((message) => message.content).join('\n')
    expect(text).toContain('【你住的镇子】')
    expect(text).toContain('【世界状态】')
    expect(text).toContain('【世界状态】和【此刻】给出的为准')
    expect(text).toContain('河岸咖啡')
  })

  /*
   * 设置里关掉 NenoWorld 必须是「彻底关」：不只是藏入口，
   * 聊天里也不能再出现位置、余额，世界工具也不该继续挂着。
   */
  it('关掉 NenoWorld 后，聊天不再注入世界状态、也不再挂世界工具', async () => {
    const off = await api<{ settings: { nenoWorldEnabled: boolean } }>('PATCH', '/settings', {
      token,
      body: { nenoWorldEnabled: false },
    })
    expect(off.status).toBe(200)
    expect(off.json.settings.nenoWorldEnabled).toBe(false)

    upstreamCalls.length = 0
    const content = '今天外面热吗'
    await api('POST', '/messages', {
      token,
      body: { conversationId, clientNonce: 'scene-off-1', type: 'text', content },
    })
    await api('POST', '/ai/generations', {
      token,
      body: { conversationId, content, clientNonce: 'scene-off-1' },
    })

    const primary = upstreamCalls.find((call) => !call.isNpc)
    expect(primary).toBeTruthy()
    expect(primary!.system).not.toContain('【世界状态】')
    expect(primary!.system).not.toContain('【你住的镇子】')
    expect(primary!.tools).not.toContain('purchase_product')
  })
})
