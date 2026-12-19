import { worldClock, type WorldClockRate, type WorldClockSnapshot } from '@nenochat/shared'
import { one, type DB } from '../db'
import type { WorldRow } from '../db/repo/world'
import { withTx } from '../db/tx'
import { now } from '../util/clock'
import { err } from '../util/errors'
import { nextWorldClockOccurrence } from './world-clock-math'

export type WorldClockSource = Pick<WorldRow, 'tz' | 'clock_mode' | 'clock_rate' | 'clock_anchor_real' | 'clock_anchor_virtual'>

export function gameNow(world: WorldClockSource, realNow = now()): number {
  if (world.clock_mode !== 'virtual' || world.clock_anchor_real == null || world.clock_anchor_virtual == null) return realNow
  return world.clock_anchor_virtual + Math.floor(Math.max(0, realNow - world.clock_anchor_real) * world.clock_rate)
}

/** 身体需求按流速推进，但跳过钟点不是角色实际度过的时间。 */
export function needsNow(world: WorldRow, realNow = now()): number {
  if (world.clock_anchor_elapsed == null || world.clock_anchor_real == null) return realNow
  const rate = world.clock_mode === 'virtual' ? world.clock_rate : 1
  return world.clock_anchor_elapsed + Math.floor(Math.max(0, realNow - world.clock_anchor_real) * rate)
}

export function clockOf(world: WorldRow, realNow = now()) {
  return worldClock(world.tz, gameNow(world, realNow))
}

export function snapshotWorldClock(world: WorldClockSource, realNow = now()): WorldClockSnapshot {
  const worldNow = gameNow(world, realNow)
  const { dayKey, hhmm } = worldClock(world.tz, worldNow)
  return {
    mode: world.clock_mode,
    rate: world.clock_mode === 'virtual' ? world.clock_rate : 1,
    serverNow: realNow, worldNow, tz: world.tz, dayKey, hhmm,
  }
}

export async function readOwnedClock(db: DB, worldId: string, ownerId: string): Promise<WorldClockSnapshot> {
  const world = await one<WorldRow>(db, 'SELECT * FROM worlds WHERE id = ? AND owner_id = ?', [worldId, ownerId])
  if (!world) throw err.notFound('世界不存在')
  return snapshotWorldClock(world)
}

/** Coordinate payroll reads with changes to the clock without serializing separate actors. */
export async function lockWorldClock(tx: DB, worldId: string, exclusive = false): Promise<void> {
  if (exclusive) await one(tx, 'SELECT pg_advisory_xact_lock(91489, hashtext(?))', [worldId])
  else await one(tx, 'SELECT pg_advisory_xact_lock_shared(91489, hashtext(?))', [worldId])
}

type ClockChange = { mode?: WorldRow['clock_mode']; rate?: WorldClockRate; hhmm?: string }

/** Serialize config changes; anchor a new rate to the current world instant, never to an old client snapshot. */
export function updateOwnedClock(db: DB, worldId: string, ownerId: string, change: ClockChange): Promise<WorldClockSnapshot> {
  return withTx(db, async (tx) => {
    await lockWorldClock(tx, worldId, true)
    const world = await one<WorldRow>(tx, 'SELECT * FROM worlds WHERE id = ? AND owner_id = ? FOR UPDATE', [worldId, ownerId])
    if (!world) throw err.notFound('世界不存在')
    const ts = now()
    const before = snapshotWorldClock(world, ts)
    const mode = change.mode ?? before.mode
    if (mode === 'real' && (change.hhmm !== undefined || (change.rate !== undefined && change.rate !== 1))) {
      throw err.conflict('请先切换到虚拟时间')
    }
    const rate = mode === 'virtual' ? change.rate ?? before.rate : 1
    const target = change.hhmm === undefined ? before.worldNow : nextWorldClockOccurrence(world.tz, before.worldNow, change.hhmm)
    if (mode === before.mode && rate === before.rate && target === before.worldNow) return before
    const updated = await one<WorldRow>(tx, `
      UPDATE worlds SET clock_mode = ?, clock_rate = ?, clock_anchor_real = ?, clock_anchor_virtual = ?, clock_anchor_elapsed = ?,
                        clock_mode_changed_at = ?, clock_jump_version = clock_jump_version + ?, updated_at = ?
      WHERE id = ? RETURNING *
    `, [mode, rate, ts, mode === 'virtual' ? target : null, needsNow(world, ts),
      mode !== before.mode ? ts : world.clock_mode_changed_at, change.hhmm !== undefined && target !== before.worldNow ? 1 : 0, ts, worldId])
    if (!updated) throw err.notFound('世界不存在')
    return snapshotWorldClock(updated, ts)
  })
}
