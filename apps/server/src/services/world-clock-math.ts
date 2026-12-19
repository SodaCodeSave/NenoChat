import { worldClock } from '@nenochat/shared'

const MINUTE_MS = 60_000
const SEARCH_LIMIT_MINUTES = 3 * 24 * 60

function numericDayKey(dayKey: string): number {
  return Number(dayKey.replaceAll('-', ''))
}

function followingDayKey(dayKey: string): number {
  const [year, month, day] = dayKey.split('-').map(Number) as [number, number, number]
  const utc = new Date(0)
  // 使用当地日历的下一天，而不是给时间戳加 24 小时；夏令时的一天不总是 24 小时。
  utc.setUTCFullYear(year, month - 1, day + 1)
  return utc.getUTCFullYear() * 10000 + (utc.getUTCMonth() + 1) * 100 + utc.getUTCDate()
}

/**
 * 跳到世界当前时区的钟点：较早的钟点算明天，同一分钟不跳。
 * 以实际时间顺序查找：回拨重复时取第一个未来匹配，春季缺失时取之后首个有效分钟。
 */
export function nextWorldClockOccurrence(tz: string, worldNow: number, hhmm: string): number {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(hhmm) || !Number.isFinite(new Date(worldNow).getTime())) {
    throw new RangeError('无效的世界时间')
  }
  const targetMinute = Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3))
  const current = worldClock(tz, worldNow)
  if (targetMinute === current.minutes) return worldNow

  const targetDay = targetMinute < current.minutes
    ? followingDayKey(current.dayKey)
    : numericDayKey(current.dayKey)
  const minuteFloor = Math.floor(worldNow / MINUTE_MS) * MINUTE_MS
  let firstAfter: number | undefined
  // 只在用户主动跳时才扫描；有限上界也涵盖 IANA 时区跳过整个本地日期的情况。
  for (let minute = 1; minute <= SEARCH_LIMIT_MINUTES; minute++) {
    const instant = minuteFloor + minute * MINUTE_MS
    const clock = worldClock(tz, instant)
    const day = numericDayKey(clock.dayKey)
    if (day < targetDay) continue
    if (day > targetDay) return firstAfter ?? instant
    if (clock.minutes === targetMinute) return instant
    if (clock.minutes > targetMinute && firstAfter === undefined) firstAfter = instant
  }
  if (firstAfter !== undefined) return firstAfter
  throw new RangeError('无法找到下一个世界时间')
}
