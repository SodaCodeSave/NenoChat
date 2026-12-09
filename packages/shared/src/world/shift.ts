import { minuteToHm } from './time'

/**
 * 排班窗口：按周重复的一段时间。
 * 起止都是 World 时区当天的分钟数，首版只支持当天内（start < end）。
 */

export interface ShiftWindow {
  /** 0=周日 … 6=周六 */
  weekdays: number[]
  startMinute: number
  endMinute: number
}

const WEEKDAY_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

/** 解析 '1,2,3,4,5' 这种存储形式，非法值直接丢弃 */
export function parseWeekdays(raw: string): number[] {
  const set = new Set<number>()
  for (const part of raw.split(',')) {
    const text = part.trim()
    // 空串会被 Number 转成 0，必须挡掉，否则 '3,1,' 会多出一个周日
    if (!text) continue
    const value = Number(text)
    if (Number.isInteger(value) && value >= 0 && value <= 6) set.add(value)
  }
  return [...set].sort((a, b) => a - b)
}

export function formatWeekdays(days: number[]): string {
  return [...new Set(days)]
    .filter((day) => Number.isInteger(day) && day >= 0 && day <= 6)
    .sort((a, b) => a - b)
    .join(',')
}

/** 窗口是否有效：至少一天、起止在同一天内且非零长度 */
export function isValidShiftWindow(window: ShiftWindow): boolean {
  return (
    window.weekdays.length > 0 &&
    window.startMinute >= 0 &&
    window.endMinute <= 1440 &&
    window.startMinute < window.endMinute
  )
}

export function isShiftActive(window: ShiftWindow, weekday: number, minutes: number): boolean {
  return window.weekdays.includes(weekday) && minutes >= window.startMinute && minutes < window.endMinute
}

/** 当班进度：已过多久、还剩多久 */
export function shiftProgress(
  window: ShiftWindow,
  weekday: number,
  minutes: number,
): { elapsed: number; remain: number } | null {
  if (!isShiftActive(window, weekday, minutes)) return null
  return { elapsed: minutes - window.startMinute, remain: window.endMinute - minutes }
}

/** 一天内能拿到的最多工资分钟数，用于封账时裁掉超时部分 */
export function clampToWindow(window: ShiftWindow, minutes: number): number {
  return Math.min(Math.max(minutes, window.startMinute), window.endMinute)
}

function weekdayRange(days: number[]): string {
  if (days.length === 0) return '无'
  const sorted = [...days].sort((a, b) => a - b)
  // 连续段合并成「周一至周五」，其余逐个列
  const ranges: string[] = []
  let start = sorted[0]!
  let prev = start
  const flush = (): void => {
    if (prev - start >= 1) ranges.push(WEEKDAY_LABELS[start] + (prev > start ? `至${WEEKDAY_LABELS[prev]}` : ''))
    else ranges.push(WEEKDAY_LABELS[start]!)
  }
  for (const day of sorted.slice(1)) {
    if (day === prev + 1) {
      prev = day
      continue
    }
    flush()
    start = day
    prev = day
  }
  flush()
  return ranges.join('、')
}

/** 「周一至周五 09:00-13:00」 */
export function renderShift(window: ShiftWindow): string {
  return `${weekdayRange(window.weekdays)} ${minuteToHm(window.startMinute)}-${minuteToHm(window.endMinute)}`
}

/** 按在岗分钟折算工资，四舍五入到整数 */
export function wageFor(hourlyWage: number, minutes: number): number {
  if (minutes <= 0) return 0
  return Math.round((hourlyWage * minutes) / 60)
}
