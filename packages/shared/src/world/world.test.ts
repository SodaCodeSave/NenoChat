import { describe, expect, it } from 'vitest'
import { isOpenAt, isValidTimeZone, minuteToHm, renderOpenHours, worldClock } from './time'
import { renderWorldContext } from './context'
import { buildProactivePrompt } from '../ai/prompt'
import {
  clampToWindow,
  formatWeekdays,
  isShiftActive,
  isValidShiftWindow,
  parseWeekdays,
  renderShift,
  shiftProgress,
  wageFor,
} from './shift'
import type { WorldClock } from './time'

const SHANGHAI = 'Asia/Shanghai'
const NEW_YORK = 'America/New_York'

describe('worldClock', () => {
  it('按 World 时区换算日期与钟点', () => {
    // 2026-12-09T09:30:00Z = 上海 17:30
    const ts = Date.UTC(2026, 11, 9, 9, 30)
    const clock = worldClock(SHANGHAI, ts)
    expect(clock.dayKey).toBe('2026-12-09')
    expect(clock.hhmm).toBe('17:30')
    expect(clock.minutes).toBe(17 * 60 + 30)
    expect(clock.weekdayName).toBe('周三')
    expect(clock.label).toBe('2026-12-09 周三 17:30')
  })

  it('跨时区同刻不同日', () => {
    const ts = Date.UTC(2026, 11, 9, 2, 0)
    expect(worldClock(SHANGHAI, ts).dayKey).toBe('2026-12-09')
    // 纽约比上海晚 13 小时，同一刻还在 12-08
    expect(worldClock(NEW_YORK, ts).dayKey).toBe('2026-12-08')
  })

  it('零点归一到 00 点而不是 24 点', () => {
    const ts = Date.UTC(2026, 11, 8, 16, 0)
    const clock = worldClock(SHANGHAI, ts)
    expect(clock.minutes).toBe(0)
    expect(clock.hhmm).toBe('00:00')
  })

  it('非法时区退回 UTC 而不是抛错', () => {
    const ts = Date.UTC(2026, 11, 9, 9, 30)
    expect(() => worldClock('Mars/Olympus', ts)).not.toThrow()
    expect(worldClock('Mars/Olympus', ts).hhmm).toBe('09:30')
    expect(isValidTimeZone('Mars/Olympus')).toBe(false)
    expect(isValidTimeZone(SHANGHAI)).toBe(true)
  })
})

describe('营业时间', () => {
  it('普通区间左闭右开', () => {
    expect(isOpenAt(480, 1320, 479)).toBe(false)
    expect(isOpenAt(480, 1320, 480)).toBe(true)
    expect(isOpenAt(480, 1320, 1319)).toBe(true)
    expect(isOpenAt(480, 1320, 1320)).toBe(false)
  })

  it('跨夜区间', () => {
    expect(isOpenAt(1320, 120, 1400)).toBe(true)
    expect(isOpenAt(1320, 120, 60)).toBe(true)
    expect(isOpenAt(1320, 120, 600)).toBe(false)
  })

  it('开闭相同视为不打烊', () => {
    expect(isOpenAt(0, 0, 321)).toBe(true)
  })

  it('渲染营业时间', () => {
    expect(renderOpenHours(480, 1320)).toBe('08:00-22:00')
    expect(minuteToHm(0)).toBe('00:00')
    expect(minuteToHm(1440)).toBe('00:00')
    expect(minuteToHm(-30)).toBe('23:30')
  })
})

function clock(): WorldClock {
  return worldClock(SHANGHAI, Date.UTC(2026, 11, 9, 9, 30))
}

describe('renderWorldContext', () => {
  it('优先保留当前邀请与位置，旧事件先让出预算', () => {
    const { text } = renderWorldContext({
      clock: clock(), budgetTokens: 80, priorityBudgetTokens: 100,
      self: { actorName: '小禾', locationName: '河岸咖啡', activity: '工作', jobTitle: '咖啡师', onShift: true, balance: 300, todayIncome: 0 },
      priorityLines: ['【同住邀请】等待回应', '【待回应邀约】等待回应'],
      around: { presentActors: [], recentEvents: ['旧事件'.repeat(100)] },
    })
    expect(text).toContain('你在河岸咖啡')
    expect(text).toContain('咖啡师')
    expect(text).toContain('【同住邀请】')
    expect(text).toContain('【待回应邀约】')
    expect(text).not.toContain('旧事件')
  })
  it('包含自身状态与在场人物', () => {
    const { text } = renderWorldContext({
      clock: clock(),
      budgetTokens: 600,
      self: {
        actorName: '小禾',
        locationName: '河岸咖啡',
        activity: '在吧台做咖啡',
        jobTitle: '咖啡师',
        jobBusinessName: '河岸咖啡',
        onShift: true,
        shiftElapsedMinutes: 120,
        shiftRemainMinutes: 40,
        balance: 300,
        todayIncome: 0,
      },
      around: {
        presentActors: [{ name: '林夏', role: '河岸咖啡的咖啡师', doing: '正在擦吧台' }],
        place: { name: '河岸咖啡', open: true, hours: '07:00-21:00' },
        recentEvents: ['林夏卖出拿铁 ×1'],
      },
    })

    expect(text.startsWith('【世界状态】2026-12-09 周三 17:30')).toBe(true)
    expect(text).toContain('你在河岸咖啡')
    expect(text).toContain('河岸咖啡的咖啡师')
    expect(text).toContain('已当班 120 分钟，还有 40 分钟下班')
    expect(text).toContain('正在营业')
    expect(text).toContain('在场的人：林夏')
    expect(text).toContain('· 林夏卖出拿铁 ×1')
  })

  it('身体状态按十成渲染，饿了会给出提示', () => {
    const { text } = renderWorldContext({
      clock: clock(),
      budgetTokens: 600,
      self: {
        actorName: '小禾',
        locationName: '中央大街',
        activity: '在街上走走',
        balance: 12,
        todayIncome: 0,
        needs: { hunger: 24, energy: 80 },
      },
    })

    expect(text).toContain('你的身体：2 成饱，8 成精神')
    expect(text).toContain('该吃点东西')
    expect(text).not.toContain('该回去睡')
  })

  it('状态好的时候不给出多余提示', () => {
    const { text } = renderWorldContext({
      clock: clock(),
      budgetTokens: 600,
      self: {
        actorName: '小禾',
        locationName: '中央大街',
        activity: '在街上走走',
        balance: 12,
        todayIncome: 0,
        needs: { hunger: 85, energy: 90 },
      },
    })

    expect(text).toContain('你的身体：9 成饱，9 成精神')
    expect(text).not.toContain('该吃点东西')
    expect(text).not.toContain('该回去睡')
  })

  it('不参与模拟的角色没有身体状态这一行', () => {
    const { text } = renderWorldContext({
      clock: clock(),
      budgetTokens: 600,
      self: {
        actorName: '你',
        locationName: '中央大街',
        activity: '在街上走走',
        balance: 300,
        todayIncome: 0,
      },
    })

    expect(text).not.toContain('你的身体')
  })

  it('预算不足时先砍事件再砍在场人物，自身状态永不裁', () => {    const { text, dropped } = renderWorldContext({
      clock: clock(),
      budgetTokens: 50,
      self: {
        actorName: '小禾',
        locationName: '河岸咖啡',
        activity: '在吧台做咖啡',
        balance: 300,
        todayIncome: 0,
      },
      around: {
        presentActors: [{ name: '林夏', role: '店员' }],
        place: { name: '河岸咖啡', open: true, hours: '07:00-21:00' },
        recentEvents: ['事件一二三四五六七八九十一二三四五六七八九十'],
      },
    })

    expect(dropped).toBeGreaterThan(0)
    expect(text).toContain('你在河岸咖啡')
    expect(text).toContain('钱包余额 300')
    expect(text).not.toContain('· 事件一二三')
  })

  it('记忆按条目拼成一行，不挤占自身状态', () => {
    const { text } = renderWorldContext({
      clock: clock(),
      budgetTokens: 400,
      self: { actorName: '林夏', locationName: '河岸咖啡', activity: '在吧台擦杯子', balance: 120, todayIncome: 40 },
      around: {
        presentActors: [],
        recentEvents: [],
        memories: ['小禾点过一杯拿铁', '周叔昨天来借过零钱'],
      },
    })
    expect(text).toContain('你记得：小禾点过一杯拿铁；周叔昨天来借过零钱')
  })

  it('听说的传闻单独成段，与亲历事件分开', () => {
    const { text } = renderWorldContext({
      clock: clock(),
      budgetTokens: 400,
      self: { actorName: '林夏', locationName: '河岸咖啡', activity: '在吧台擦杯子', balance: 120, todayIncome: 40 },
      around: {
        presentActors: [],
        recentEvents: ['小禾买了一杯美式'],
        heard: [{ text: '小禾和阿禾在河岸咖啡聊到「明天集市」' }],
      },
    })
    expect(text).toContain('· 小禾买了一杯美式')
    expect(text).toContain('你听说的：')
    expect(text).toContain('· 听说：小禾和阿禾在河岸咖啡聊到「明天集市」')
    // 亲历在前、传闻在后：模型能分清哪个是自己看见的
    expect(text.indexOf('小禾买了一杯美式')).toBeLessThan(text.indexOf('你听说的'))
  })

  it('带转述人时标明是谁说的', () => {
    const { text } = renderWorldContext({
      clock: clock(),
      budgetTokens: 400,
      self: { actorName: '林夏', locationName: '河岸咖啡', activity: '在吧台擦杯子', balance: 120, todayIncome: 40 },
      around: {
        presentActors: [],
        recentEvents: [],
        heard: [{ text: '有人见过周叔搬货', from: '阿杯' }],
      },
    })
    expect(text).toContain('· 听说：有人见过周叔搬货（阿杯说的）')
  })

  it('预算不够时先砍传闻，再砍亲历事件', () => {
    const { text, dropped } = renderWorldContext({
      clock: clock(),
      budgetTokens: 45,
      self: { actorName: '林夏', locationName: '河岸咖啡', activity: '在吧台擦杯子', balance: 120, todayIncome: 40 },
      around: {
        presentActors: [],
        recentEvents: ['小禾买了一杯美式'],
        heard: [{ text: '一段很长很长很长很长很长很长很长很长很长很长的传闻内容' }],
      },
    })
    expect(dropped).toBeGreaterThan(0)
    // 传闻最不可靠，先被砍；事件还能留下
    expect(text).not.toContain('你听说的')
    expect(text).toContain('· 小禾买了一杯美式')
  })

  it('没有地点也说清楚，不留空行', () => {
    const { text } = renderWorldContext({
      clock: clock(),
      budgetTokens: 200,
      self: {
        actorName: '小禾',
        locationName: '',
        activity: '',
        balance: 0,
        todayIncome: 0,
      },
    })
    expect(text).toContain('你不在任何固定的地方')
    expect(text).not.toContain('\n\n')
  })
})

describe('排班窗口', () => {
  const window = { weekdays: [1, 2, 3, 4, 5], startMinute: 9 * 60, endMinute: 13 * 60 }

  it('只有排到的日子和时段才算在班', () => {
    expect(isShiftActive(window, 1, 9 * 60)).toBe(true)
    expect(isShiftActive(window, 1, 8 * 60 + 59)).toBe(false)
    expect(isShiftActive(window, 1, 13 * 60)).toBe(false)
    // 周六没排班
    expect(isShiftActive(window, 6, 10 * 60)).toBe(false)
  })

  it('当班进度按分钟算', () => {
    expect(shiftProgress(window, 1, 10 * 60)).toEqual({ elapsed: 60, remain: 180 })
    expect(shiftProgress(window, 1, 15 * 60)).toBeNull()
  })

  it('封账时把超时部分裁掉', () => {
    expect(clampToWindow(window, 8 * 60)).toBe(9 * 60)
    expect(clampToWindow(window, 11 * 60)).toBe(11 * 60)
    expect(clampToWindow(window, 20 * 60)).toBe(13 * 60)
  })

  it('工资按在岗分钟折算，不按整小时', () => {
    expect(wageFor(120, 60)).toBe(120)
    expect(wageFor(120, 30)).toBe(60)
    expect(wageFor(120, 45)).toBe(90)
    expect(wageFor(120, 0)).toBe(0)
    // 四舍五入，不出现小数余额
    expect(wageFor(110, 25)).toBe(46)
  })

  it('渲染成一句人能读的作息', () => {
    expect(renderShift(window)).toBe('周一至周五 09:00-13:00')
    expect(renderShift({ weekdays: [1, 3, 5], startMinute: 0, endMinute: 1440 })).toBe(
      '周一、周三、周五 00:00-00:00',
    )
  })

  it('星期序列可往返解析，非法值直接丢', () => {
    expect(parseWeekdays('1,2,3,4,5')).toEqual([1, 2, 3, 4, 5])
    expect(parseWeekdays('3,1,9,x,')).toEqual([1, 3])
    expect(formatWeekdays([5, 1, 1, 3])).toBe('1,3,5')
    expect(isValidShiftWindow(window)).toBe(true)
    expect(isValidShiftWindow({ weekdays: [], startMinute: 0, endMinute: 60 })).toBe(false)
    expect(isValidShiftWindow({ weekdays: [1], startMinute: 60, endMinute: 60 })).toBe(false)
  })
})

describe('主动消息里的世界状态', () => {
  it('接了世界就用世界时间，并把场景块一起交给模型', () => {
    const messages = buildProactivePrompt({
      persona: {
        id: 'p1',
        ownerId: 'u1',
        name: '小禾',
        systemPrompt: '你是小禾。',
        interests: [],
        inContacts: true,
        replyStyle: 'chatty' as never,
        proactive: { enabled: true, minIdleHours: 1, maxPerDay: 3 },
        proactiveMode: 'global',
        createdAt: 0,
        updatedAt: 0,
      },
      memoryDigest: '',
      idleHours: 3,
      localTime: '2026-12-09 17:30',
      tzOffsetMinutes: 480,
      worldContext: '【世界状态】2026-12-09 周三 17:30\n你在河岸咖啡，在吧台做咖啡',
    })

    const tail = messages[messages.length - 1]!
    const text = typeof tail.content === 'string' ? tail.content : ''
    expect(text).toContain('你在河岸咖啡，在吧台做咖啡')
    // 本地时间行被世界时间取代，不会出现两份互相矛盾的时间
    expect(text).not.toContain('当前时间')
  })
})
