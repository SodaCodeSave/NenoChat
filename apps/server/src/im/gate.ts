import { one, run, type DB } from '../db'
import { withTx } from '../db/tx'

export async function imGate(db: DB, lock: 'share' | 'update' | 'none' = 'none') {
  const row = await one<{ value: string; updated_at: number }>(db,
    "SELECT value, updated_at FROM server_settings WHERE key = 'im_enabled'"
      + (lock === 'share' ? ' FOR SHARE' : lock === 'update' ? ' FOR UPDATE' : ''))
  return { enabled: row?.value === 'true', revision: row?.updated_at ?? 0 }
}

export async function setImEnabled(db: DB, enabled: boolean): Promise<void> {
  await withTx(db, async (tx) => {
    await run(tx, `INSERT INTO server_settings (key, value, updated_at) VALUES ('im_enabled', 'false', 0)
      ON CONFLICT (key) DO NOTHING`)
    const gate = await imGate(tx, 'update')
    if (gate.enabled === enabled) return
    await run(tx, "UPDATE server_settings SET value = ?, updated_at = ? WHERE key = 'im_enabled'",
      [JSON.stringify(enabled), Math.max(Date.now(), gate.revision + 1)])
    // Keep each owner's enable preference. Fence off work admitted under the old gate.
    await run(tx, `
      UPDATE im_connections SET revision = revision + 1, status = ?,
        pairing_hash = NULL, pairing_expected_id = NULL, pairing_expires_at = NULL
      WHERE enabled`, [enabled ? 'waiting' : 'disabled'])
  })
}
