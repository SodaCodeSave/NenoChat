import { readdir, readFile } from 'node:fs/promises'
import { Pool } from 'pg'
import { expect, it } from 'vitest'
import { runMigrations } from '../src/db/migrate'
import { withTx } from '../src/db/tx'
import { testDatabaseUrl } from './helpers/pg'

it('从 0099 升级保留世界、角色、余额、库存与计划，可安全再次启动', async () => {
  const db = new Pool({ connectionString: testDatabaseUrl(import.meta.url) })
  const migrationDir = new URL('../src/db/migrations/', import.meta.url)
  try {
    await db.query('CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, applied_at BIGINT NOT NULL)')
    const baseline = (await readdir(migrationDir)).filter((name) => /^00\d\d_.+\.sql$/.test(name)).sort()
    expect(baseline.at(-1)).toMatch(/^0099_/)
    for (const file of baseline) {
      const sql = await readFile(new URL(file, migrationDir), 'utf8')
      await withTx(db, async (tx) => {
        await tx.query(sql)
        await tx.query('INSERT INTO schema_migrations VALUES ($1, 1)', [file.slice(0, -4)])
      })
    }
    await db.query(`
      INSERT INTO users (id, username, display_name, password_hash, created_at, updated_at)
      VALUES ('fixture-user', 'fixture_user', '旧玩家', 'synthetic', 1, 1);
      INSERT INTO worlds (id, owner_id, name, template_id, created_at, updated_at)
      VALUES ('fixture-world', 'fixture-user', '旧世界', 'fixture', 1, 1);
      INSERT INTO world_actors (id, world_id, owner_id, kind, name, user_id, created_at, updated_at)
      VALUES ('fixture-actor', 'fixture-world', 'fixture-user', 'user', '旧玩家', 'fixture-user', 1, 1);
      INSERT INTO world_wallets (actor_id, world_id, balance, updated_at)
      VALUES ('fixture-actor', 'fixture-world', 123, 1);
      INSERT INTO world_inventory (actor_id, item_key, name, quantity, updated_at)
      VALUES ('fixture-actor', 'tea', '旧茶', 4, 1);
      INSERT INTO world_appointments (id, owner_id, world_id, title, target_at, tz, status, created_at)
      VALUES ('fixture-plan', 'fixture-user', 'fixture-world', '旧计划', 1000000, 'Asia/Shanghai', 'confirmed', 1);
    `)
    await runMigrations(db)
    await runMigrations(db)
    const preserved = await db.query(`
      SELECT w.name AS world, a.name AS actor, p.balance, i.quantity, s.title, s.status, s.completed_at, w.definition_revision
      FROM worlds w
      JOIN world_actors a ON a.world_id=w.id
      JOIN world_wallets p ON p.actor_id=a.id
      JOIN world_inventory i ON i.actor_id=a.id
      JOIN world_appointments s ON s.world_id=w.id
      WHERE w.id='fixture-world'
    `)
    expect(preserved.rows).toEqual([{
      world: '旧世界', actor: '旧玩家', balance: 123, quantity: 4, title: '旧计划', status: 'confirmed',
      definition_revision: 0, completed_at: null,
    }])
    expect((await db.query("SELECT to_regclass('world_gift_notes') AS gift, to_regclass('world_relationship_agreements') AS agreements")).rows)
      .toEqual([{ gift: 'world_gift_notes', agreements: 'world_relationship_agreements' }])
  } finally {
    await db.end()
  }
})
