import { testDatabaseUrl } from './helpers/pg'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import type { WorldDefinition } from '@nenochat/shared'
import { Client } from 'pg'
import { autoArrange } from '../../../packages/shared/src/world/layout'

const dataDir = mkdtempSync(path.join(tmpdir(), 'nenochat-world-edit-'))
process.env.NODE_ENV = 'test'
process.env.DATA_DIR = dataDir
process.env.DATABASE_URL = testDatabaseUrl(import.meta.url)
process.env.LOG_LEVEL = 'fatal'
process.env.JWT_SECRET = 'test-jwt-secret-at-least-16-chars'
process.env.SECRET_KEY = 'test-aes-secret-at-least-16-chars'

let app: FastifyInstance
let token = ''
let worldId = ''
let base: WorldDefinition

function device(id: string) {
  return { id, name: `设备-${id}`, platform: 'win32', appVersion: '0.1.0' }
}

async function api<T = any>(
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  url: string,
  options: { token?: string; body?: unknown; revision?: number } = {},
): Promise<{ status: number; json: T }> {
  const res = await app.inject({
    method,
    url: `/api/v1${url}`,
    headers: {
      'content-type': 'application/json',
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
      ...(options.revision !== undefined ? { 'x-world-revision': String(options.revision) } : {}),
    },
    ...(options.body !== undefined ? { payload: JSON.stringify(options.body) } : {}),
  })
  return { status: res.statusCode, json: res.json() as T }
}

/** 每次改都从干净的副本开始，避免用例互相污染 */
function clone(): WorldDefinition {
  return structuredClone(base)
}

beforeAll(async () => {
  const { buildApp } = await import('../src/app')
  app = await buildApp()
  await app.ready()

  const registered = await api<{ tokens: { accessToken: string } }>('POST', '/auth/register', {
    body: { username: 'world_editor', password: 'pass12345', displayName: '小禾', device: device('dev-edit-1') },
  })
  token = registered.json.tokens.accessToken

  const created = await api<{ worldId: string }>('POST', '/world', { token, body: {} })
  worldId = created.json.worldId

  const read = await api<{ definition: WorldDefinition }>('GET', `/world/${worldId}/definition`, { token })
  base = read.json.definition
})

afterAll(async () => {
  await app.close()
  rmSync(dataDir, { recursive: true, force: true })
})

describe('读回定义', () => {
  it('拒绝过期版本，同时允许旧客户端不带版本保存', async () => {
    const read = await api<{ definition: WorldDefinition; revision: number }>('GET', `/world/${worldId}/definition`, { token })
    const first = structuredClone(read.json.definition)
    first.name = '版本测试'
    const saved = await api<{ revision: number; definition: WorldDefinition }>('PUT', `/world/${worldId}/definition`, { token, body: first, revision: read.json.revision })
    expect(saved.status).toBe(200)
    expect(saved.json.revision).toBe(read.json.revision + 1)
    const stale = await api('PUT', `/world/${worldId}/definition`, { token, body: read.json.definition, revision: read.json.revision })
    expect(stale.status).toBe(409)
    const current = await api<{ definition: WorldDefinition }>('GET', `/world/${worldId}/definition`, { token })
    expect(current.json.definition.name).toBe('版本测试')
    expect((await api('PUT', `/world/${worldId}/definition`, { token, body: base })).status).toBe(200)
  })
  it('地点、店铺、商品、店员、岗位都在，而且带 id', () => {
    expect(base.locations.length).toBeGreaterThanOrEqual(3)
    expect(base.businesses.length).toBeGreaterThanOrEqual(2)

    const cafe = base.businesses.find((row) => row.name === '河岸咖啡')!
    expect(cafe.id).toBeTruthy()
    expect(cafe.products.some((row) => row.name === '拿铁')).toBe(true)
    expect(cafe.staff.some((row) => row.name === '林夏')).toBe(true)
    expect(cafe.jobs.some((row) => row.title === '咖啡师')).toBe(true)
    // 地点靠 key 与店铺互相对上
    expect(base.locations.some((row) => row.key === cafe.locationKey)).toBe(true)
  })
})

describe('房屋挂牌条件', () => {
  it('经 HTTP 保存和读回，拒绝无效条件及店铺挂牌', async () => {
    const next = clone()
    const place = next.locations.find((row) => !next.businesses.some((shop) => shop.locationKey === row.key))!
    place.kind = 'business'
    place.propertyTerms = { mode: 'rent', amount: 75, period: 'weekly' }
    const saved = await api('PUT', `/world/${worldId}/definition`, { token, body: next })
    expect(saved.status).toBe(200)
    const read = await api<{ definition: WorldDefinition }>('GET', `/world/${worldId}/definition`, { token })
    expect(read.json.definition.locations.find((row) => row.id === place.id)?.propertyTerms).toEqual(place.propertyTerms)
    const invalid = structuredClone(next)
    invalid.locations.find((row) => row.id === place.id)!.propertyTerms = { mode: 'buyout', amount: -1 }
    expect((await api('PUT', `/world/${worldId}/definition`, { token, body: invalid })).status).toBe(400)
    const occupied = structuredClone(next)
    occupied.locations.find((row) => row.key === occupied.businesses[0]!.locationKey)!.propertyTerms = { mode: 'buyout', amount: 100 }
    expect((await api('PUT', `/world/${worldId}/definition`, { token, body: occupied })).status).toBe(400)
    expect((await api('PUT', `/world/${worldId}/definition`, { token, body: base })).status).toBe(200)
  })
})

describe('保存定义', () => {
  it('保护有产权、同住邀请或登记居民的地点，同时允许删除空地点', async () => {
    const next = clone()
    next.locations.push({ key: 'guard_home', name: '保护测试屋', kind: 'home', description: '', x: 10, y: 10, w: 20, h: 20 })
    next.locations = autoArrange(next.locations)
    expect((await api('PUT', `/world/${worldId}/definition`, { token, body: next })).status).toBe(200)
    const read = await api<{ definition: WorldDefinition }>('GET', `/world/${worldId}/definition`, { token })
    const definition = read.json.definition
    const home = definition.locations.find((row) => row.key === 'guard_home')!
    const client = new Client({ connectionString: process.env.DATABASE_URL })
    await client.connect()
    try {
      const actors = await client.query('SELECT id, owner_id, home_location_id FROM world_actors WHERE world_id = $1 LIMIT 2', [worldId])
      expect(actors.rows.length).toBeGreaterThanOrEqual(2)
      const [actor, other] = actors.rows
      const rejectEdit = async (remove: boolean, message: string) => {
        const edit = structuredClone(definition)
        edit.name = '不应保存'
        if (remove) edit.locations = edit.locations.filter((row) => row.id !== home.id)
        else edit.locations.find((row) => row.id === home.id)!.kind = 'public'
        const saved = await api<{ errors: string[] }>('PUT', `/world/${worldId}/definition`, { token, body: edit })
        expect(saved.status).toBe(400)
        expect(saved.json.errors.join('')).toContain(message)
        const unchanged = await api<{ definition: WorldDefinition }>('GET', `/world/${worldId}/definition`, { token })
        expect(unchanged.json.definition.name).toBe(definition.name)
        expect(unchanged.json.definition.locations.find((row) => row.id === home.id)?.kind).toBe('home')
      }
      await client.query('INSERT INTO world_property_claims (id, world_id, location_id, owner_id, actor_id, mode, amount, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', ['edit-claim', worldId, home.id, actor.owner_id, actor.id, 'buyout', 1, Date.now()])
      await rejectEdit(true, '产权')
      await rejectEdit(false, '产权')
      await client.query('DELETE FROM world_property_claims WHERE id = $1', ['edit-claim'])
      for (const response of ['pending', 'accepted']) {
        await client.query('INSERT INTO world_households (id, world_id, owner_id, home_location_id, player_actor_id, invited_actor_id, response, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', ['edit-household', worldId, actor.owner_id, home.id, actor.id, other.id, response, Date.now()])
        await rejectEdit(true, '同住')
        await rejectEdit(false, '同住')
        await client.query('DELETE FROM world_households WHERE id = $1', ['edit-household'])
      }
      await client.query('UPDATE world_actors SET home_location_id = $1 WHERE id = $2', [home.id, actor.id])
      await rejectEdit(true, '居民')
      await rejectEdit(false, '居民')
      await client.query('UPDATE world_actors SET home_location_id = $1 WHERE id = $2', [actor.home_location_id, actor.id])
      const empty = structuredClone(definition)
      empty.locations = empty.locations.filter((row) => row.id !== home.id)
      expect((await api('PUT', `/world/${worldId}/definition`, { token, body: empty })).status).toBe(200)
    } finally {
      await client.end()
    }
  })

  it('改世界名、商品价格与地点坐标后，地图与菜单同步', async () => {
    const next = clone()
    next.name = '雾凇镇'
    next.locations = next.locations.map((row) =>
      row.name === '公寓' ? { ...row, x: 530, y: 620 } : row,
    )
    next.businesses = next.businesses.map((row) =>
      row.name === '河岸咖啡'
        ? { ...row, products: row.products.map((item) => (item.name === '拿铁' ? { ...item, price: 26 } : item)) }
        : row,
    )

    const saved = await api<{ ok: boolean; errors: string[] }>('PUT', `/world/${worldId}/definition`, {
      token,
      body: next,
    })
    expect(saved.status).toBe(200)
    expect(saved.json.ok).toBe(true)

    const map = await api<{ map: any }>('GET', `/world/${worldId}`, { token })
    expect(map.json.map.world.name).toBe('雾凇镇')
    expect(map.json.map.locations.find((row: any) => row.name === '公寓').x).toBe(530)
    expect(
      map.json.map.businesses
        .find((row: any) => row.name === '河岸咖啡')
        .products.find((row: any) => row.name === '拿铁').price,
    ).toBe(26)

    // 后续用例从新状态继续
    const read = await api<{ definition: WorldDefinition }>('GET', `/world/${worldId}/definition`, { token })
    base = read.json.definition
  })

  it('重叠的坐标整份拒绝，一个字段都不改', async () => {
    const next = clone()
    const apartment = next.locations.find((row) => row.name === '公寓')!
    const cafePlace = next.locations.find((row) => row.kind === 'business')!
    next.locations = next.locations.map((row) =>
      row.key === apartment.key ? { ...row, x: cafePlace.x, y: cafePlace.y } : row,
    )

    const saved = await api<{ ok: boolean; errors: string[] }>('PUT', `/world/${worldId}/definition`, {
      token,
      body: next,
    })
    expect(saved.status).toBe(400)
    expect(saved.json.errors.join('')).toContain('压在一起')

    const map = await api<{ map: any }>('GET', `/world/${worldId}`, { token })
    expect(map.json.map.locations.find((row: any) => row.name === '公寓').x).not.toBe(cafePlace.x)
  })

  it('地点上还有店时不许删', async () => {
    const next = clone()
    const cafePlace = next.locations.find((row) => row.kind === 'business')!
    next.locations = next.locations.filter((row) => row.key !== cafePlace.key)

    const saved = await api<{ ok: boolean; errors: string[] }>('PUT', `/world/${worldId}/definition`, {
      token,
      body: next,
    })
    expect(saved.status).toBe(400)
    // 结构校验先发现「店铺指向了不存在的地点」，同样是一句人能看懂的拒绝
    expect(saved.json.errors.length).toBeGreaterThan(0)
  })

  it('地点上还有人时也不许删', async () => {
    // 先把用户挪到中央大街，再删这条街：有人的地点不能删
    const map = await api<{ map: any }>('GET', `/world/${worldId}`, { token })
    const street = map.json.map.locations.find((row: any) => row.kind === 'public')
    await api('POST', `/world/${worldId}/move`, { token, body: { locationId: street.id } })

    const next = clone()
    next.locations = next.locations.filter((row) => row.id !== street.id)

    const saved = await api<{ ok: boolean; errors: string[] }>('PUT', `/world/${worldId}/definition`, {
      token,
      body: next,
    })
    expect(saved.status).toBe(400)
    expect(saved.json.errors.join('')).toContain('还有人')
  })

  it('能新增一家店、一件商品与一位店员，岗位排班一次落清', async () => {
    const next = clone()
    next.locations.push({
      key: 'bookstore_place',
      name: '旧书店',
      kind: 'business',
      description: '门脸很窄，里面很深',
      x: 40,
      y: 10,
      w: 200,
      h: 90,
    })
    next.businesses.push({
      key: 'bookstore',
      name: '旧书店',
      kind: 'shop',
      locationKey: 'bookstore_place',
      description: '卖旧书和旧杂志',
      openMinute: 540,
      closeMinute: 1200,
      staff: [
        { key: 'book_owner', name: '老陈', title: '店主', speechStyle: '慢悠悠', bio: '开了二十年旧书店' },
      ],
      products: [
        { key: 'used_book', name: '旧书', kind: 'goods', price: 30, stock: 12, onSale: true },
      ],
      jobs: [
        {
          key: 'book_clerk',
          title: '店员',
          description: '看店、整理书架',
          hourlyWage: 90,
          weekdays: [1, 2, 3, 4, 5],
          startMinute: 540,
          endMinute: 720,
          openings: 1,
          staffKey: 'book_owner',
        },
      ],
    })

    const saved = await api<{ ok: boolean; errors: string[]; added: number }>(
      'PUT',
      `/world/${worldId}/definition`,
      { token, body: next },
    )
    expect(saved.status).toBe(200)
    expect(saved.json.ok).toBe(true)
    expect(saved.json.added).toBeGreaterThan(0)

    const map = await api<{ map: any }>('GET', `/world/${worldId}`, { token })
    const bookstore = map.json.map.businesses.find((row: any) => row.name === '旧书店')
    expect(bookstore).toBeTruthy()
    expect(bookstore.products.some((row: any) => row.name === '旧书')).toBe(true)
    expect(map.json.map.actors.some((row: any) => row.name === '老陈')).toBe(true)

    const jobs = await api<{ jobs: any[] }>('GET', `/world/${worldId}/jobs`, { token })
    expect(jobs.json.jobs.some((row) => row.businessName === '旧书店' && row.title === '店员')).toBe(true)

    const read = await api<{ definition: WorldDefinition }>('GET', `/world/${worldId}/definition`, { token })
    base = read.json.definition
  })

  it('删掉一件没人买过的商品', async () => {
    const next = clone()
    const bookstore = next.businesses.find((row) => row.name === '旧书店')!
    bookstore.products = bookstore.products.filter((row) => row.name !== '旧书')

    // 商品必须留至少一件，先补一件别的
    bookstore.products.push({ key: 'magazine', name: '旧杂志', kind: 'goods', price: 12, stock: null, onSale: true })

    const saved = await api<{ ok: boolean }>('PUT', `/world/${worldId}/definition`, { token, body: next })
    expect(saved.status).toBe(200)

    const read = await api<{ definition: WorldDefinition }>('GET', `/world/${worldId}/definition`, { token })
    expect(read.json.definition.businesses.find((row) => row.name === '旧书店')!.products).toHaveLength(1)
    base = read.json.definition
  })
})

describe('用定义建城', () => {
  it('一份定义直接建出可用的世界：店铺、店员、岗位、班次都在', async () => {
    const definition: WorldDefinition = {
      name: '山城试验',
      tz: 'Asia/Shanghai',
      currency: '银币',
      startingBalance: 500,
      locations: [
        { key: 'plaza', name: '中央广场', kind: 'public', description: '有喷泉', x: 40, y: 460, w: 920, h: 180 },
        { key: 'inn', name: '山城客栈', kind: 'business', description: '木楼梯', x: 40, y: 40, w: 300, h: 240 },
        { key: 'hut', name: '小屋', kind: 'home', description: '山腰上', x: 700, y: 40, w: 260, h: 240 },
      ],
      businesses: [
        {
          key: 'inn',
          name: '山城客栈',
          kind: 'restaurant',
          locationKey: 'inn',
          description: '做饭也住人',
          openMinute: 360,
          closeMinute: 1380,
          staff: [{ key: 'cook', name: '阿箬', title: '厨子', speechStyle: '嗓门大', bio: '一手好刀工' }],
          products: [{ key: 'noodle', name: '阳春面', kind: 'food', price: 18, stock: 20, onSale: true }],
          jobs: [
            {
              key: 'cook',
              title: '厨子',
              description: '掌勺',
              hourlyWage: 130,
              weekdays: [1, 2, 3, 4, 5, 6],
              startMinute: 360,
              endMinute: 1380,
              openings: 1,
              staffKey: 'cook',
            },
          ],
        },
      ],
    }

    const created = await api<{ worldId: string }>('POST', '/world/definition', {
      token,
      body: { definition },
    })
    expect(created.status).toBe(200)
    expect(created.json.worldId).toBeTruthy()

    const map = await api<{ map: any }>('GET', `/world/${created.json.worldId}`, { token })
    expect(map.json.map.world.name).toBe('山城试验')
    expect(map.json.map.world.currency).toBe('银币')
    expect(map.json.map.businesses[0].name).toBe('山城客栈')
    expect(map.json.map.actors.some((row: any) => row.name === '阿箬')).toBe(true)

    const jobs = await api<{ jobs: any[] }>('GET', `/world/${created.json.worldId}/jobs`, { token })
    expect(jobs.json.jobs[0].title).toBe('厨子')
    // 模板员工的班次随建城一起落地
    expect(jobs.json.jobs[0].hired).toBe(1)
  })

  it('定义不合法时直接拒绝，不会留下半个世界', async () => {
    const created = await api('POST', '/world/definition', {
      token,
      body: {
        definition: {
          name: '',
          tz: 'Asia/Shanghai',
          currency: '金币',
          startingBalance: 300,
          locations: [],
          businesses: [],
        },
      },
    })
    expect(created.status).toBe(400)
  })
})


it('晚期校验拒绝删除有排班的岗位时，先前删掉的商品也会回滚', async () => {
  const created = await api<{ worldId: string; actorId: string }>('POST', '/world', { token, body: { name: '事务回滚测试' } })
  const id = created.json.worldId
  const path = '/world/' + id + '/definition'
  const fixture = (await api<{ definition: WorldDefinition }>('GET', path, { token })).json.definition
  const shop = fixture.businesses.find((b) => b.jobs.length > 0 && b.products.length > 1)!
  const job = shop.jobs[0]!
  const product = shop.products[0]!
  const pg = new Client({ connectionString: process.env.DATABASE_URL })
  await pg.connect()
  try {
    await pg.query("INSERT INTO world_shifts (id,world_id,actor_id,business_id,job_id,job_title,weekdays,start_minute,end_minute,hourly_wage,created_at) VALUES ('atomic-edit-shift',$1,$2,$3,$4,$5,'0',100,200,10,0)", [id,created.json.actorId,shop.id,job.id,job.title])
    shop.products = shop.products.filter((p) => p.id !== product.id)
    shop.jobs = shop.jobs.filter((j) => j.id !== job.id)
    const rejected = await api('PUT',path,{token,body:fixture})
    expect(rejected.status).toBe(400)
    expect((await pg.query("SELECT id FROM world_products WHERE id = $1",[product.id])).rowCount).toBe(1)
    expect((await pg.query("SELECT id FROM world_jobs WHERE id = $1",[job.id])).rowCount).toBe(1)
  } finally { await pg.end() }
})
