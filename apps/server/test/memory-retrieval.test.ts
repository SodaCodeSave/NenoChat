import { testDatabaseUrl } from './helpers/pg'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { closeDb, initDb, run, type DB } from '../src/db'
import * as memoryRepo from '../src/db/repo/memory'
import { consolidateMemory, loadMemory } from '../src/services/memory-service'
import { MEMORY_COMPACT, MEMORY_RETRIEVAL, type ChatMessage } from '@nenochat/shared'

/**
 * 记忆检索的两块切分：
 * 常驻块必须只由权重决定，换话题也要字节一致，否则上游前缀缓存每轮失效；
 * 相关块只放常驻块之外的高分条目，且不能与常驻块重复。
 */

const dataDir = mkdtempSync(path.join(tmpdir(), 'nenochat-memory-retrieval-'))
process.env.NODE_ENV = 'test'
process.env.DATA_DIR = dataDir
process.env.DATABASE_URL = testDatabaseUrl(import.meta.url)
process.env.LOG_LEVEL = 'fatal'
process.env.JWT_SECRET = 'test-jwt-secret-at-least-16-chars'
process.env.SECRET_KEY = 'test-aes-secret-at-least-16-chars'

let db: DB

/** 记忆条目对 users 有外键，先造一个合法的所有者 */
async function createUser(id: string): Promise<void> {
  await run(
    db,
    `INSERT INTO users (id, username, display_name, password_hash, status, created_at, updated_at)
     VALUES (?, ?, ?, 'x', 'active', ?, ?)`,
    [id, id, id, Date.now(), Date.now()],
  )
}

/** 造够 inlineAllBelow 以上的条目，确保走检索分支而不是全量注入 */
async function seed(ownerId: string, personaId: string, conversationId: string): Promise<void> {
  await createUser(ownerId)
  const rows: Array<{ content: string; importance: number }> = []
  for (let i = 0; i < MEMORY_RETRIEVAL.inlineAllBelow + 6; i++) {
    rows.push({ content: `日常记忆第 ${i} 条：今天做了第 ${i} 件小事`, importance: 0.4 + (i % 5) * 0.05 })
  }
  rows.push({ content: '用户养了一只叫团子的柯基', importance: 0.9 })
  rows.push({ content: '用户对花生过敏', importance: 0.95 })
  // 琐事：权重进不了常驻块，只能靠相关块被带出来
  rows.push({ content: '用户每周三晚上去打羽毛球', importance: 0.3 })
  for (const row of rows) {
    await memoryRepo.insertItem(db, {
      ownerId,
      scope: 'persona',
      scopeId: personaId,
      personaId,
      kind: 'event',
      content: row.content,
      importance: row.importance,
      confidence: 0.7,
      sourceConversationId: conversationId,
    })
  }
}

beforeAll(async () => {
  db = await initDb()
})

afterAll(async () => {
  await closeDb()
  rmSync(dataDir, { recursive: true, force: true })
})

describe('记忆上下文的两块切分', () => {
  it('换一个话题，常驻块的内容与顺序都不变', async () => {
    const ownerId = 'owner-stable-core'
    await seed(ownerId, 'p1', 'c1')

    const coffee = await loadMemory(db, {
      ownerId,
      personaId: 'p1',
      conversationId: 'c1',
      query: '今天喝的美式咖啡有点苦',
    })
    const dog = await loadMemory(db, {
      ownerId,
      personaId: 'p1',
      conversationId: 'c1',
      query: '羽毛球',
    })

    expect(coffee.core.length).toBeGreaterThan(0)
    expect(dog.core.map((item) => item.id)).toEqual(coffee.core.map((item) => item.id))
  })

  it('相关块装的是本轮最相关的条目，且不会和常驻块重复', async () => {
    const ownerId = 'owner-relevant-split'
    await seed(ownerId, 'p2', 'c2')

    const memory = await loadMemory(db, {
      ownerId,
      personaId: 'p2',
      conversationId: 'c2',
      query: '这周三还去打球吗',
    })

    const coreIds = new Set(memory.core.map((item) => item.id))
    const relatedIds = memory.relevant.map((item) => item.id)
    expect(relatedIds.some((id) => coreIds.has(id))).toBe(false)
    expect(memory.relevant.some((item) => item.content.includes('羽毛球'))).toBe(true)
  })

  it('没有相关话题时不硬塞相关块', async () => {
    const ownerId = 'owner-empty-relevant'
    await seed(ownerId, 'p3', 'c3')

    const memory = await loadMemory(db, {
      ownerId,
      personaId: 'p3',
      conversationId: 'c3',
      query: '量子力学',
    })

    // 关键词召回为空时不允许拿低分条目凑数，宁可整块不注入
    expect(memory.relevant).toHaveLength(0)
  })

  it('候选少于阈值时全量注入并全部算常驻', async () => {
    const ownerId = 'owner-inline-all'
    await createUser(ownerId)
    await memoryRepo.insertItem(db, {
      ownerId,
      scope: 'global',
      scopeId: ownerId,
      personaId: null,
      kind: 'profile',
      content: '用户是后端工程师',
      importance: 0.8,
      confidence: 0.7,
    })
    await memoryRepo.insertItem(db, {
      ownerId,
      scope: 'global',
      scopeId: ownerId,
      personaId: null,
      kind: 'preference',
      content: '用户喜欢手冲咖啡',
      importance: 0.6,
      confidence: 0.7,
    })

    const memory = await loadMemory(db, {
      ownerId,
      personaId: null,
      conversationId: 'c4',
      query: '想换个咖啡豆',
    })

    expect(memory.core.map((item) => item.content)).toEqual(['用户是后端工程师', '用户喜欢手冲咖啡'])
    expect(memory.relevant).toHaveLength(0)
  })
})

describe('记忆整理的输入量', () => {
  it('自然语言问句也能召回记忆，不必一字不差', async () => {
    const ownerId = 'owner-natural-recall'
    await seed(ownerId, 'p4', 'c5')

    // 整句里没有「羽毛球」这个词，只有「打球」：二元组召回才可能命中
    const memory = await loadMemory(db, {
      ownerId,
      personaId: 'p4',
      conversationId: 'c5',
      query: '这周三还去打球吗',
    })

    const all = [...memory.core, ...memory.relevant]
    expect(all.some((item) => item.content.includes('羽毛球'))).toBe(true)
  })

  it('只把相关的少量已有记忆交给模型整理', async () => {
    const ownerId = 'owner-consolidate'
    await createUser(ownerId)
    for (let i = 0; i < 30; i++) {
      await memoryRepo.insertItem(db, {
        ownerId,
        scope: 'persona',
        scopeId: 'p9',
        personaId: 'p9',
        kind: 'event',
        content: `第 ${i} 条无关记录：关于第 ${i} 件琐事`,
        importance: 0.5,
        confidence: 0.7,
      })
    }
    await memoryRepo.insertItem(db, {
      ownerId,
      scope: 'persona',
      scopeId: 'p9',
      personaId: 'p9',
      kind: 'event',
      content: '用户每周三晚上去打羽毛球',
      importance: 0.3,
      confidence: 0.7,
    })

    let captured: ChatMessage[] = []
    await consolidateMemory(db, {
      ownerId,
      personaId: 'p9',
      personaName: '小禾',
      conversationId: 'c9',
      transcript: '阿岚：这周三还去打球吗\n小禾：去啊，老地方',
      fromSeq: 1,
      toSeq: 2,
      writeSummary: false,
      chat: async (messages) => {
        captured = messages
        return '{"items":[]}'
      },
    })

    const userLine = captured.find((message) => message.role === 'user')!.content as string
    // 每行形如「id｜类型｜内容」，表头那行不算
    const existingLines = userLine.split('\n').filter((line) => /^[0-9A-Z]{26}｜/.test(line))
    expect(existingLines.length).toBeLessThanOrEqual(MEMORY_COMPACT.existingForConsolidation)
    expect(userLine).toContain('羽毛球')
  })
})
