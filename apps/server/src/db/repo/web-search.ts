import { one, run, type Executor } from '../index'
import { now } from '../../util/clock'

export interface WebSearchRow {
  owner_id: string
  provider: string
  enabled: number
  config: string
  secret_enc: string | null
  last_test_at: number | null
  last_test_ok: number | null
  last_test_message: string | null
  created_at: number
  updated_at: number
}

export async function getWebSearch(db: Executor, ownerId: string): Promise<WebSearchRow | undefined> {
  return one<WebSearchRow>(db, 'SELECT * FROM web_search_settings WHERE owner_id = ?', [ownerId])
}

export interface UpsertWebSearchInput {
  ownerId: string
  provider: string
  enabled: boolean
  config: string
  secretEnc: string | null
}

/** 每个用户一行；不存在则插入，存在则整行替换配置与凭据 */
export async function upsertWebSearch(db: Executor, input: UpsertWebSearchInput): Promise<WebSearchRow> {
  const ts = now()
  const row = await one<WebSearchRow>(
    db,
    `INSERT INTO web_search_settings
       (owner_id, provider, enabled, config, secret_enc,
        last_test_at, last_test_ok, last_test_message, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?)
     ON CONFLICT (owner_id) DO UPDATE SET
       provider = EXCLUDED.provider,
       enabled = EXCLUDED.enabled,
       config = EXCLUDED.config,
       secret_enc = EXCLUDED.secret_enc,
       last_test_at = NULL,
       last_test_ok = NULL,
       last_test_message = NULL,
       updated_at = EXCLUDED.updated_at
     RETURNING *`,
    [input.ownerId, input.provider, input.enabled ? 1 : 0, input.config, input.secretEnc, ts, ts],
  )
  if (!row) throw new Error('保存网络搜索设置后回读失败')
  return row
}

export async function saveWebSearchTestResult(
  db: Executor,
  ownerId: string,
  result: { ok: boolean; message: string },
): Promise<void> {
  await run(
    db,
    `UPDATE web_search_settings
     SET last_test_at = ?, last_test_ok = ?, last_test_message = ?, updated_at = ?
     WHERE owner_id = ?`,
    [now(), result.ok ? 1 : 0, result.message.slice(0, 200), now(), ownerId],
  )
}
