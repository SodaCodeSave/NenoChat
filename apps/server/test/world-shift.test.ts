import { testDatabaseUrl } from './helpers/pg'
import { Client } from 'pg'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'

const dataDir = mkdtempSync(path.join(tmpdir(), 'nenochat-shift-'))
process.env.NODE_ENV = 'test'
process.env.DATA_DIR = dataDir
process.env.DATABASE_URL = testDatabaseUrl(import.meta.url)
process.env.LOG_LEVEL = 'fatal'
process.env.JWT_SECRET = 'test-jwt-secret-at-least-16-chars'
process.env.SECRET_KEY = 'test-aes-secret-at-least-16-chars'

let app: FastifyInstance
let token = ''
let worldId = ''
let selfActorId = ''
let baristaActorId = ''
let cafeLocationId = ''
let cafeBusinessId = ''
/** World 时区下的「现在」，测试按它算排班窗口 */
let weekday = 0
let nowMinutes = 0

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

async function sql<T = any>(query: string, params: unknown[] = []): Promise<T[]> {
  const client = new Client({ connectionString: process.env.DATABASE_URL })
  await client.connect()
  try {
    const result = await client.query(query, params)
    return result.rows as T[]
  } finally {
    await client.end()
  }
}

const WEEKDAY_INDEX: Record<string, number> = {
  周日: 0,
  周一: 1,
  周二: 2,
  周三: 3,
  周四: 4,
  周五: 5,
  周六: 6,
}

/** 把某个人的班次挪到「现在」正在进行的窗口，测试不依赖真实作息 */
async function moveShiftToNow(actorId: string, startOffset = 30, endOffset = 30): Promise<string> {
  const rows = await sql<{ id: string }>('SELECT id FROM world_shifts WHERE actor_id = $1 AND active = 1', [
    actorId,
  ])
  const shiftId = rows[0]!.id
  await sql(
    'UPDATE world_shifts SET weekdays = $1, start_minute = $2, end_minute = $3 WHERE id = $4',
    [String(weekday), nowMinutes - startOffset, nowMinutes + endOffset, shiftId],
  )
  return shiftId
}

beforeAll(async () => {
  const { buildApp } = await import('../src/app')
  app = await buildApp()
  await app.ready()

  const reg = await api<{ tokens: { accessToken: string } }>('POST', '/auth/register', {
    body: { username: 'shift_user', password: 'pass12345', displayName: '小禾', device: device('dev-shift') },
  })
  token = reg.json.tokens.accessToken

  const created = await api<{ worldId: string; actorId: string }>('POST', '/world', {
    token,
    body: { name: '班次小镇' },
  })
  worldId = created.json.worldId
  selfActorId = created.json.actorId

  const map = await api<{ map: any }>('GET', `/world/${worldId}`, { token })
  const cafe = map.json.map.businesses.find((row: any) => row.key === 'riverside_cafe')
  cafeLocationId = cafe.locationId
  cafeBusinessId = cafe.id
  baristaActorId = map.json.map.actors.find((row: any) => row.name === '林夏').id
  weekday = WEEKDAY_INDEX[map.json.map.clock.weekdayName as string] ?? 0
  const [hh, mm] = (map.json.map.clock.hhmm as string).split(':').map(Number)
  nowMinutes = hh! * 60 + mm!

  // 工资改由店铺营收出：先把池子喂饱，这些用例测的是结算本身，不是欠薪
  await sql('UPDATE world_businesses SET balance = 5000 WHERE world_id = $1', [worldId])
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

describe('招聘', () => {
  it('模板岗位带着时薪与时段一起落库，固定 NPC 一开始就在岗', async () => {
    const jobs = await api<{ jobs: any[] }>('GET', `/world/${worldId}/jobs`, { token })
    expect(jobs.status).toBe(200)
    const barista = jobs.json.jobs.find((job) => job.title === '咖啡师')
    expect(barista.hourlyWage).toBe(11)
    expect(barista.hired).toBe(1)
    // 第二个空位留给用户或他带来的 AI 角色
    expect(barista.hasVacancy).toBe(true)

    const waiter = jobs.json.jobs.find((job) => job.title === '服务员')
    expect(waiter.hasVacancy).toBe(true)
    expect(waiter.openings).toBe(2)
  })

  it('空位可应聘，招满后拒绝，时段冲突也会被拒绝', async () => {
    const jobs = await api<{ jobs: any[] }>('GET', `/world/${worldId}/jobs`, { token })
    const barista = jobs.json.jobs.find((job) => job.title === '咖啡师')

    const hired = await api<{ result: any }>('POST', `/world/${worldId}/jobs/${barista.id}/apply`, { token })
    expect(hired.json.result.ok).toBe(true)
    expect(hired.json.result.jobTitle).toBe('咖啡师')

    // 两个空位都被占满（模板 NPC + 用户），再应一次就不行了
    const again = await api<{ result: any }>('GET', `/world/${worldId}/jobs`, { token })
    expect(again.json.jobs.find((job: any) => job.title === '咖啡师').hasVacancy).toBe(false)
    const denied = await api<{ result: any }>('POST', `/world/${worldId}/jobs/${barista.id}/apply`, { token })
    expect(denied.json.result.ok).toBe(false)
    expect(denied.json.result.reason).toContain('招满')

    // 同一时段的另一个岗位直接挡掉
    const rows = await sql<{ id: string }>(
      `SELECT j.id FROM world_jobs j WHERE j.world_id = $1 AND j.title = '收银员'`,
      [worldId],
    )
    const clash = await api<{ result: any }>('POST', `/world/${worldId}/jobs/${rows[0]!.id}/apply`, { token })
    expect(clash.json.result.ok).toBe(false)
    expect(clash.json.result.reason).toContain('已经有班')
  })

  it('排班表按任职落库，工作单位写回人物', async () => {
    const schedule = await api<{ schedule: any[] }>('GET', `/world/${worldId}/schedule`, { token })
    expect(schedule.json.schedule.length).toBe(1)
    expect(schedule.json.schedule[0].title).toBe('咖啡师')
    expect(schedule.json.schedule[0].text).toContain('周一至周六 08:00-21:00')

    const map = await api<{ map: any }>('GET', `/world/${worldId}`, { token })
    const self = map.json.map.actors.find((row: any) => row.isSelf)
    expect(self.jobTitle).toBe('咖啡师')
    expect(self.jobBusinessName).toBe('河岸咖啡')
  })
})

describe('到点上班与工资结算', () => {
  it('班次窗口到了就自动到岗并开始计时', async () => {
    await moveShiftToNow(selfActorId, 0, 60)
    const map = await api<{ map: any }>('GET', `/world/${worldId}`, { token })
    const self = map.json.map.actors.find((row: any) => row.isSelf)
    expect(self.locationId).toBe(cafeLocationId)
    expect(self.activityKind).toBe('working')

    const open = await sql<{ id: string; status: string }>(
      `SELECT id, status FROM world_shift_sessions WHERE actor_id = $1 AND status = 'open'`,
      [selfActorId],
    )
    expect(open).toHaveLength(1)
  })

  it('重复对齐不会开出第二条当班记录', async () => {
    await api('GET', `/world/${worldId}`, { token })
    await api('GET', `/world/${worldId}`, { token })
    const rows = await sql(`SELECT id FROM world_shift_sessions WHERE actor_id = $1`, [selfActorId])
    expect(rows).toHaveLength(1)
  })

  it('离开工作地点只暂停计时，当天的工钱不作废', async () => {
    // 把开始时间往前拨 30 分钟：等价于已经干了半小时
    await sql(
      `UPDATE world_shift_sessions SET started_at = started_at - $1 WHERE actor_id = $2 AND status = 'open'`,
      [30 * 60_000, selfActorId],
    )
    const before = await api<{ map: any }>('GET', `/world/${worldId}`, { token })
    const balanceBefore = before.json.map.wallet.balance

    const home = before.json.map.locations.find((row: any) => row.key === 'home')
    await api('POST', `/world/${worldId}/move`, { token, body: { locationId: home.id } })

    // 人走了：只暂停，账挂着。世界时间 1:1，要求人守在店里十三小时不现实
    const after = await api<{ map: any }>('GET', `/world/${worldId}`, { token })
    expect(after.json.map.wallet.balance).toBe(balanceBefore)

    const paused = await sql<{ status: string; accrued_minutes: number }>(
      `SELECT status, accrued_minutes FROM world_shift_sessions WHERE actor_id = $1`,
      [selfActorId],
    )
    expect(paused[0]!.status).toBe('paused')
    expect(paused[0]!.accrued_minutes).toBeGreaterThanOrEqual(30)

    const wage = await sql('SELECT id FROM world_transactions WHERE actor_id = $1 AND kind = $2', [
      selfActorId,
      'wage',
    ])
    expect(wage).toHaveLength(0)
  })

  it('回到岗位上接着累计，不重开第二笔账', async () => {
    await api('POST', `/world/${worldId}/move`, { token, body: { locationId: cafeLocationId } })
    await api('GET', `/world/${worldId}`, { token })

    const sessions = await sql<{ status: string; accrued_minutes: number }>(
      `SELECT status, accrued_minutes FROM world_shift_sessions WHERE actor_id = $1`,
      [selfActorId],
    )
    expect(sessions).toHaveLength(1)
    expect(sessions[0]!.status).toBe('open')
    // 之前累计的那半小时还在，回来不会清零
    expect(sessions[0]!.accrued_minutes).toBeGreaterThanOrEqual(30)
  })

  it('窗口走完按整班结算一次', async () => {
    const before = await api<{ map: any }>('GET', `/world/${worldId}`, { token })
    const balanceBefore = before.json.map.wallet.balance

    // 班次窗口挪成已经结束：下一次对齐就该封账
    await sql(
      `UPDATE world_shifts SET start_minute = $1, end_minute = $2
        WHERE actor_id = $3 AND job_title = '咖啡师' AND active = 1`,
      [nowMinutes - 120, nowMinutes - 10, selfActorId],
    )
    await api('GET', `/world/${worldId}`, { token })

    const closed = await sql<{ status: string; wage: number }>(
      `SELECT status, wage FROM world_shift_sessions WHERE actor_id = $1`,
      [selfActorId],
    )
    expect(closed[0]!.status).toBe('closed')
    // 窗口 110 分钟，咖啡师时薪 11 → 整班 20
    expect(closed[0]!.wage).toBe(20)

    const after = await api<{ map: any }>('GET', `/world/${worldId}`, { token })
    expect(after.json.map.wallet.balance).toBe(balanceBefore + 20)

    const wage = await sql<{ amount: number; memo: string }>(
      `SELECT amount, memo FROM world_transactions WHERE actor_id = $1 AND kind = 'wage'`,
      [selfActorId],
    )
    expect(wage).toHaveLength(1)
    expect(wage[0]!.amount).toBe(20)
    expect(wage[0]!.memo).toContain('整班')
  })

  it('再对齐一次不会重复发工资', async () => {
    const before = await api<{ map: any }>('GET', `/world/${worldId}`, { token })
    await api('GET', `/world/${worldId}`, { token })
    const after = await api<{ map: any }>('GET', `/world/${worldId}`, { token })
    expect(after.json.map.wallet.balance).toBe(before.json.map.wallet.balance)

    const wages = await sql(`SELECT id FROM world_transactions WHERE actor_id = $1 AND kind = 'wage'`, [
      selfActorId,
    ])
    expect(wages).toHaveLength(1)
  })

  it('一份班次一天只算一次：离开后再回店里不会重新计时', async () => {
    await api('POST', `/world/${worldId}/move`, { token, body: { locationId: cafeLocationId } })
    // 同一个班次当天已经结过账，再回来也不该开新会话
    await api('GET', `/world/${worldId}`, { token })

    const sessions = await sql<{ id: string; status: string }>(
      `SELECT id, status FROM world_shift_sessions WHERE actor_id = $1`,
      [selfActorId],
    )
    expect(sessions).toHaveLength(1)
    expect(sessions[0]!.status).toBe('closed')
  })

  it('第二份工作到点自动到岗；离线期间窗口结束，回来时工资已结清', async () => {
    const map = await api<{ map: any }>('GET', `/world/${worldId}`, { token })
    const store = map.json.map.businesses.find((row: any) => row.key === 'town_store')

    // 便利店再排一个班：不同店铺、不同时段，构造"第二份工作"
    await sql(
      `INSERT INTO world_shifts
         (id, world_id, actor_id, business_id, job_id, job_title, weekdays, start_minute, end_minute,
          hourly_wage, active, created_at)
       VALUES ($1, $2, $3, $4, NULL, '收银员', $5, $6, $7, 105, 1, $8)`,
      [
        'shift-store-test',
        worldId,
        selfActorId,
        store.id,
        String(weekday),
        nowMinutes - 5,
        nowMinutes + 120,
        Date.now(),
      ],
    )

    // 一次读取触发对齐：人还在咖啡厅，到点会被自动带到便利店
    const commuted = await api<{ map: any }>('GET', `/world/${worldId}`, { token })
    const self = commuted.json.map.actors.find((row: any) => row.isSelf)
    expect(self.locationId).toBe(store.locationId)
    expect(self.activityKind).toBe('working')

    const open = await sql<{ id: string }>(
      `SELECT id FROM world_shift_sessions WHERE actor_id = $1 AND status = 'open'`,
      [selfActorId],
    )
    expect(open).toHaveLength(1)

    // 先记下结算前的余额：任何一次读取都会触发对齐
    const balanceBefore = commuted.json.map.wallet.balance

    // 模拟离线两小时：窗口整段过去，回来时账已经结了
    await sql(
      `UPDATE world_shifts SET start_minute = $1, end_minute = $2 WHERE id = $3`,
      [nowMinutes - 180, nowMinutes - 60, 'shift-store-test'],
    )

    await api('GET', `/world/${worldId}`, { token })

    const after = await api<{ map: any }>('GET', `/world/${worldId}`, { token })
    // 窗口 120 分钟，时薪 105 → 整班 210
    expect(after.json.map.wallet.balance).toBe(balanceBefore + 210)

    const wages = await sql<{ amount: number }>(
      `SELECT amount FROM world_transactions WHERE actor_id = $1 AND kind = 'wage' ORDER BY created_at`,
      [selfActorId],
    )
    expect(wages.map((row) => row.amount)).toEqual([20, 210])
  })
})

describe('安排 AI 角色上班', () => {
  let aiActorId = ''

  it('把会话接入世界，再指定这个角色去应聘', async () => {
    const provider = await api<{ provider: { id: string } }>('POST', '/ai/providers', {
      token,
      body: {
        name: '班次商',
        baseUrl: 'https://example.com/v1',
        model: 'gpt-6-luna',
        apiKey: 'sk-shift-ai',
        keyLocation: 'local',
      },
    })
    const persona = await api<{ persona: { id: string } }>('POST', '/ai/personas', {
      token,
      body: { name: '阿禾', systemPrompt: '你是阿禾，安静的女生。', replyStyle: 'chatty' },
    })
    const conv = await api<{ conversation: { id: string } }>('POST', '/ai/conversations', {
      token,
      body: { personaId: persona.json.persona.id, providerId: provider.json.provider.id },
    })
    const bound = await api<{ worldId: string; actorId: string }>(
      'POST',
      `/ai/sessions/${conv.json.conversation.id}/world`,
      { token, body: { worldId } },
    )
    expect(bound.status).toBe(200)
    aiActorId = bound.json.actorId

    const jobs = await api<{ jobs: any[] }>('GET', `/world/${worldId}/jobs`, { token })
    const waiter = jobs.json.jobs.find((job) => job.title === '服务员')
    expect(waiter.hasVacancy).toBe(true)

    const hired = await api<{ result: any }>('POST', `/world/${worldId}/jobs/${waiter.id}/apply`, {
      token,
      body: { actorId: aiActorId },
    })
    expect(hired.json.result.ok).toBe(true)

    const schedule = await api<{ schedule: any[] }>(
      'GET',
      `/world/${worldId}/schedule?actorId=${aiActorId}`,
      { token },
    )
    expect(schedule.json.schedule[0].title).toBe('服务员')

    const map = await api<{ map: any }>('GET', `/world/${worldId}`, { token })
    const ai = map.json.map.actors.find((row: any) => row.id === aiActorId)
    expect(ai.jobTitle).toBe('服务员')
    expect(ai.jobBusinessName).toBe('河岸咖啡')
  })

  it('她的班次到点也会被自动带到店里并开始计时', async () => {
    await sql(
      `UPDATE world_shifts SET weekdays = $1, start_minute = $2, end_minute = $3 WHERE actor_id = $4`,
      [String(weekday), nowMinutes - 5, nowMinutes + 60, aiActorId],
    )
    const map = await api<{ map: any }>('GET', `/world/${worldId}`, { token })
    const ai = map.json.map.actors.find((row: any) => row.id === aiActorId)
    expect(ai.locationId).toBe(cafeLocationId)
    expect(ai.activityKind).toBe('working')
    expect(ai.shiftEndsAt).toMatch(/^\d{2}:\d{2}$/)

    const session = await sql<{ id: string }>(
      `SELECT id FROM world_shift_sessions WHERE actor_id = $1 AND status = 'open'`,
      [aiActorId],
    )
    expect(session).toHaveLength(1)
  })

  it('站在一起的人一起走，正在上班的人留在店里', async () => {
    const { getDb } = await import('../src/db')
    const worldService = await import('../src/services/world-service')
    const db = getDb()

    const home = await sql<{ id: string }>(
      `SELECT id FROM world_locations WHERE world_id = $1 AND kind = 'home' LIMIT 1`,
      [worldId],
    )
    const owner = await sql<{ owner_id: string }>(
      'SELECT owner_id FROM world_actors WHERE id = $1',
      [selfActorId],
    )
    const ownerId = owner[0]!.owner_id

    // 两人都在公寓：说「我们去咖啡」时一起过去
    await sql(`UPDATE world_actors SET location_id = $1, activity_kind = 'idle' WHERE id = ANY($2::text[])`, [
      home[0]!.id,
      [selfActorId, aiActorId],
    ])
    const together = await worldService.moveWithCompanion(db, {
      worldId,
      ownerId,
      actorId: selfActorId,
      companionId: aiActorId,
      locationId: cafeLocationId,
    })
    expect(together.movedNames).toHaveLength(2)

    const after = await sql<{ location_id: string }>(
      'SELECT location_id FROM world_actors WHERE id = ANY($1::text[])',
      [[selfActorId, aiActorId]],
    )
    expect(after.every((row) => row.location_id === cafeLocationId)).toBe(true)

    // 她正在上班：不能被带走，用户自己过去
    await sql(`UPDATE world_actors SET location_id = $1 WHERE id = ANY($2::text[])`, [
      home[0]!.id,
      [selfActorId, aiActorId],
    ])
    await sql(`UPDATE world_actors SET activity_kind = 'working' WHERE id = $1`, [aiActorId])

    const alone = await worldService.moveWithCompanion(db, {
      worldId,
      ownerId,
      actorId: selfActorId,
      companionId: aiActorId,
      locationId: cafeLocationId,
    })
    expect(alone.movedNames).toHaveLength(1)

    const aiLocation = await sql<{ location_id: string }>(
      'SELECT location_id FROM world_actors WHERE id = $1',
      [aiActorId],
    )
    expect(aiLocation[0]!.location_id).toBe(home[0]!.id)
  })

  it('不能替别人世界的角色应聘', async () => {
    const other = await api<{ tokens: { accessToken: string } }>('POST', '/auth/register', {
      body: { username: 'shift_other', password: 'pass12345', displayName: '路人', device: device('dev-other-2') },
    })
    const jobs = await api<{ jobs: any[] }>('GET', `/world/${worldId}/jobs`, { token })
    const applied = await api('POST', `/world/${worldId}/jobs/${jobs.json.jobs[0].id}/apply`, {
      token: other.json.tokens.accessToken,
      body: { actorId: aiActorId },
    })
    expect(applied.status).toBe(404)
  })
})

describe('NPC 顾客', () => {
  it('营业中的店铺会按时间槽来客人，重复读取不会多卖', async () => {
    const first = await api<{ map: any }>('GET', `/world/${worldId}`, { token })
    const salesAfterFirst = await sql<{ id: string }>(
      `SELECT id FROM world_transactions WHERE world_id = $1 AND kind = 'npc_sale'`,
      [worldId],
    )
    // 两家店都在营业区间内，最多一家一位客人
    expect(salesAfterFirst.length).toBeLessThanOrEqual(2)

    await api('GET', `/world/${worldId}`, { token })
    await api('GET', `/world/${worldId}`, { token })
    const salesAfterMore = await sql<{ id: string }>(
      `SELECT id FROM world_transactions WHERE world_id = $1 AND kind = 'npc_sale'`,
      [worldId],
    )
    // 同一个时间槽重复对齐不会再多出销售
    expect(salesAfterMore.length).toBe(salesAfterFirst.length)

    if (salesAfterFirst.length > 0) {
      // 卖出去的钱进了那家店经营者的钱包。哪家店先来客人取决于当前时间槽，
      // 所以按流水里的 actor 反查，别写死咖啡厅
      const sales = await sql<{ actor_id: string }>(
        `SELECT actor_id FROM world_transactions WHERE world_id = $1 AND kind = 'npc_sale'`,
        [worldId],
      )
      const owners = await sql<{ total_income: number }>(
        `SELECT total_income FROM world_wallets WHERE actor_id = ANY($1::text[])`,
        [sales.map((row) => row.actor_id)],
      )
      expect(owners.length).toBe(sales.length)
      expect(owners.every((row) => row.total_income > 0)).toBe(true)
      expect(first.json.map.wallet.balance).toBeGreaterThan(0)
    }
  })

  it('打烊的店不接客', async () => {
    const map = await api<{ map: any }>('GET', `/world/${worldId}`, { token })
    const store = map.json.map.businesses.find((row: any) => row.key === 'town_store')
    await sql('UPDATE world_businesses SET open_minute = $1, close_minute = $2 WHERE id = $3', [
      nowMinutes,
      nowMinutes + 1,
      store.id,
    ])
    // 窗口只有一分钟：当前槽的下一个槽必然在窗外，不该再产生这家店的销售
    const before = await sql<{ id: string }>(
      `SELECT id FROM world_transactions WHERE business_id = $1 AND kind = 'npc_sale'`,
      [store.id],
    )
    await api('GET', `/world/${worldId}`, { token })
    const after = await sql<{ id: string }>(
      `SELECT id FROM world_transactions WHERE business_id = $1 AND kind = 'npc_sale'`,
      [store.id],
    )
    expect(after.length).toBe(before.length)
  })
})

describe('NPC 作息', () => {
  it('固定店员有自己的班次，观看视角能看到它在岗', async () => {
    const schedule = await api<{ schedule: any[] }>(
      'GET',
      `/world/${worldId}/schedule?actorId=${baristaActorId}`,
      { token },
    )
    expect(schedule.json.schedule[0].title).toBe('咖啡师')
    expect(schedule.json.schedule[0].hourlyWage).toBe(11)

    // 把她的班次也挪到「现在」，她的位置就应该在店里且状态是工作
    await sql(
      `UPDATE world_shifts SET weekdays = $1, start_minute = $2, end_minute = $3 WHERE actor_id = $4`,
      [String(weekday), nowMinutes - 10, nowMinutes + 60, baristaActorId],
    )
    const map = await api<{ map: any }>('GET', `/world/${worldId}`, { token })
    const barista = map.json.map.actors.find((row: any) => row.name === '林夏')
    expect(barista.locationId).toBe(cafeLocationId)
    expect(barista.activityKind).toBe('working')
    expect(cafeBusinessId).toBeTruthy()
  })
})
