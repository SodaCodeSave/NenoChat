import { testDatabaseUrl } from './helpers/pg'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getDb, run, one, type DB } from '../src/db'
import { runMigrations } from '../src/db/migrate'
import {
  extractImagePrompt,
  generationDebug,
  insertToolCall,
} from '../src/db/repo/debug'
import {
  createGeneration,
  finishGeneration,
  markGenerationFirstToken,
} from '../src/db/repo/ai'
import { insertUsage } from '../src/db/repo/debug'
import { toolErrorText } from '../src/services/ai-service'

const dataDir = mkdtempSync(path.join(tmpdir(), 'nenochat-gendebug-'))
process.env.NODE_ENV = 'test'
process.env.DATA_DIR = dataDir
process.env.DATABASE_URL = testDatabaseUrl(import.meta.url)
process.env.LOG_LEVEL = 'fatal'
process.env.JWT_SECRET = 'test-jwt-secret-at-least-16-chars'
process.env.SECRET_KEY = 'test-aes-secret-at-least-16-chars'

let db: DB
const OWNER = 'user-gendebug'
const OTHER = 'user-other'
const PROFILE_ID = 'provider-gendebug'
const PERSONA_ID = 'persona-gendebug'
const CONV_ID = 'conv-gendebug'

async function seed(): Promise<void> {
  const ts = Date.now()
  for (const id of [OWNER, OTHER]) {
    await run(
      db,
      `INSERT INTO users (id, username, display_name, password_hash, created_at, updated_at)
       VALUES (?, ?, ?, 'x', ?, ?)`,
      [id, id, id, ts, ts],
    )
  }
  await run(
    db,
    `INSERT INTO ai_providers (id, owner_id, name, base_url, model, created_at, updated_at)
     VALUES (?, ?, ?, 'https://example.test', 'gpt-x', ?, ?)`,
    [PROFILE_ID, OWNER, '测试服务商', ts, ts],
  )
  await run(
    db,
    `INSERT INTO ai_personas (id, owner_id, name, system_prompt, created_at, updated_at)
     VALUES (?, ?, ?, 'hi', ?, ?)`,
    [PERSONA_ID, OWNER, '小禾', ts, ts],
  )
  await run(
    db,
    `INSERT INTO conversations (id, type, ai_owner_user_id, created_at, updated_at)
     VALUES (?, 'ai', ?, ?, ?)`,
    [CONV_ID, OWNER, ts, ts],
  )
}

beforeAll(async () => {
  await runMigrations(getDb())
  db = getDb()
  await seed()
})

afterAll(() => {
  rmSync(dataDir, { recursive: true, force: true })
})

describe('toolErrorText', () => {
  it('识别工具以文本返回的错误，不误判正常输出', () => {
    expect(toolErrorText('图像生成失败：上游 500：服务异常')).toBe('图像生成失败：上游 500：服务异常')
    expect(toolErrorText('没有找到名为「x」的技能')).toContain('没有找到')
    expect(toolErrorText('Error: connection reset')).toBe('Error: connection reset')
    expect(toolErrorText('  图片已生成并发送到对话里。\n')).toBeNull()
    expect(toolErrorText('   ')).toBeNull()
  })
})

describe('generationDebug', () => {
  it('按轮聚合用量、耗时、首字延迟与模型名', async () => {
    const gid = await createGeneration(db, {
      conversationId: CONV_ID,
      userId: OWNER,
      userMessageId: null,
      providerId: PROFILE_ID,
      personaId: PERSONA_ID,
      runLocation: 'server',
      model: 'gpt-x',
    })
    await markGenerationFirstToken(db, gid)
    const row = await one<{ first_token_at: number; started_at: number }>(
      db,
      'SELECT first_token_at, started_at FROM ai_generations WHERE id = ?',
      [gid],
    )
    await run(db, 'UPDATE ai_generations SET finished_at = ? WHERE id = ?', [
      row!.started_at + 4000,
      gid,
    ])
    await insertUsage(db, {
      ownerId: OWNER,
      conversationId: CONV_ID,
      personaId: PERSONA_ID,
      providerId: PROFILE_ID,
      kind: 'chat',
      refId: gid,
      model: 'gpt-x',
      promptTokens: 1000,
      completionTokens: 200,
      cachedTokens: 500,
    })

    const debug = await generationDebug(db, OWNER, gid)
    expect(debug).not.toBeNull()
    expect(debug!.status).toBe('streaming') // finishGeneration 未调，仍是初始态
    expect(debug!.model).toBe('gpt-x')
    expect(debug!.providerName).toBe('测试服务商')
    expect(debug!.personaName).toBe('小禾')
    expect(debug!.calls).toBe(1)
    expect(debug!.promptTokens).toBe(1000)
    expect(debug!.hitRate).toBe(0.5)
    expect(debug!.elapsedMs).toBe(4000)
    expect(debug!.firstTokenMs).toBe(row!.first_token_at - row!.started_at)
  })

  it('工具调用与生图提示词按轮记录，越权返回 null', async () => {
    const gid = await createGeneration(db, {
      conversationId: CONV_ID,
      userId: OWNER,
      userMessageId: null,
      providerId: PROFILE_ID,
      personaId: PERSONA_ID,
      runLocation: 'server',
      model: 'gpt-x',
    })
    await insertToolCall(db, {
      generationId: gid,
      ownerId: OWNER,
      name: 'generate_image',
      args: JSON.stringify({ prompt: '一只猫' }),
      status: 'done',
    })
    await insertToolCall(db, {
      generationId: gid,
      ownerId: OWNER,
      name: 'web_search',
      args: JSON.stringify({ q: '天气' }),
      status: 'error',
      detail: '上游 429：请求过于频繁\n请稍后重试',
    })
    await finishGeneration(db, gid, { status: 'done', messageIds: [] })

    const debug = await generationDebug(db, OWNER, gid)
    expect(debug!.status).toBe('done')
    expect(debug!.toolCalls).toHaveLength(2)
    expect(debug!.toolCalls[1]!.status).toBe('error')
    expect(debug!.toolCalls[1]!.detail).toBe('上游 429：请求过于频繁\n请稍后重试')
    expect(debug!.imagePrompts).toEqual(['一只猫'])
    expect(await generationDebug(db, OTHER, gid)).toBeNull()
  })

  it('超长提示词被截断后仍能取回，脏参数返回 null', () => {
    const long = `一只坐在窗边的${'橘猫'.repeat(3000)}`
    const truncated = `${JSON.stringify({ prompt: long }).slice(0, 4000)}…`
    const recovered = extractImagePrompt(truncated)
    expect(recovered).not.toBeNull()
    expect(recovered!.length).toBeGreaterThan(3900)
    expect(long.startsWith(recovered!)).toBe(true)

    expect(extractImagePrompt(JSON.stringify({ prompt: '  一只狗  ' }))).toBe('一只狗')
    expect(extractImagePrompt(JSON.stringify({ q: '天气' }))).toBeNull()
    expect(extractImagePrompt('not json')).toBeNull()
  })
})
