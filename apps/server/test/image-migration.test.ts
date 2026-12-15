import { testDatabaseUrl } from './helpers/pg'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getDb, run, type DB } from '../src/db'
import { runMigrations } from '../src/db/migrate'
import { writeImageSettings } from '../src/db/repo/image-generation'

const dataDir = mkdtempSync(path.join(tmpdir(), 'nenochat-image-migration-'))
process.env.NODE_ENV = 'test'
process.env.DATA_DIR = dataDir
process.env.DATABASE_URL = testDatabaseUrl(import.meta.url)
process.env.LOG_LEVEL = 'fatal'
process.env.JWT_SECRET = 'test-jwt-secret-at-least-16-chars'
process.env.SECRET_KEY = 'test-aes-secret-at-least-16-chars'

let db: DB
const OWNER = 'user-image-migration'

beforeAll(async () => {
  await runMigrations(getDb())
  db = getDb()
  const ts = Date.now()
  await run(
    db,
    `INSERT INTO users (id, username, display_name, password_hash, created_at, updated_at)
     VALUES (?, ?, ?, 'x', ?, ?)`,
    [OWNER, OWNER, OWNER, ts, ts],
  )
})

afterAll(() => {
  rmSync(dataDir, { recursive: true, force: true })
})

describe('图像设置迁移', () => {
  it('0069 已记录但列缺失时，后续迁移补齐触发方式字段', async () => {
    await run(
      db,
      'ALTER TABLE ai_image_settings DROP COLUMN IF EXISTS trigger_mode, DROP COLUMN IF EXISTS keywords, DROP COLUMN IF EXISTS keyword_always',
    )
    await run(db, "DELETE FROM schema_migrations WHERE version = '0072_image_trigger_mode'")

    await runMigrations(db)

    const { rows } = await db.query<{ column_name: string }>(
      "SELECT column_name FROM information_schema.columns WHERE table_name = 'ai_image_settings'",
    )
    const columns = rows.map((row) => row.column_name)
    expect(columns).toContain('trigger_mode')
    expect(columns).toContain('keywords')
    expect(columns).toContain('keyword_always')

    const saved = await writeImageSettings(db, {
      userId: OWNER,
      preset: 'openai',
      providerId: null,
      baseUrl: '',
      apiKeyEnc: null,
      model: 'gpt-image-2.6-sunburst',
      size: '1024x1024',
      quality: 'medium',
      enabled: true,
      appearanceEnabled: false,
      appearanceDefault: 'exclude',
      triggerMode: 'keyword',
      keywords: ['画图'],
      keywordAlways: false,
    })
    expect(saved.trigger_mode).toBe('keyword')
    expect(saved.keywords).toBe('["画图"]')
  })

  it('0077 把存量生图设置里的旧模型名刷新为新版', async () => {
    await run(db, "UPDATE ai_image_settings SET model = 'gpt-image-1' WHERE user_id = ?", [OWNER])
    await run(db, "DELETE FROM schema_migrations WHERE version = '0077_image_model_refresh'")

    await runMigrations(db)

    const { rows } = await db.query<{ model: string }>(
      'SELECT model FROM ai_image_settings WHERE user_id = $1',
      [OWNER],
    )
    expect(rows[0]?.model).toBe('gpt-image-2.6-sunburst')
  })
})
