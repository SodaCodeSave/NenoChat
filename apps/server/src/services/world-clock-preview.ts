import { isOpenAt, isShiftActive, parseWeekdays, worldClock } from '@nenochat/shared'
import { all, one, type DB } from '../db'
import type { WorldRow } from '../db/repo/world'
import { err } from '../util/errors'
import { gameNow } from './world-clock'
import { nextWorldClockOccurrence } from './world-clock-math'

type Business = { name: string; open_minute: number; close_minute: number }
type Shift = { name: string; business_name: string; weekdays: string; start_minute: number; end_minute: number }

/** Read configuration only: this must never reconcile shifts or mutate the world. */
export async function previewWorldClock(db: DB, worldId: string, ownerId: string, hhmm: string) {
  const world = await one<WorldRow>(db, 'SELECT * FROM worlds WHERE id = ? AND owner_id = ?', [worldId, ownerId])
  if (!world) throw err.notFound('世界不存在')
  if (world.clock_mode !== 'virtual') throw err.conflict('请先切换到虚拟时间')
  const start = gameNow(world)
  const target = nextWorldClockOccurrence(world.tz, start, hhmm)
  const [businesses, shifts] = await Promise.all([
    all<Business>(db, 'SELECT name, open_minute, close_minute FROM world_businesses WHERE world_id = ? ORDER BY name, id', [worldId]),
    all<Shift>(db, `SELECT a.name, b.name AS business_name, s.weekdays, s.start_minute, s.end_minute
      FROM world_shifts s JOIN world_actors a ON a.id = s.actor_id JOIN world_businesses b ON b.id = s.business_id
      WHERE s.world_id = ? AND s.active = 1 ORDER BY a.name, b.name, s.id`, [worldId]),
  ])
  const shiftWindows = shifts.map((s) => ({ weekdays: parseWeekdays(s.weekdays), startMinute: s.start_minute, endMinute: s.end_minute }))
  const stateAt = (ts: number) => {
    const c = worldClock(world.tz, ts)
    return { c, businesses: businesses.map((b) => isOpenAt(b.open_minute, b.close_minute, c.minutes)),
      shifts: shiftWindows.map((s) => isShiftActive(s, c.weekday, c.minutes)) }
  }
  let previous = stateAt(start)
  const changes: string[] = []
  // Scan actual instants, so skipped and repeated local minutes follow the jump's DST semantics.
  for (let ts = Math.floor(start / 60000) * 60000 + 60000; ts <= target; ts += 60000) {
    const current = stateAt(ts)
    const at = `${current.c.dayKey} ${current.c.hhmm}`
    businesses.forEach((b, i) => { if (previous.businesses[i] !== current.businesses[i]) changes.push(`${at} ${b.name}${current.businesses[i] ? '开门' : '关门'}`) })
    shifts.forEach((s, i) => { if (previous.shifts[i] !== current.shifts[i]) changes.push(`${at} 排班预定：${s.name}在${s.business_name}${current.shifts[i] ? '开始' : '结束'}班次`) })
    previous = current
  }
  const end = worldClock(world.tz, target)
  return { target: { timestamp: target, dayKey: end.dayKey, hhmm: end.hhmm, tz: world.tz }, changes: changes.slice(0, 12), omitted: Math.max(0, changes.length - 12) }
}
