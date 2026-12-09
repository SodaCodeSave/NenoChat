/**
 * 日常作息：AI 在一天里各自会去哪儿。
 *
 * 和排班的区别：排班决定「什么时候必须在店里」，作息决定「不去上班的时候在哪」。
 * 两者都是确定性推导，不调模型——镇上的人得自己会走动，否则地图上永远是几颗静止的圆点。
 *
 * 窗口一律当天内（start < end）：跨夜拆成两段，别在这里再引入一次跨夜判断。
 */

export interface RoutineSpot {
  id: string
  name: string
}

export interface RoutineWindow {
  locationId: string
  /** 0=周日 … 6=周六 */
  weekdays: number[]
  startMinute: number
  endMinute: number
  activity: string
  activityKind: string
  /** 时段重叠时数值大的先生效，再比窗口长度 */
  priority: number
}

export function isRoutineActive(window: RoutineWindow, weekday: number, minutes: number): boolean {
  return window.weekdays.includes(weekday) && minutes >= window.startMinute && minutes < window.endMinute
}

/**
 * 此刻生效的那条作息。
 * 重叠时先看优先级，再看窗口更长的那条（更「主」的安排压过临时安排），
 * 最后用开始时间兜底，保证同一时刻永远选出同一条。
 */
export function pickRoutine(
  windows: RoutineWindow[],
  weekday: number,
  minutes: number,
): RoutineWindow | null {
  let best: RoutineWindow | null = null
  for (const window of windows) {
    if (!isRoutineActive(window, weekday, minutes)) continue
    if (!best) {
      best = window
      continue
    }
    if (window.priority !== best.priority) {
      if (window.priority > best.priority) best = window
      continue
    }
    const longer = window.endMinute - window.startMinute - (best.endMinute - best.startMinute)
    if (longer > 0 || (longer === 0 && window.startMinute < best.startMinute)) best = window
  }
  return best
}

/** 稳定哈希：同一个角色每次生成的作息都必须是同一份，否则每次对齐都会搬家 */
function fnv1a(text: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash
}

const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6]

/** 一天里的固定节拍：几点在哪类地方待着，用时长比例决定，不按人名特判 */
const DAY_PLAN: Array<{ start: number; end: number; slot: number | 'home'; activity: string; kind: string }> = [
  { start: 0, end: 7 * 60, slot: 'home', activity: '在家休息', kind: 'resting' },
  { start: 7 * 60, end: 9 * 60, slot: 0, activity: '在街上走走', kind: 'walking' },
  { start: 9 * 60, end: 12 * 60, slot: 1, activity: '', kind: 'idle' },
  { start: 12 * 60, end: 14 * 60, slot: 2, activity: '', kind: 'idle' },
  { start: 14 * 60, end: 18 * 60, slot: 1, activity: '', kind: 'idle' },
  { start: 18 * 60, end: 20 * 60, slot: 0, activity: '在外面闲逛', kind: 'walking' },
  { start: 20 * 60, end: 22 * 60, slot: 'home', activity: '回家了', kind: 'resting' },
  { start: 22 * 60, end: 24 * 60, slot: 'home', activity: '在家休息', kind: 'resting' },
]

/**
 * 给一个角色排一份默认作息。
 * 公共地点的分配用 actorId 做种子，所以每个 AI 去的地方不一样，
 * 但同一个 AI 每次算出来都一致——地图刷新不会看到人瞬移。
 *
 * 没有公共地点可去时，至少给出「在家」这一条：位置非空，人才会出现在地图上。
 */
export function planDefaultRoutine(input: {
  actorId: string
  homeLocationId: string
  spots: RoutineSpot[]
  weekdays?: number[]
}): RoutineWindow[] {
  const days = input.weekdays && input.weekdays.length > 0 ? input.weekdays : ALL_DAYS
  const spots = input.spots
  const windows: RoutineWindow[] = []

  for (const block of DAY_PLAN) {
    if (block.slot === 'home') {
      windows.push({
        locationId: input.homeLocationId,
        weekdays: days,
        startMinute: block.start,
        endMinute: block.end,
        activity: block.activity,
        activityKind: block.kind,
        priority: 0,
      })
      continue
    }
    if (spots.length === 0) continue
    const spot = spots[fnv1a(`${input.actorId}:${block.slot}`) % spots.length]!
    windows.push({
      locationId: spot.id,
      weekdays: days,
      startMinute: block.start,
      endMinute: block.end,
      activity: block.activity || `在${spot.name}`,
      activityKind: block.kind,
      priority: 0,
    })
  }

  return windows
}
