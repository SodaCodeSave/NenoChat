import { testDatabaseUrl } from './helpers/pg'
import { Client } from 'pg'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'

const dataDir = mkdtempSync(path.join(tmpdir(), 'nenochat-world-'))
process.env.NODE_ENV = 'test'
process.env.DATA_DIR = dataDir
process.env.DATABASE_URL = testDatabaseUrl(import.meta.url)
process.env.LOG_LEVEL = 'fatal'
process.env.JWT_SECRET = 'test-jwt-secret-at-least-16-chars'
process.env.SECRET_KEY = 'test-aes-secret-at-least-16-chars'

let app: FastifyInstance
let token = ''
let worldId = ''
let conversationId = ''
let selfActorId = ''
let storeBusinessId = ''
let storeWaterId = ''
let baristaActorId = ''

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

/** 直接改库：把营业时间改成确定的区间，避免测试被"现在几点"决定 */
async function setBusinessHours(businessId: string, openMinute: number, closeMinute: number): Promise<void> {
  const client = new Client({ connectionString: process.env.DATABASE_URL })
  await client.connect()
  try {
    await client.query('UPDATE world_businesses SET open_minute = $1, close_minute = $2 WHERE id = $3', [
      openMinute,
      closeMinute,
      businessId,
    ])
  } finally {
    await client.end()
  }
}

/** 直接改库：把钱包余额设成确定值 */
async function setWalletBalance(actorId: string, balance: number): Promise<void> {
  const client = new Client({ connectionString: process.env.DATABASE_URL })
  await client.connect()
  try {
    await client.query('UPDATE world_wallets SET balance = $1 WHERE actor_id = $2', [balance, actorId])
  } finally {
    await client.end()
  }
}

beforeAll(async () => {
  const { buildApp } = await import('../src/app')
  app = await buildApp()
  await app.ready()

  const reg = await api<{ tokens: { accessToken: string } }>('POST', '/auth/register', {
    body: { username: 'world_user', password: 'pass12345', displayName: '小禾', device: device('dev-world') },
  })
  token = reg.json.tokens.accessToken

  const created = await api<{ worldId: string; actorId: string }>('POST', '/world', {
    token,
    body: { name: '测试小镇' },
  })
  expect(created.status).toBe(200)
  worldId = created.json.worldId
  selfActorId = created.json.actorId

  const map = await api<{ map: any }>('GET', `/world/${worldId}`, { token })
  const store = map.json.map.businesses.find((row: any) => row.key === 'town_store')
  storeBusinessId = store.id
  storeWaterId = store.products.find((row: any) => row.key === 'store_water').id
  baristaActorId = map.json.map.actors.find((row: any) => row.kind === 'npc' && row.name === '林夏').id
})

afterAll(async () => {
  await app.close()
  const { closeDb } = await import('../src/db')
  await closeDb()
  try {
    rmSync(dataDir, { recursive: true, force: true })
  } catch {
    /* 忽略 */
  }
})

describe('World 创世', () => {
  it('按模板建城：地点、店铺、商品、NPC、用户 Actor 一次到位', async () => {
    const map = await api<{ map: any }>('GET', `/world/${worldId}`, { token })
    expect(map.status).toBe(200)
    const view = map.json.map

    expect(view.world.name).toBe('测试小镇')
    expect(view.world.tz).toBe('Asia/Shanghai')
    expect(view.locations.map((row: any) => row.key).sort()).toEqual(['bakery', 'cafe', 'diner', 'flower_shop', 'home', 'store', 'street'])
    expect(view.businesses).toHaveLength(5)

    const cafe = view.businesses.find((row: any) => row.key === 'riverside_cafe')
    expect(cafe.products.map((row: any) => row.name).sort()).toEqual(['美式咖啡', '拿铁', '起司蛋糕', '卡布奇诺', '红茶', '黄油曲奇'].sort())
    expect(cafe.products.find((row: any) => row.key === 'cafe_latte').price).toBe(22)

    expect(view.actors.map((row: any) => row.kind).sort()).toEqual(['npc', 'npc', 'npc', 'npc', 'npc', 'user'])
    for (const [key, product] of [['town_bakery', 'bakery_croissant'], ['town_diner', 'diner_rice'], ['town_flower_shop', 'flower_bouquet']]) {
      const shop = view.businesses.find((row: any) => row.key === key)
      expect(shop.products.some((row: any) => row.key === product && row.price > 0)).toBe(true)
    }
    expect(view.selfActorId).toBe(selfActorId)
    expect(view.wallet.balance).toBe(300)
  })

  it('世界时间与现实 1:1，随服务端时钟走', async () => {
    const map = await api<{ map: any }>('GET', `/world/${worldId}`, { token })
    const label = map.json.map.clock.label as string
    expect(label).toMatch(/^\d{4}-\d{2}-\d{2} 周[一二三四五六日] \d{2}:\d{2}$/)
  })

  it('别人的世界读不到', async () => {
    const other = await api<{ tokens: { accessToken: string } }>('POST', '/auth/register', {
      body: { username: 'world_other', password: 'pass12345', displayName: '路人', device: device('dev-other') },
    })
    const denied = await api('GET', `/world/${worldId}`, { token: other.json.tokens.accessToken })
    expect(denied.status).toBe(404)
  })
})

describe('聊天购物', () => {
  it('24 小时店：扣款、进库存、记流水、商店进账', async () => {
    const before = await api<{ map: any }>('GET', `/world/${worldId}`, { token })
    const startBalance = before.json.map.wallet.balance

    const bought = await api<{ result: any }>('POST', `/world/${worldId}/purchase`, {
      token,
      body: { productId: storeWaterId, quantity: 2, clientNonce: 'buy-water-1' },
    })
    expect(bought.status).toBe(200)
    expect(bought.json.result.ok).toBe(true)
    expect(bought.json.result.total).toBe(12)
    expect(bought.json.result.balanceAfter).toBe(startBalance - 12)

    const after = await api<{ map: any }>('GET', `/world/${worldId}`, { token })
    expect(after.json.map.wallet.balance).toBe(startBalance - 12)

    const inventory = await api<{ items: any[] }>('GET', `/world/${worldId}/inventory`, { token })
    const water = inventory.json.items.find((item) => item.key === 'store_water')
    expect(water.quantity).toBe(2)

    const ledger = await api<{ transactions: any[] }>('GET', `/world/${worldId}/transactions`, { token })
    expect(ledger.json.transactions[0].amount).toBe(-12)
    expect(ledger.json.transactions[0].memo).toContain('矿泉水')

    // 商店收入进营收池，事件里能看到这单
    const mapAfter = await api<{ map: any }>('GET', `/world/${worldId}`, { token })
    expect(mapAfter.json.map.recentEvents[0].summary).toContain('矿泉水')
  })

  it('同一个幂等键重复提交不会二次扣款', async () => {
    const first = await api<{ result: any }>('POST', `/world/${worldId}/purchase`, {
      token,
      body: { productId: storeWaterId, quantity: 1, clientNonce: 'idem-key-1' },
    })
    const second = await api<{ result: any }>('POST', `/world/${worldId}/purchase`, {
      token,
      body: { productId: storeWaterId, quantity: 1, clientNonce: 'idem-key-1' },
    })

    expect(first.json.result.ok).toBe(true)
    expect(second.json.result.ok).toBe(true)
    expect(second.json.result.replayed).toBe(true)
    expect(second.json.result.balanceAfter).toBe(first.json.result.balanceAfter)

    const inventory = await api<{ items: any[] }>('GET', `/world/${worldId}/inventory`, { token })
    // 只多了一瓶，不是两瓶
    expect(inventory.json.items.find((item) => item.key === 'store_water').quantity).toBe(3)
  })

  it('库存不够时拒绝，且不扣钱', async () => {
    // 先把咖啡厅设成全天营业：否则 21 点后跑测试，失败原因会变成 closed 而不是 sold_out
    const map0 = await api<{ map: any }>('GET', `/world/${worldId}`, { token })
    const cafeId = map0.json.map.businesses.find((row: any) => row.key === 'riverside_cafe').id
    await setBusinessHours(cafeId, 0, 0)

    const map = await api<{ map: any }>('GET', `/world/${worldId}`, { token})
    const cafe = map.json.map.businesses.find((row: any) => row.key === 'riverside_cafe')
    const cake = cafe.products.find((row: any) => row.key === 'cafe_cake')
    const cakeStockBefore = cake.stock
    // NPC 顾客可能已经买走一份，只要求够买 20 份就被判售罄
    expect(cakeStockBefore).toBeLessThan(20)

    const tooMany = await api<{ result: any }>('POST', `/world/${worldId}/purchase`, {
      token,
      body: { productId: cake.id, quantity: 20, clientNonce: 'cake-over' },
    })
    expect(tooMany.json.result.ok).toBe(false)
    expect(tooMany.json.result.reason).toBe('sold_out')

    const wallet = await api<{ map: any }>('GET', `/world/${worldId}`, { token })
    const cakeAfter = wallet.json.map.businesses
      .find((row: any) => row.key === 'riverside_cafe')
      .products.find((row: any) => row.key === 'cafe_cake')
    // 失败的下单不该动库存；同槽 NPC 顾客是否买单不影响这条断言的口径
    expect(cakeAfter.stock).toBeLessThanOrEqual(cakeStockBefore)
  })

  it('余额不足时拒绝，并报出真实余额', async () => {
    await setBusinessHours(storeBusinessId, 0, 0)
    // 把余额压到 5：买 10 金币的零食必然不够，不依赖前面花了多少钱
    await setWalletBalance(selfActorId, 5)

    const map = await api<{ map: any }>('GET', `/world/${worldId}`, { token })
    const snack = map.json.map.businesses
      .find((row: any) => row.key === 'town_store')
      .products.find((row: any) => row.key === 'store_snack')

    const over = await api<{ result: any }>('POST', `/world/${worldId}/purchase`, {
      token,
      body: { productId: snack.id, quantity: 1, clientNonce: 'snack-over' },
    })
    expect(over.json.result.ok).toBe(false)
    expect(over.json.result.reason).toBe('insufficient_funds')
    expect(over.json.result.balanceBefore).toBe(5)

    const inventory = await api<{ items: any[] }>('GET', `/world/${worldId}/inventory`, { token })
    const before = inventory.json.items.find((item) => item.key === 'store_snack')
    // 失败不产生库存
    expect(before).toBeUndefined()
  })

  it('复购报价过期或地点不匹配时不扣款，成功交易重放保留原价', async () => {
    const map = (await api<{ map: any }>('GET', `/world/${worldId}`, { token })).json.map
    const store = map.businesses.find((row: any) => row.id === storeBusinessId)
    const otherLocation = map.locations.find((row: any) => row.id !== store.locationId).id
    const client = new Client({ connectionString: process.env.DATABASE_URL })
    await client.connect()
    try {
      await setBusinessHours(storeBusinessId, 0, 0)
      await setWalletBalance(selfActorId, 100)
      await client.query('UPDATE world_actors SET location_id = $1 WHERE id = $2', [store.locationId, selfActorId])
      const snapshot = async () => (await client.query(`SELECT w.balance, p.stock,
        (SELECT count(*)::int FROM world_transactions WHERE actor_id = $1) AS transactions
        FROM world_wallets w CROSS JOIN world_products p WHERE w.actor_id = $1 AND p.id = $2`, [selfActorId, storeWaterId])).rows[0]
      const before = await snapshot()
      const post = (body: object) => api<{ result: any }>('POST', `/world/${worldId}/purchase`, { token, body })
      const quote = { productId: storeWaterId, quantity: 2, expectedUnitPrice: 6, requiredLocationId: store.locationId }
      const invalidPair = await post({ productId: storeWaterId, clientNonce: 'quote-pair', expectedUnitPrice: 6 })
      expect(invalidPair.status).toBe(400)
      await client.query('UPDATE world_products SET price = 9 WHERE id = $1', [storeWaterId])
      const stalePrice = await post({ ...quote, clientNonce: 'quote-price' })
      expect(stalePrice.json.result.reason).toBe('price_changed')
      expect(stalePrice.json.result.detail).toContain('重新确认')
      expect(await snapshot()).toEqual(before)
      await client.query('UPDATE world_products SET price = 6 WHERE id = $1', [storeWaterId])
      await client.query('UPDATE world_actors SET location_id = $1 WHERE id = $2', [otherLocation, selfActorId])
      const staleLocation = await post({ ...quote, clientNonce: 'quote-location' })
      expect(staleLocation.json.result.ok).toBe(false)
      expect(await snapshot()).toEqual(before)
      const wrongShop = await post({ ...quote, requiredLocationId: otherLocation, clientNonce: 'quote-shop' })
      expect(wrongShop.json.result.ok).toBe(false)
      expect(await snapshot()).toEqual(before)
      await client.query('UPDATE world_actors SET location_id = $1 WHERE id = $2', [store.locationId, selfActorId])
      const first = await post({ ...quote, clientNonce: 'quote-replay' })
      expect(first.json.result.ok).toBe(true)
      const after = await snapshot()
      expect(after.balance).toBe(before.balance - 12)
      await client.query('UPDATE world_products SET price = 9 WHERE id = $1', [storeWaterId])
      await client.query('UPDATE world_actors SET location_id = $1 WHERE id = $2', [otherLocation, selfActorId])
      const replay = await post({ ...quote, clientNonce: 'quote-replay' })
      expect(replay.json.result).toMatchObject({ ok: true, replayed: true, price: 6, total: 12, transactionId: first.json.result.transactionId })
      expect(await snapshot()).toEqual(after)
    } finally {
      await client.query('UPDATE world_products SET price = 6 WHERE id = $1', [storeWaterId])
      await client.end()
    }
  })

  it('店铺没营业时拒绝', async () => {
    // 咖啡厅设成明天才会开的窗口，当前时刻必然不在营业区间
    const map = await api<{ map: any }>('GET', `/world/${worldId}`, { token })
    const cafe = map.json.map.businesses.find((row: any) => row.key === 'riverside_cafe')
    const [hh, mm] = (map.json.map.clock.hhmm as string).split(':').map(Number)
    const nowMinutes = hh * 60 + mm
    const open = (nowMinutes + 60) % 1440
    const close = (nowMinutes + 120) % 1440
    await setBusinessHours(cafe.id, open, close)

    const latte = cafe.products.find((row: any) => row.key === 'cafe_latte')
    const closed = await api<{ result: any }>('POST', `/world/${worldId}/purchase`, {
      token,
      body: { productId: latte.id, quantity: 1, clientNonce: 'closed-latte' },
    })
    expect(closed.json.result.ok).toBe(false)
    expect(closed.json.result.reason).toBe('closed')
  })
})

describe('人物记忆', () => {
  it('在场 NPC 把这次交易记成 actor 作用域的记忆', async () => {
    // 用户移到咖啡厅，买一杯拿铁：店员是目击者，应该记住这件事
    const map = await api<{ map: any }>('GET', `/world/${worldId}`, { token })
    const cafe = map.json.map.businesses.find((row: any) => row.key === 'riverside_cafe')
    await setBusinessHours(cafe.id, 0, 0)
    await setWalletBalance(selfActorId, 300)
    await api('POST', `/world/${worldId}/move`, { token, body: { worldId, locationId: cafe.locationId } })

    const latte = cafe.products.find((row: any) => row.key === 'cafe_latte')
    const bought = await api<{ result: any }>('POST', `/world/${worldId}/purchase`, {
      token,
      body: { productId: latte.id, quantity: 1, clientNonce: 'memory-latte' },
    })
    expect(bought.json.result.ok).toBe(true)

    const client = new Client({ connectionString: process.env.DATABASE_URL })
    await client.connect()
    try {
      const rows = await client.query(
        `SELECT content FROM ai_memory_items WHERE scope = 'actor' AND scope_id = $1 ORDER BY created_at DESC`,
        [baristaActorId],
      )
      expect(rows.rowCount).toBeGreaterThan(0)
      expect(rows.rows[0].content).toContain('拿铁')
    } finally {
      await client.end()
    }
  })
})

describe('场景接入与 @ 候选', () => {
  it('会话接入 World 后，同地点的人排在候选前面', async () => {
    const provider = await api<{ provider: { id: string } }>('POST', '/ai/providers', {
      token,
      body: {
        name: '测试商',
        baseUrl: 'https://example.com/v1',
        model: 'gpt-6-luna',
        apiKey: 'sk-world-test',
        keyLocation: 'local',
      },
    })
    const persona = await api<{ persona: { id: string } }>('POST', '/ai/personas', {
      token,
      body: { name: '小禾', systemPrompt: '你是小禾，温柔的朋友。', replyStyle: 'chatty' },
    })
    const conv = await api<{ conversation: { id: string } }>('POST', '/ai/conversations', {
      token,
      body: { personaId: persona.json.persona.id, providerId: provider.json.provider.id },
    })
    conversationId = conv.json.conversation.id

    const bound = await api<{ worldId: string; actorId: string }>(
      'POST',
      `/ai/sessions/${conversationId}/world`,
      { token, body: { worldId } },
    )
    expect(bound.status).toBe(200)
    expect(bound.json.worldId).toBe(worldId)

    // 把用户移到咖啡厅：那里的店员才是"在场"的人
    const map = await api<{ map: any }>('GET', `/world/${worldId}`, { token })
    const cafe = map.json.map.businesses.find((row: any) => row.key === 'riverside_cafe')
    const moved = await api<{ locationName: string }>('POST', `/world/${worldId}/move`, {
      token,
      body: { locationId: cafe.locationId, actorId: selfActorId },
    })
    expect(moved.json.locationName).toBe('河岸咖啡')

    const candidates = await api<{ candidates: any[] }>('GET', `/world/${worldId}/mentions`, { token })
    expect(candidates.status).toBe(200)
    const first = candidates.json.candidates[0]
    expect(first.actorId).toBe(baristaActorId)
    expect(first.present).toBe(true)

    const storeClerk = candidates.json.candidates.find((row: any) => row.name === '周叔')
    expect(storeClerk.present).toBe(false)
  })

  it('解绑后会话与 World 脱开', async () => {
    const before = await api<{ world: any }>('GET', `/ai/sessions/${conversationId}/world`, { token })
    expect(before.json.world.id).toBe(worldId)

    const removed = await api('DELETE', `/ai/sessions/${conversationId}/world`, { token })
    expect(removed.status).toBe(200)

    const after = await api<{ world: any }>('GET', `/ai/sessions/${conversationId}/world`, { token })
    expect(after.json.world).toBeNull()
  })
})


describe('背包操作', () => {
  it('仅消费可食用物品，赠送同地点角色，并对重放保持幂等', async () => {
    const client = new Client({ connectionString: process.env.DATABASE_URL })
    await client.connect()
    try {
      const map = (await api<{ map: any }>('GET', `/world/${worldId}`, { token })).json.map
      const location = map.locations[0].id
      await client.query('UPDATE world_actors SET location_id = $1 WHERE id = $2', [location, selfActorId])
      const owner = (await client.query('SELECT owner_id FROM worlds WHERE id=$1', [worldId])).rows[0].owner_id
      const target = { id: 'gift-test-ai' }
      await client.query("INSERT INTO world_actors (id,world_id,owner_id,kind,name,location_id,created_at,updated_at) VALUES ('gift-other-ai',$1,$2,'ai','另一角色',$3,1,1)", [worldId, owner, location])
      await client.query("INSERT INTO world_actors (id,world_id,owner_id,kind,name,location_id,created_at,updated_at) VALUES ($1,$2,$3,'ai','收礼角色',$4,1,1)", [target.id, worldId, owner, location])
      await client.query("INSERT INTO world_inventory (actor_id,item_key,name,kind,quantity,updated_at) VALUES ($1,'test_food','面包','food',4,1),($1,'test_goods','礼盒','goods',1,1) ON CONFLICT (actor_id,item_key) DO UPDATE SET quantity=excluded.quantity", [selfActorId])
      const call = (body: unknown) => api('POST', `/world/${worldId}/inventory/actions`, { token, body })
      const consume = { itemKey: 'test_food', quantity: 1, action: 'consume', clientNonce: 'consume-test' }
      expect((await call(consume)).status).toBe(200)
      expect((await call(consume)).status).toBe(200)
      expect((await call({ ...consume, quantity: 2 })).status).toBe(409)
      expect((await call({ itemKey: 'test_goods', quantity: 1, action: 'consume', clientNonce: 'goods-test' })).status).toBe(400)
      const gift = { itemKey: 'test_food', quantity: 2, action: 'give', targetActorId: target.id, clientNonce: 'gift-test', note: '只给你的话' }
      const results = await Promise.all([call(gift), call(gift)])
      expect(results.map((r) => r.status)).toEqual([200, 200])
      expect(results[0].json).toEqual(results[1].json)
      expect((await call({ ...gift, note: '不同附言' })).status).toBe(409)
      const notes = await client.query('SELECT * FROM world_gift_notes WHERE world_id=$1', [worldId])
      expect(notes.rows).toHaveLength(1)
      expect(notes.rows[0]).toMatchObject({ recipient_actor_id: target.id, note: '只给你的话', quantity: 2 })
      const { buildWorldContext } = await import('../src/services/world-service')
      const { getDb } = await import('../src/db')
      const recipientContext = await buildWorldContext(getDb(), { ownerId: owner, worldId, actorId: target.id, budgetTokens: 700, reconcile: false, includePrivateGiftNotes: true })
      expect(recipientContext.text).toContain('只给你的话')
      const noPrivateContext = await buildWorldContext(getDb(), { ownerId: owner, worldId, actorId: target.id, budgetTokens: 700, reconcile: false })
      expect(noPrivateContext.text).not.toContain('只给你的话')
      const otherRoleContext = await buildWorldContext(getDb(), { ownerId: owner, worldId, actorId: 'gift-other-ai', budgetTokens: 700, reconcile: false, includePrivateGiftNotes: true })
      expect(otherRoleContext.text).not.toContain('只给你的话')
      const npcContext = await buildWorldContext(getDb(), { ownerId: owner, worldId, actorId: baristaActorId, budgetTokens: 700, reconcile: false, includePrivateGiftNotes: true })
      expect(npcContext.text).not.toContain('只给你的话')
      const otherContext = await buildWorldContext(getDb(), { ownerId: owner, worldId, actorId: selfActorId, budgetTokens: 700, reconcile: false, includePrivateGiftNotes: true })
      expect(otherContext.text).not.toContain('只给你的话')
      expect((await call({ ...gift, quantity: 2, clientNonce: 'stock-test' })).status).toBe(409)
      await client.query('UPDATE world_actors SET location_id = NULL WHERE id = $1', [target.id])
      expect((await call({ ...gift, quantity: 1, clientNonce: 'distant-test' })).status).toBe(400)
      expect((await call({ ...gift, targetActorId: selfActorId, quantity: 1, clientNonce: 'self-test' })).status).toBe(400)
      expect((await call({ ...gift, targetActorId: 'unknown', quantity: 1, clientNonce: 'unknown-test' })).status).toBe(400)
      const rows = await client.query("SELECT actor_id, quantity FROM world_inventory WHERE item_key='test_food' ORDER BY actor_id")
      expect(Object.fromEntries(rows.rows.map((row) => [row.actor_id, row.quantity]))).toEqual({ [selfActorId]: 1, [target.id]: 2 })
      const events = await client.query("SELECT summary FROM world_events WHERE world_id=$1 AND kind IN ('item_gift','item_consume')", [worldId])
      expect(events.rows).toHaveLength(2)
      expect(events.rows.map((r) => r.summary).join()).toContain('面包')
      expect(events.rows.map((r) => r.summary).join()).not.toContain('只给你的话')
      const other = await api<{ tokens: { accessToken: string } }>('POST', '/auth/register', { body: { username: 'inventory_other', password: 'pass12345', displayName: '其他人', device: device('inventory-other') } })
      expect((await api('POST', `/world/${worldId}/inventory/actions`, { token: other.json.tokens.accessToken, body: consume })).status).toBe(404)
      const forbidden = await api('POST', `/world/${worldId}/inventory/actions`, { body: consume })
      expect(forbidden.status).toBe(401)
    } finally { await client.end() }
  })
})
