/**
 * World 时间：服务端决定权威 UTC 时间戳，这里只做时区换算。
 * 时间不落库、不靠客户端计时器，任何时刻都可以用时间戳重新推导出来。
 */

export interface WorldClock {
  /** 现实时间戳（UTC 毫秒），世界时间与它一一对应 */
  ts: number
  /** World 时区下的日期键 YYYY-MM-DD */
  dayKey: string
  /** 当天已过分钟数 0..1439 */
  minutes: number
  /** HH:MM */
  hhmm: string
  /** 0=周日 … 6=周六 */
  weekday: number
  /** 周几（中文） */
  weekdayName: string
  /** 「2026-12-09 周三 17:30」 */
  label: string
}

const WEEKDAY_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const WEEKDAY_ZH = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

const formatterCache = new Map<string, Intl.DateTimeFormat>()

function formatterOf(tz: string): Intl.DateTimeFormat {
  const cached = formatterCache.get(tz)
  if (cached) return cached

  const options: Intl.DateTimeFormatOptions = {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
    hourCycle: 'h23',
  }

  let formatter: Intl.DateTimeFormat
  try {
    formatter = new Intl.DateTimeFormat('en-US', { ...options, timeZone: tz })
  } catch {
    // 时区名写错时退回 UTC：宁可差几小时，也不要让整条链路抛错
    formatter = new Intl.DateTimeFormat('en-US', { ...options, timeZone: 'UTC' })
  }
  formatterCache.set(tz, formatter)
  return formatter
}

/** 校验时区名是否被运行时接受 */
export function isValidTimeZone(tz: string): boolean {
  if (!tz.trim()) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return true
  } catch {
    return false
  }
}

function pad(value: number): string {
  return value < 10 ? `0${value}` : String(value)
}

/** 把时间戳换算成某个 World 时区下的墙上时间 */
export function worldClock(tz: string, ts: number = Date.now()): WorldClock {
  const parts = formatterOf(tz).formatToParts(new Date(ts))
  const pick = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? ''

  const year = Number(pick('year'))
  const month = Number(pick('month'))
  const day = Number(pick('day'))
  // h23 仍可能在部分运行时给出 24，归一化成 0
  const hour = Number(pick('hour')) % 24
  const minute = Number(pick('minute'))
  const weekdayIndex = WEEKDAY_EN.indexOf(pick('weekday'))

  const dayKey = `${year}-${pad(month)}-${pad(day)}`
  const hhmm = `${pad(hour)}:${pad(minute)}`
  const weekday = weekdayIndex < 0 ? 0 : weekdayIndex

  return {
    ts,
    dayKey,
    minutes: hour * 60 + minute,
    hhmm,
    weekday,
    weekdayName: WEEKDAY_ZH[weekday]!,
    label: `${dayKey} ${WEEKDAY_ZH[weekday]} ${hhmm}`,
  }
}

/** 分钟数 → HH:MM */
export function minuteToHm(minutes: number): string {
  const safe = ((Math.round(minutes) % 1440) + 1440) % 1440
  return `${pad(Math.floor(safe / 60))}:${pad(safe % 60)}`
}

/**
 * 营业区间判断。close < open 表示跨夜（如 22:00-02:00）；
 * close === open 视为不打烊。
 */
export function isOpenAt(openMinute: number, closeMinute: number, minutes: number): boolean {
  if (openMinute === closeMinute) return true
  if (openMinute < closeMinute) return minutes >= openMinute && minutes < closeMinute
  return minutes >= openMinute || minutes < closeMinute
}

/** 一句话描述营业时间，如「08:00-22:00」 */
export function renderOpenHours(openMinute: number, closeMinute: number): string {
  return `${minuteToHm(openMinute)}-${minuteToHm(closeMinute)}`
}

/** Per-town clock controls; gameplay rates may also pause the world. */
export const WORLD_CLOCK_RATES = [0, 0.25, 0.5, 1, 2, 4, 8, 16] as const
export type WorldClockRate = typeof WORLD_CLOCK_RATES[number]

export interface WorldClockSnapshot {
  mode: 'real' | 'virtual'
  rate: WorldClockRate
  serverNow: number
  worldNow: number
  tz: string
  dayKey: string
  hhmm: string
}
