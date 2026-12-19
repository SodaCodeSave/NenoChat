import { describe, expect, it } from 'vitest'
import { AI_CONTEXT_LIMITS, AI_SKIP_TOKEN, deriveContextBudget } from '../constants'
import type { AiMemoryItem, AiMemorySummary, AiPersona, AiSchedule, Message } from '../entities'
import { ChatMode, RelationshipStage, ReplyStyle } from '../enums'
import {
  buildChatMessages,
  buildMemoryConsolidationPrompt,
  buildGroupPrompt,
  buildMomentCommentPrompt,
  buildMomentPostPrompt,
  buildPersonaUpgradePrompt,
  buildProactivePrompt,
  composeChatPrompt,
  groupHistoryContent,
  isSkipReply,
  personaDefinitionSource,
  PLATFORM_RULES,
  PLATFORM_RULES_ROLEPLAY,
  ROLEPLAY_OUTPUT_CONTRACT,
  resolvePersonaPrompt,
  TIME_AWARENESS_RULES_ROLEPLAY,
  WORLD_TIME_RULES,
  WORLD_TOOL_RULES,
} from './prompt'
import type { MemoryContext } from './prompt'
import type { StickerOption } from './sticker-markers'
import { estimateTokens } from './tokens'

function persona(patch: Partial<AiPersona> = {}): AiPersona {
  const now = 1_700_000_000_000
  return {
    id: 'p1',
    ownerId: 'u1',
    name: '小禾',
    avatarUrl: null,
    systemPrompt: '你是 {{user}} 的朋友，说话随意。',
    greeting: null,
    interests: [],
    card: null,
    cardUrl: null,
    cardFilename: null,
    inContacts: true,
    providerId: null,
    modelOverride: null,
    temperature: null,
    replyStyle: ReplyStyle.Chatty,
    proactive: { enabled: true, minIdleHours: 6, maxPerDay: 1 },
    proactiveMode: 'custom',
    lastProactiveAt: null,
    createdAt: now,
    updatedAt: now,
    ...patch,
  }
}

const baseMessage = {
  id: 'm1',
  conversationId: 'c1',
  senderId: 'u1',
  senderType: 'user' as const,
  type: 'text' as const,
  content: '',
  seq: 1,
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
}

describe('buildChatMessages', () => {
  it('recent 末尾已经包含当前输入时不再重复追加', () => {
    const messages = buildChatMessages({
      persona: persona(),
      memory: { profile: null, summaries: [], core: [], relevant: [] },
      recent: [{ ...baseMessage, content: '在吗' }],
      userInput: '在吗',
      userName: '阿岚',
    })

    const userLines = messages.filter((m) => m.role === 'user')
    expect(userLines).toHaveLength(1)
    expect(userLines[0]!.content).toBe('在吗')
  })

  it('recent 末尾不是当前输入时仍然补一条 user', () => {
    const messages = buildChatMessages({
      persona: persona(),
      memory: { profile: null, summaries: [], core: [], relevant: [] },
      recent: [{ ...baseMessage, id: 'm0', content: '早上好' }],
      userInput: '在吗',
      userName: '阿岚',
    })

    const userLines = messages.filter((m) => m.role === 'user')
    expect(userLines.map((m) => m.content)).toEqual(['早上好', '在吗'])
  })

  it('历史里的重复行（两个 nonce）在 prompt 中只保留一条', () => {
    const messages = buildChatMessages({
      persona: persona(),
      memory: { profile: null, summaries: [], core: [], relevant: [] },
      recent: [
        { ...baseMessage, id: 'a', content: '哈喽', createdAt: 1_700_000_000_000 },
        { ...baseMessage, id: 'b', content: '哈喽', createdAt: 1_700_000_000_050 },
      ],
      userInput: '在吗',
      userName: '阿岚',
    })

    const hello = messages.filter((m) => m.role === 'user' && m.content === '哈喽')
    expect(hello).toHaveLength(1)
  })

  it('带引用时即使内容相同也要保留引用信息', () => {
    const messages = buildChatMessages({
      persona: persona(),
      memory: { profile: null, summaries: [], core: [], relevant: [] },
      recent: [{ ...baseMessage, content: '在吗' }],
      userInput: '在吗',
      quoted: '昨天那条消息',
      userName: '阿岚',
    })

    // 末尾固定是时间戳 system，引用内容在它前面那条 user 消息里
    const lastUser = messages[messages.length - 2]!
    expect(lastUser.role).toBe('user')
    expect(lastUser.content).toContain('昨天那条消息')
  })

  it('兴趣与角色卡都进入人设段', () => {
    const messages = buildChatMessages({
      persona: persona({ interests: ['独立音乐', '猫'], card: '你住在一间临街旧书店的楼上。' }),
      memory: { profile: null, summaries: [], core: [], relevant: [] },
      recent: [],
      userInput: '在吗',
      userName: '阿岚',
      now: 1_700_000_000_000,
    })

    const system = messages.map((m) => m.content).join('\n')
    expect(system).toContain('独立音乐')
    expect(system).toContain('旧书店的楼上')
    expect(system).toContain('阿岚')
  })

  it('兴趣与角色卡为空时不产生空段落', () => {
    const messages = buildChatMessages({
      persona: persona(),
      memory: { profile: null, summaries: [], core: [], relevant: [] },
      recent: [],
      userInput: '在吗',
      userName: '阿岚',
    })

    const joined = messages.map((m) => m.content).join('\n')
    expect(joined).not.toContain('【角色卡】')
    expect(joined).not.toContain('【兴趣】')
  })

  it('角色卡超长时被截断，但平台规则仍在', () => {
    const messages = buildChatMessages({
      persona: persona({ card: '设定'.repeat(4000) }),
      memory: { profile: null, summaries: [], core: [], relevant: [] },
      recent: [],
      userInput: '在吗',
      userName: '阿岚',
    })

    const joined = messages.map((m) => m.content).join('\n')
    // 规则单独成一条且不参与截断
    expect(messages[0]!.content).toContain('不要用 Markdown 标题')
    expect(joined.length).toBeLessThan(8000 * 2)
  })

  it('顺序为 规则 → 对方称呼 → 时间基准 → 人设 → 本次输入 → 变量块，时间不在前部', () => {
    const messages = buildChatMessages({
      persona: persona(),
      memory: { profile: null, summaries: [], core: [], relevant: [] },
      recent: [],
      userInput: '你好',
      userName: '阿岚',
      now: 1_700_000_000_000,
    })

    expect(messages).toHaveLength(6)
    expect(messages[0]!.role).toBe('system')
    expect(messages[0]!.content).toContain('不要用 Markdown 标题')
    expect(messages[1]!.content).toContain('正在对话的人叫「阿岚」')
    // 分钟级时间戳一旦出现在前部，前缀缓存立即失效，首条 system 不允许出现
    expect(messages[0]!.content).not.toContain('【此刻】')
    // 时间基准是固定文案：只讲规则、不带具体时刻，才能跨轮字节稳定
    expect(messages[2]!.content).toContain('关于时间和日期')
    expect(messages[2]!.content).not.toMatch(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}/)
    expect(messages[3]!.role).toBe('system')
    expect(messages[4]).toEqual({ role: 'user', content: '你好' })
    // 变量块固定是最后一条消息，之后不再有任何字节
    expect(messages[5]!.role).toBe('system')
    expect(messages[5]!.content).toMatch(
      /^【此刻】\n时间：\d{4}-\d{2}-\d{2} \d{2}:\d{2}（周.，UTC[+-]\d{2}:\d{2}）$/,
    )
  })

  it('时间按传入的时区渲染，同一时刻不会被说成白天', () => {
    const at = 1_700_000_000_000 // UTC 2023-11-14 22:13
    const east = buildChatMessages({
      persona: persona(),
      recent: [],
      userInput: '在吗',
      userName: '阿岚',
      now: at,
      tzOffsetMinutes: 480,
    })
    const west = buildChatMessages({
      persona: persona(),
      recent: [],
      userInput: '在吗',
      userName: '阿岚',
      now: at,
      tzOffsetMinutes: -300,
    })

    expect(east[east.length - 1]!.content).toContain('2023-11-15 06:13（周三，UTC+08:00）')
    expect(west[west.length - 1]!.content).toContain('2023-11-14 17:13（周二，UTC-05:00）')
  })

  it('连续两轮提示词前缀字节级一致（前缀缓存回归）', () => {
    // 两轮共享的稳定块：人设 / 事实 / 摘要 / 表情包 / 日程全部相同
    const facts: AiMemoryItem[] = [
      {
        id: 'f1',
        ownerId: 'u1',
        scope: 'persona',
        scopeId: 'p1',
        kind: 'profile',
        content: '职业：程序员',
        importance: 0.9,
        confidence: 0.9,
        validFrom: 0,
        useCount: 0,
        status: 'active',
        createdAt: 0,
        updatedAt: 0,
      },
    ]
    const summary: AiMemorySummary = {
      id: 's1',
      conversationId: 'c1',
      fromSeq: 1,
      toSeq: 10,
      summary: '之前聊过工作和猫。',
      tokenEstimate: 20,
      kind: 'rolling',
      createdAt: 0,
    }
    const stickers: StickerOption[] = [{ id: 'stk1', emotion: 'happy' }]
    const schedule: AiSchedule = {
      personaId: 'p1',
      dayKey: '2026-11-17',
      items: [
        { start: '09:00', end: '12:00', activity: '写代码' },
        { start: '13:00', end: '18:00', activity: '改 bug' },
      ],
      source: 'manual',
      updatedAt: 0,
    }
    const stablePersona = persona({ interests: ['独立音乐'], card: '你住在一间临街旧书店的楼上。' })

    // 第一轮：还没有历史，用户说了第一句话
    const turn1 = buildChatMessages({
      persona: stablePersona,
      memory: { profile: null, summaries: [summary], core: facts, relevant: [] },
      stickers,
      schedule,
      scheduleNowMinutes: 600,
      recent: [],
      userInput: '今天好累',
      userName: '阿岚',
      now: 1_700_000_000_000,
    })

    // 第二轮：第一轮的输入已落库进入历史，用户又发了一句，时间已经过去；
    // 这一轮触发了联网检索，连接器资料是每轮都变的易变内容
    const turn2 = buildChatMessages({
      persona: stablePersona,
      memory: { profile: null, summaries: [summary], core: facts, relevant: [] },
      stickers,
      schedule,
      scheduleNowMinutes: 600,
      recent: [
        { ...baseMessage, id: 'm1', seq: 21, content: '今天好累', createdAt: 1_700_000_000_000 },
        {
          ...baseMessage,
          id: 'm2',
          seq: 22,
          senderType: 'ai',
          content: '怎么了，还好吗',
          createdAt: 1_700_000_000_100,
        },
        { ...baseMessage, id: 'm3', seq: 23, content: '想听歌', createdAt: 1_700_000_000_200 },
      ],
      userInput: '想听歌',
      userName: '阿岚',
      now: 1_700_006_000_000,
      connectorContext:
        '【联网检索资料】\n1. 一篇关于听歌的网页（example.com）\n   URL：https://example.com/a\n   摘要：这是一段检索到的资料。',
    })

    // (a) 首条 system（规则+对方名字）两轮字节级一致
    expect(turn1[0]).toEqual(turn2[0])
    // (b) 历史之前的稳定头部（规则/人设/事实/摘要/表情包）逐条字节级一致
    const headSystem = (messages: ReturnType<typeof buildChatMessages>) => {
      const out = []
      for (const message of messages) {
        if (message.role !== 'system') break
        out.push(message)
      }
      return out
    }
    expect(headSystem(turn2)).toEqual(headSystem(turn1))
    // (c) 每轮最后一条都是变量块【此刻】，且两轮时间不同
    expect(turn1[turn1.length - 1]!.role).toBe('system')
    expect(turn2[turn2.length - 1]!.role).toBe('system')
    expect(turn1[turn1.length - 1]!.content).toMatch(/^【此刻】\n时间：/)
    expect(turn2[turn2.length - 1]!.content).toMatch(/^【此刻】\n时间：/)
    expect(turn2[turn2.length - 1]!.content).not.toBe(turn1[turn1.length - 1]!.content)
    // (d) 日程块排在历史之后：跨天刷新日程时只废掉尾部，历史前缀仍可命中
    const scheduleIndex = (messages: ReturnType<typeof buildChatMessages>) =>
      messages.findIndex((message) => String(message.content).includes('【今日日程'))
    expect(scheduleIndex(turn2)).toBeGreaterThan(
      turn2.findIndex((message) => message.role === 'user'),
    )
    expect(turn2.length).toBeGreaterThan(turn1.length)
    // (e) 连接器资料在全部历史与本次输入之后、时间戳之前：
    // 稳定前缀（人设 + 全部历史）不因本轮检索结果而失效
    const connectorIndex = turn2.findIndex((message) =>
      String(message.content).includes('联网检索资料'),
    )
    const lastUserIndex = turn2.reduce(
      (acc, message, index) => (message.role === 'user' ? index : acc),
      -1,
    )
    expect(connectorIndex).toBeGreaterThan(lastUserIndex)
    expect(String(turn2[connectorIndex + 1]!.content)).toContain('【此刻】')
  })

  it('同一天日程切换时，日程块字节不变，只有尾部此刻行变化（前缀缓存）', () => {
    const schedule: AiSchedule = {
      personaId: 'p1',
      dayKey: '2026-11-17',
      items: [
        { start: '09:00', end: '12:00', activity: '写代码' },
        { start: '13:00', end: '18:00', activity: '改 bug' },
      ],
      source: 'manual',
      updatedAt: 0,
    }
    const base = {
      persona: persona(),
      memory: { profile: null, summaries: [], core: [], relevant: [] },
      recent: [],
      userInput: '在吗',
      userName: '阿岚',
      schedule,
      now: 1_700_000_000_000,
    }

    const morning = buildChatMessages({ ...base, scheduleNowMinutes: 600 })
    const afternoon = buildChatMessages({ ...base, scheduleNowMinutes: 900 })

    // 日程块（稳定部分）跨日程切换字节级一致
    const blockOf = (messages: ReturnType<typeof buildChatMessages>) =>
      messages.find((m) => String(m.content).includes('【今日日程'))
    expect(blockOf(afternoon)).toEqual(blockOf(morning))
    // 日程条目里不再内嵌「此刻」标记
    expect(blockOf(morning)!.content).not.toContain('（你此刻正在做）')
    // 「此刻在做什么」只在最后一条 system 里，随日程切换变化
    expect(morning[morning.length - 1]!.content).toContain('你此刻正在：写代码')
    expect(afternoon[afternoon.length - 1]!.content).toContain('你此刻正在：改 bug')
    // 除尾部外整条请求字节级一致：日程切换只废掉尾部缓存
    expect(afternoon.slice(0, morning.length - 1)).toEqual(morning.slice(0, morning.length - 1))
  })

  it('历史淘汰按块对齐：无淘汰轮头部字节级一致，淘汰轮一次移一块', () => {
    // 每条约 200 token：预算 3000 只装得下最新十几条
    const longHistory = (count: number): Message[] =>
      Array.from({ length: count }, (_, i) => ({
        ...baseMessage,
        id: `h${i}`,
        content: `第${i}句${'聊'.repeat(300)}`,
        createdAt: baseMessage.createdAt + i * 10_000,
      }))
    const base = {
      persona: persona(),
      memory: { profile: null, summaries: [], core: [], relevant: [] },
      userName: '阿岚',
      now: 1_700_000_000_000,
      // 固定成完整档：这条测的是淘汰对齐，不该被默认档位牵着走
      contextLimits: AI_CONTEXT_LIMITS.full,
    }
    const inputOf = (count: number) => `第${count - 1}句${'聊'.repeat(300)}`

    const turnA = buildChatMessages({ ...base, recent: longHistory(40), userInput: inputOf(40) })
    const turnB = buildChatMessages({ ...base, recent: longHistory(41), userInput: inputOf(41) })
    const turnC = buildChatMessages({ ...base, recent: longHistory(50), userInput: inputOf(50) })

    const historyOf = (messages: ReturnType<typeof buildChatMessages>) =>
      messages.filter((m) => m.role !== 'system')

    // 40 条时预算装不下，触发淘汰；对齐后保留的条数是 AI_HISTORY_EVICT_ALIGN 的倍数
    expect(historyOf(turnA).length % 10).toBe(0)
    expect(historyOf(turnA).length).toBeGreaterThan(0)
    const headA = turnA.slice(0, -1)
    // 41 条时淘汰点没跨过下一块：头部字节级一致
    expect(turnB.slice(0, headA.length)).toEqual(headA)
    // 50 条时淘汰点跨过一块：最旧保留条一次性移到下一块边界
    const firstB = historyOf(turnB)[0]!
    const firstC = historyOf(turnC)[0]!
    expect(firstB.content).toContain('第30句')
    expect(firstC.content).toContain('第40句')
  })
})

describe('对话模式：日常闲聊与场景扮演', () => {
  /** 带齐结构化设定、关系、记忆与日程的角色：用来验证扮演模式跳过了哪些块 */
  const roleplayPersona = () =>
    persona({
      description: '在小酒馆上夜班的调酒师。',
      personality: '话少，听得多。',
      scenario: '打烊前的半小时，店里只剩你们两个。',
      relationship: { stage: RelationshipStage.CloseFriend, description: '认识三年，什么都能聊。' },
    })

  const memory = (): MemoryContext => ({
    profile: '对方是一名后端工程师，最近在搬家。',
    summaries: [],
    core: [
      {
        id: 'f1',
        ownerId: 'u1',
        scope: 'persona',
        scopeId: 'p1',
        personaId: 'p1',
        kind: 'preference',
        content: '对方不吃香菜',
        importance: 0.9,
        confidence: 0.9,
        validFrom: 0,
        validTo: null,
        lastUsedAt: null,
        useCount: 0,
        status: 'active',
        sourceMessageId: null,
        createdAt: 0,
        updatedAt: 0,
      },
    ],
    relevant: [],
  })

  const schedule: AiSchedule = {
    personaId: 'p1',
    dayKey: '2026-11-17',
    items: [{ start: '20:00', end: '23:00', activity: '在酒馆上班' }],
    source: 'manual',
    updatedAt: 0,
  }

  const base = {
    persona: roleplayPersona(),
    memory: memory(),
    recent: [],
    userInput: '来一杯',
    userName: '阿岚',
    schedule,
    scheduleNowMinutes: 1290,
    now: 1_700_000_000_000,
  }

  const contentsOf = (messages: ReturnType<typeof buildChatMessages>) =>
    messages.map((message) => String(message.content))

  it('当前场景只在没有 World 的扮演中注入', () => {
    const currentScene = '傍晚，在书店躲雨。'
    const roleplay = { ...base, chatMode: ChatMode.Roleplay, currentScene }
    expect(contentsOf(buildChatMessages(roleplay)).join('\n')).toContain(currentScene)
    expect(contentsOf(buildChatMessages({ ...base, currentScene })).join('\n')).not.toContain(currentScene)
    expect(contentsOf(buildChatMessages({ ...roleplay, worldContext: 'World：路口' })).join('\n'))
      .not.toContain(currentScene)
  })

  it('缺省是日常模式：第一条就是真人聊天规则', () => {
    const messages = buildChatMessages(base)
    expect(messages[0]!.content).toBe(PLATFORM_RULES)
    expect(String(messages[0]!.content)).toContain('不要用括号描写动作')
  })

  it('扮演模式换成扮演规则，日常规则一条都不留', () => {
    const all = contentsOf(buildChatMessages({ ...base, chatMode: ChatMode.Roleplay })).join('\n')
    expect(all).not.toContain('不要用括号描写动作')
    expect(all).toContain('单个星号')
  })

  it('扮演模式的时间基准换成剧情时间，【此刻】不带现实时钟', () => {
    const daily = buildChatMessages(base)
    const roleplay = contentsOf(buildChatMessages({ ...base, chatMode: ChatMode.Roleplay }))

    expect(roleplay).toContain(TIME_AWARENESS_RULES_ROLEPLAY)
    const nowBlock = roleplay[roleplay.length - 1]!
    expect(nowBlock).toContain('【此刻】')
    // 现实日期一旦进【此刻】，模型就会拿它去推剧情里的「今天」
    expect(nowBlock).not.toMatch(/\d{4}-\d{2}-\d{2}/)
    expect(String(daily[daily.length - 1]!.content)).toMatch(/\d{4}-\d{2}-\d{2}/)
  })

  it('扮演模式整块跳过记忆、关系与日程', () => {
    const all = contentsOf(buildChatMessages({ ...base, chatMode: ChatMode.Roleplay })).join('\n')
    expect(all).not.toContain('长期记忆')
    expect(all).not.toContain('关于对方你记得的事')
    expect(all).not.toContain('与你的关系')
    expect(all).not.toContain('今日日程')
    expect(all).not.toContain('你此刻正在')
  })

  it('同一份输入在日常模式下记忆、关系与日程都还在（对照组）', () => {
    const all = contentsOf(buildChatMessages(base)).join('\n')
    expect(all).toContain('长期记忆')
    expect(all).toContain('与你的关系')
    expect(all).toContain('今日日程')
    expect(all).toContain('你此刻正在')
  })

  it('扮演模式把情景排到简介与性格之前', () => {
    const definition = contentsOf(buildChatMessages({ ...base, chatMode: ChatMode.Roleplay })).find(
      (content) => content.includes('【当前情景】') && content.includes('【角色简介】'),
    )!
    expect(definition).toBeDefined()
    expect(definition.indexOf('【当前情景】')).toBeLessThan(definition.indexOf('【角色简介】'))
    expect(definition).not.toContain('【当前场景】')
  })

  it('日常模式仍用旧标签，情景排在简介与性格之后', () => {
    const definition = contentsOf(buildChatMessages(base)).find((content) =>
      content.includes('【当前场景】'),
    )!
    expect(definition.indexOf('【当前场景】')).toBeGreaterThan(definition.indexOf('【角色简介】'))
  })

  it('角色用 {{original}} 接管提示词时，扮演规则只填进占位符、不单独成条', () => {
    const takeover = persona({
      description: '在小酒馆上夜班的调酒师。',
      scenario: '打烊前的半小时，店里只剩你们两个。',
      systemPrompt: '按你的方式演。{{original}}',
    })
    const contents = contentsOf(
      buildChatMessages({ ...base, persona: takeover, chatMode: ChatMode.Roleplay }),
    )

    expect(contents.filter((content) => content.includes('单个星号'))).toHaveLength(1)
    expect(contents[0]).not.toContain('单个星号')
    expect(contents.some((content) => content.includes('按你的方式演。'))).toBe(true)
  })

  it('切到扮演后，在原来的日常聊天和人设指令之后强调本轮同场与动作格式', () => {
    const input = {
      ...base,
      persona: persona({
        scenario: null,
        exampleMessages: '只用手机发消息。',
        postHistoryInstructions: '继续像线上聊天一样说话。',
      }),
      recent: [{ ...baseMessage, senderType: 'ai' as const, content: '我隔着屏幕呢。' }],
    }
    const daily = contentsOf(buildChatMessages(input))
    const roleplay = contentsOf(buildChatMessages({ ...input, chatMode: ChatMode.Roleplay }))
    const frame = roleplay.findIndex((content) => content.startsWith('【本轮场景】'))
    expect(frame).toBeGreaterThan(0)
    for (const line of ['我隔着屏幕呢。', '继续像线上聊天一样说话。', '只用手机发消息。']) {
      const index = roleplay.findIndex((content) => content.includes(line))
      expect(index).toBeGreaterThanOrEqual(0)
      expect(index).toBeLessThan(frame)
    }
    expect(roleplay[frame]).toContain('同一现场')
    expect(roleplay[frame]).toContain('明确设定为远程交流')
    expect(roleplay[frame]).toContain('用 *动作* 标记')
    expect(roleplay[frame]).toContain('戏外暂停')
    expect(daily.join('\n')).not.toContain('【本轮场景】')
  })

  it('场景提醒不覆盖明确的远程场景、世界位置或替换全局提示词的角色设定', () => {
    const input = {
      ...base,
      persona: persona({
        scenario: '你们在通话，分别在两座城市。',
        systemPrompt: '只演你自己。',
        systemPromptMode: 'replace',
      }),
      chatMode: ChatMode.Roleplay,
    }
    const remote = contentsOf(buildChatMessages(input))
    expect(remote.join('\n')).toContain('你们在通话，分别在两座城市。')
    expect(remote.find((content) => content.startsWith('【本轮场景】'))).toContain('明确设定为远程交流')

    const world = contentsOf(
      buildChatMessages({ ...input, worldContext: '【世界状态】你在车站，对方在书店。' }),
    )
    const frame = world.findIndex((content) => content.startsWith('【本轮场景】'))
    expect(frame).toBeGreaterThan(world.findIndex((content) => content.includes('你在车站，对方在书店。')))
    expect(world[frame]).toContain('以世界状态与本轮世界工具结果为准')
    expect(world[frame]).toContain('用 *动作* 标记')
    expect(world[frame]).not.toContain('默认你和对方在剧情里的同一现场')
  })

  it('扮演规则明确边界、场景权威与戏外指令处理', () => {
    expect(PLATFORM_RULES_ROLEPLAY).toContain('只写你自己的言行和所见所感')
    expect(PLATFORM_RULES_ROLEPLAY).toContain('不要替对方行动、感受或思考')
    expect(PLATFORM_RULES_ROLEPLAY).toContain('不要替在场的其他角色或 NPC 说话')
    expect(PLATFORM_RULES_ROLEPLAY).toContain('若给出了【当前情景】')
    expect(PLATFORM_RULES_ROLEPLAY).toContain('戏外口吻')
    expect(PLATFORM_RULES_ROLEPLAY).toContain('1~3 段')
  })

  it('扮演模式 replace 仍保留最小输出契约，日常 replace 不注入', () => {
    const takeover = persona({
      description: '在小酒馆上夜班的调酒师。',
      systemPrompt: '你只按自己的规则说话。',
      systemPromptMode: 'replace',
    })
    const roleplay = contentsOf(
      buildChatMessages({ ...base, persona: takeover, chatMode: ChatMode.Roleplay }),
    )
    expect(roleplay).toContain(ROLEPLAY_OUTPUT_CONTRACT)
    expect(roleplay.join('\n')).not.toContain('【场景扮演规则】')
    const daily = contentsOf(buildChatMessages({ ...base, persona: takeover }))
    expect(daily).not.toContain(ROLEPLAY_OUTPUT_CONTRACT)
  })

  it('非 World 扮演不把真实时钟和日期通过占位符带进剧情', () => {
    const withPlaceholders = persona({
      description: '在小酒馆上夜班的调酒师。',
      systemPrompt: '现在是{{time}}，日期是{{date}}。',
    })
    const all = contentsOf(
      buildChatMessages({
        ...base,
        persona: withPlaceholders,
        chatMode: ChatMode.Roleplay,
      }),
    ).join('\n')
    expect(all).toContain('（以对话中的时间为准）')
    expect(all).toContain('（以对话中的日期为准）')
    expect(all).not.toMatch(/\d{4}-\d{2}-\d{2}/)
  })

  it('World 扮演使用世界时间规则，不能用「剧情时间以对话为准」', () => {
    const roleplay = contentsOf(
      buildChatMessages({
        ...base,
        chatMode: ChatMode.Roleplay,
        worldContext: '【世界状态】2026-12-09 周三 17:30\n你在河岸咖啡。',
        worldClockLabel: '2026-12-09 周三 17:30',
      }),
    )
    const all = roleplay.join('\n')
    expect(all).toContain(WORLD_TIME_RULES)
    expect(all).not.toContain(TIME_AWARENESS_RULES_ROLEPLAY)
    expect(roleplay[roleplay.length - 1]).toContain('2026-12-09 周三 17:30')
  })

  it('世界规程指向【世界状态】而不是「上面」，并覆盖给钱、应聘与知识边界', () => {
    expect(WORLD_TOOL_RULES).toContain('【世界状态】里给出的内容')
    expect(WORLD_TOOL_RULES).not.toContain('上面给出的世界状态')
    expect(WORLD_TOOL_RULES).toContain('give_money')
    expect(WORLD_TOOL_RULES).toContain('apply_for_job')
    expect(WORLD_TOOL_RULES).toContain('不要另编')
  })

  it('历史里的其他人物台词带说话人前缀，旁白不被当成用户本人', () => {
    const history = [
      {
        ...baseMessage,
        id: 'm-actor',
        senderType: 'actor' as const,
        content: '给你，拿铁一杯。',
        meta: { actor: { id: 'npc1', name: '林夏' } },
      },
      {
        ...baseMessage,
        id: 'm-system',
        senderType: 'system' as const,
        content: '*你到了河岸咖啡*',
      },
      { ...baseMessage, id: 'm-user', senderType: 'user' as const, content: '谢谢' },
    ]
    const messages = buildChatMessages({
      ...base,
      recent: history,
      userInput: '谢谢',
      chatMode: ChatMode.Roleplay,
    })
    const chat = messages.filter((message) => message.role !== 'system')
    expect(chat[0]!.content).toBe('（林夏：给你，拿铁一杯。）')
    expect(chat[0]!.role).toBe('user')
    expect(chat[1]!.content).toBe('（旁白：*你到了河岸咖啡*）')
    expect(chat[2]!.content).toBe('谢谢')
  })
})

describe('buildProactivePrompt', () => {
  it('主动消息同样带上角色卡与兴趣', () => {
    const messages = buildProactivePrompt({
      persona: persona({ interests: ['深夜写代码'], card: '你有一只叫年糕的橘猫。' }),
      memoryDigest: '对方最近在改一个聊天应用',
      idleHours: 8,
      localTime: '2026-11-16 23:30',
    })

    const system = messages[0]!.content
    expect(system).toContain('年糕')
    expect(system).toContain('深夜写代码')
    expect(system).toContain('主动找对方聊天')

    const user = messages[1]!.content
    expect(user).toContain('8 小时')
    expect(user).toContain('聊天应用')
  })

  it('日程属于易变内容，只出现在 user 行，system 保持稳定', () => {
    const messages = buildProactivePrompt({
      persona: persona(),
      memoryDigest: '',
      idleHours: 3,
      localTime: '2026-11-17 10:00',
      schedule: {
        personaId: 'p1',
        dayKey: '2026-11-17',
        items: [{ start: '09:00', end: '12:00', activity: '写代码' }],
        source: 'manual',
        updatedAt: 0,
      },
      scheduleNowMinutes: 600,
    })

    expect(messages[0]!.content).not.toContain('今日日程')
    expect(messages[1]!.content).toContain('你此刻正在：写代码')
    expect(messages[1]!.content).toContain('时间：2026-11-17 10:00')
  })

  it('天气属于易变内容，只出现在 user 行，system 保持稳定', () => {
    const messages = buildProactivePrompt({
      persona: persona(),
      memoryDigest: '',
      idleHours: 3,
      localTime: '2026-11-17 10:00',
      weather: '【天气信息】北京 晴 12°C',
    })

    expect(messages[0]!.content).not.toContain('天气信息')
    expect(messages[1]!.content).toContain('天气信息')
    expect(messages[1]!.content).toContain('北京 晴')
  })

  it('话题素材只进 user 行，并要求隐藏来源与贴链接', () => {
    const messages = buildProactivePrompt({
      persona: persona(),
      memoryDigest: '',
      idleHours: 4,
      localTime: '2026-11-17 10:00',
      topics: [
        { id: 't1', title: '某个开源项目发布了新版本', summary: '主要改了调度器' },
        { id: 't2', title: '一个芯片新闻', summary: '' },
      ],
    })

    const system = messages[0]!.content
    const user = messages[1]!.content

    // 素材正文不能污染 system，否则前缀缓存每轮都会失效
    expect(system).not.toContain('某个开源项目发布了新版本')
    expect(user).toContain('1. 某个开源项目发布了新版本｜主要改了调度器')
    expect(user).toContain('2. 一个芯片新闻')
    // 明确禁止暴露来源与贴链接，这是「不向用户展示订阅源」的提示词侧保证
    expect(system).toContain('绝不能出现')
    expect(system).toContain('不要复述标题')
    expect(system).toContain('[[topic:编号]]')
    expect(user).toContain('只挑其中一件来聊')
  })

  it('没有话题素材时退回靠兴趣找话题的写法', () => {
    const messages = buildProactivePrompt({
      persona: persona({ interests: ['深夜写代码'] }),
      memoryDigest: '',
      idleHours: 4,
      localTime: '2026-11-17 10:00',
      topics: [],
    })

    expect(messages[0]!.content).toContain('可以从你的兴趣')
    expect(messages[1]!.content).not.toContain('你最近留意的几件事')
  })
  it('不假设对方在线，也不暗示要立刻回复', () => {
    const messages = buildProactivePrompt({
      persona: persona(),
      memoryDigest: '',
      idleHours: 8,
      localTime: '2026-11-16 23:30',
      tzOffsetMinutes: 480,
    })

    const system = messages[0]!.content
    expect(system).toContain('不要假设对方正等着你')
    expect(system).toContain('不要暗示对方必须马上回')
    expect(system).toContain('关于时间和日期')

    const user = messages[1]!.content
    // 只陈述「多久没动静」，不下「在线/离线」的结论
    expect(user).toContain('对方状态：已经 8 小时没有动静')
    expect(user).toContain('在不在线、看不看得到都不确定')
    expect(user).toContain('时间：2026-11-16 23:30（周一，UTC+08:00）')
  })

  it('时间和对方状态只进 user 行，system 跨轮字节稳定', () => {
    const first = buildProactivePrompt({
      persona: persona(),
      memoryDigest: '',
      idleHours: 3,
      localTime: '2026-11-17 10:00',
    })
    const second = buildProactivePrompt({
      persona: persona(),
      memoryDigest: '',
      idleHours: 9,
      localTime: '2026-11-17 23:40',
    })

    expect(second[0]).toEqual(first[0])
    expect(second[1]!.content).not.toBe(first[1]!.content)
  })
})

describe('buildMomentCommentPrompt', () => {
  it('带上动态原文与已有评论，并要求可以跳过', () => {
    const messages = buildMomentCommentPrompt({
      persona: persona({ interests: ['独立音乐'] }),
      postAuthor: '阿岚',
      postContent: '今天路过一家旧书店',
      imageCount: 0,
      minutesAgo: 12,
      comments: [{ author: '路人', content: '哪家？', isMine: false }],
      localTime: '2026-11-17 12:00',
    })

    expect(messages[0]!.content).toContain('独立音乐')
    expect(messages[0]!.content).toContain(AI_SKIP_TOKEN)

    const user = messages[1]!.content
    expect(user).toContain('阿岚')
    expect(user).toContain('旧书店')
    expect(user).toContain('路人：哪家？')
    // 没看到图就不要让模型去描述图
    expect(user).not.toContain('张图')
  })
})

describe('buildMomentPostPrompt', () => {
  it('最近动态只作参考，避免重复', () => {
    const messages = buildMomentPostPrompt({
      persona: persona(),
      memoryDigest: '对方在改聊天应用',
      recentMoments: [{ author: '阿岚', content: '今天加班到十点' }],
      localTime: '2026-11-17 12:00',
    })

    const user = messages[1]!.content
    expect(user).toContain('聊天应用')
    expect(user).toContain('今天加班到十点')
    expect(user).toContain('不要重复')
  })
})

describe('buildGroupPrompt', () => {
  it('把「谁在回复谁」写进历史与触发消息', () => {
    const messages = buildGroupPrompt({
      persona: persona(),
      mood: '平静',
      energy: 60,
      groupName: '夜谈会',
      members: [
        { name: '小禾', isSelf: true },
        { name: '阿岚', isSelf: false },
      ],
      recent: [
        {
          speaker: '阿岚',
          content: '那本书我读完了',
          isSelf: false,
          replyTo: { speaker: '小禾', content: '你最近在看什么' },
        },
      ],
      mode: 'reply',
      trigger: {
        speaker: '阿岚',
        content: '你觉得结局怎么样',
        mustReply: false,
        replyTo: { speaker: '小禾', content: '你最近在看什么' },
      },
      localTime: '2026-11-17 21:00',
    })

    const user = messages[1]!.content
    expect(user).toContain('阿岚（回复 小禾「你最近在看什么」）：那本书我读完了')
    expect(user).toContain('这是在回复 小禾')
    // 心情/体力/日程都是每轮会变的内容，只在 user 行出现，system 保持字节级稳定
    const system = messages[0]!.content
    expect(system).not.toContain('心情「平静」')
    expect(system).not.toContain('今日日程')
    expect(user).toContain('心情「平静」')
    expect(user).toContain('体力 60/100')
    expect(user).toContain('【此刻】')
    expect(user).toContain('时间：2026-11-17 21:00')
  })
})

describe('关系系统', () => {
  it('角色存了关系时人设段带【与你的关系】，阶段转中文且排在角色卡之前', () => {
    const messages = buildChatMessages({
      persona: persona({
        relationship: { stage: 'friend', description: '认识半年，经常一起吃饭。' },
        card: '你住在一间临街旧书店的楼上。',
      }),
      memory: { profile: null, summaries: [], core: [], relevant: [] },
      recent: [],
      userInput: '在吗',
      userName: '阿岚',
    })
    const system = messages.map((m) => m.content).join('\n')
    expect(system).toContain('【与你的关系】')
    expect(system).toContain('阶段：朋友')
    expect(system).toContain('认识半年，经常一起吃饭。')
    // 长人设被截断时优先保住关系段，所以它必须在角色卡前面
    expect(system.indexOf('与你的关系')).toBeLessThan(system.indexOf('旧书店的楼上'))
  })

  it('relationshipEnabled=false 时不注入关系块', () => {
    const messages = buildChatMessages({
      persona: persona({ relationship: { stage: 'friend', description: '认识半年。' } }),
      memory: { profile: null, summaries: [], core: [], relevant: [] },
      recent: [],
      userInput: '在吗',
      userName: '阿岚',
      relationshipEnabled: false,
    })
    expect(messages.map((m) => m.content).join('\n')).not.toContain('与你的关系')
  })

  it('描述为空时不产生空的关系段落', () => {
    const messages = buildChatMessages({
      persona: persona({ relationship: { stage: 'friend', description: '' } }),
      memory: { profile: null, summaries: [], core: [], relevant: [] },
      recent: [],
      userInput: '在吗',
      userName: '阿岚',
    })
    expect(messages.map((m) => m.content).join('\n')).not.toContain('与你的关系')
  })

  it('主动消息 system 同样带关系块，关闭开关后去掉', () => {
    const base = {
      memoryDigest: '',
      idleHours: 3,
      localTime: '12:00',
    }
    const withRelationship = buildProactivePrompt({
      ...base,
      persona: persona({ relationship: { stage: 'close_friend', description: '已经无话不谈。' } }),
    })
    const system = withRelationship.filter((m) => m.role === 'system').map((m) => m.content).join('\n')
    expect(system).toContain('【与你的关系】')
    expect(system).toContain('阶段：密友')

    const disabled = buildProactivePrompt({
      ...base,
      persona: persona({ relationship: { stage: 'close_friend', description: '已经无话不谈。' } }),
      relationshipEnabled: false,
    })
    expect(disabled.filter((m) => m.role === 'system').map((m) => m.content).join('\n')).not.toContain(
      '与你的关系',
    )
  })

  it('压缩提示词带当前关系时要求输出 relationship 字段并附上当前记录', () => {
    const messages = buildMemoryConsolidationPrompt({
      previousProfile: null,
      existing: [],
      transcript: '我：今天加班好累\n小禾：辛苦啦，早点休息',
      currentRelationship: { stage: 'friend', description: '认识半年，经常一起吃饭。' },
    })
    const system = messages[0]!.content as string
    expect(system).toContain('"relationship"')
    expect(system).toContain('stranger|acquaintance|friend|close_friend|partner')
    const user = messages[1]!.content as string
    expect(user).toContain('当前关系记录：阶段 朋友')
    expect(user).toContain('认识半年，经常一起吃饭。')
  })

  it('还没建立关系时提示模型建立第一份关系记录', () => {
    const messages = buildMemoryConsolidationPrompt({
      previousProfile: null,
      existing: [],
      transcript: '我：你好',
      currentRelationship: null,
    })
    expect(messages[0]!.content).toContain('"relationship"')
    expect(messages[1]!.content).toContain('还没有，你们刚认识')
  })

  it('压缩提示词不带 currentRelationship 时（总闸关闭）格式不含 relationship 字段', () => {
    const messages = buildMemoryConsolidationPrompt({
      previousProfile: null,
      existing: [],
      transcript: '我：在吗',
    })
    expect(messages[0]!.content).not.toContain('relationship')
  })

  it('压缩提示词里的 JSON 模板可被直接解析', () => {
    const messages = buildMemoryConsolidationPrompt({
      previousProfile: null,
      existing: [],
      transcript: '我：在吗',
    })
    const system = messages[0]!.content as string
    const line = system.split('\n').find((item) => item.startsWith('格式：'))!
    const template = line.replace(/^格式：/, '').replace(/。$/, '')
    expect(() => JSON.parse(template)).not.toThrow()
  })
})

describe('isSkipReply', () => {
  it('识别各种「不想说话」的写法', () => {
    expect(isSkipReply('SKIP')).toBe(true)
    expect(isSkipReply(' skip。')).toBe(true)
    expect(isSkipReply('「SKIP」')).toBe(true)
    expect(isSkipReply('   ')).toBe(true)
  })

  it('正常内容不会被误判成跳过', () => {
    expect(isSkipReply('这家书店我也去过。')).toBe(false)
    expect(isSkipReply('Skip it, 我没什么想说的但还是要说')).toBe(false)
  })
})

const EMPTY_MEMORY = { profile: null, summaries: [], core: [], relevant: [] }

/** 把消息压成一段文本，方便断言「某个字段有没有进来、进来了几次」 */
function joinedOf(messages: Array<{ content: string | unknown }>): string {
  return messages.map((message) => String(message.content)).join('\n\n')
}

function countOf(text: string, needle: string): number {
  return text.split(needle).length - 1
}

describe('角色设定与提示词的字段分层', () => {
  it('只有旧版提示词的角色：全局提示词与人设各注入一次，不凭空造出结构化段落', () => {
    const { messages, systemPromptMode } = composeChatPrompt({
      persona: persona({ systemPrompt: '你是 {{user}} 的朋友，说话随意。' }),
      memory: EMPTY_MEMORY,
      recent: [],
      userInput: '在吗',
      userName: '阿岚',
      now: 1_700_000_000_000,
    })

    const joined = joinedOf(messages)
    expect(systemPromptMode).toBe('append')
    expect(countOf(joined, '正在对话的人叫「阿岚」')).toBe(1)
    expect(joined).toContain('你是 阿岚 的朋友')
    expect(joined).not.toContain('【角色简介】')
    expect(joined).not.toContain('【性格】')
    expect(joined).not.toContain('【当前场景】')
    expect(joined).not.toContain('【示例对话】')
  })

  it('只有旧版角色卡的角色：回落到【角色卡】，与改造前的注入方式一致', () => {
    const messages = buildChatMessages({
      persona: persona({ systemPrompt: '你是书店老板。', card: '你住在一间临街旧书店的楼上。' }),
      memory: EMPTY_MEMORY,
      recent: [],
      userInput: '在吗',
      userName: '阿岚',
    })

    const joined = joinedOf(messages)
    expect(joined).toContain('【角色卡】')
    expect(joined).toContain('旧书店的楼上')
  })

  it('简介与提示词同时存在的旧角色：两段都保留，谁都不被静默丢弃', () => {
    const messages = buildChatMessages({
      persona: persona({
        systemPrompt: '说话简短，别用书面语。',
        card: '你在城里开了十年书店。',
      }),
      memory: EMPTY_MEMORY,
      recent: [],
      userInput: '在吗',
      userName: '阿岚',
    })

    const joined = joinedOf(messages)
    expect(joined).toContain('说话简短，别用书面语。')
    expect(joined).toContain('你在城里开了十年书店。')
  })

  it('结构化设定非空时角色卡不再重复注入（旧卡内容仍留在数据里）', () => {
    const messages = buildChatMessages({
      persona: persona({
        systemPrompt: '你是书店老板。',
        description: '你在城里开了十年书店。',
        card: '你在城里开了十年书店。',
      }),
      memory: EMPTY_MEMORY,
      recent: [],
      userInput: '在吗',
      userName: '阿岚',
    })

    const joined = joinedOf(messages)
    expect(joined).toContain('【角色简介】')
    expect(joined).not.toContain('【角色卡】')
    // 同一段设定只出现一次：结构化字段接管后，旧角色卡不再重复注入
    expect(countOf(joined, '开了十年书店')).toBe(1)
  })

  it('完整 V2 角色卡：简介/性格/场景分别成段，示例对话独立成条', () => {
    const { messages } = composeChatPrompt({
      persona: persona({
        systemPrompt: '你是小禾。',
        description: '你叫小禾，住在旧书店楼上。',
        personality: '慢热、话少、爱观察。',
        scenario: '深夜的书店，只剩你们两个。',
        speechStyle: '短句，偶尔只回一个「嗯」。',
        behaviorRules: '不主动打听对方的隐私。',
        exampleMessages: '<START>\n{{user}}: 还没睡？\n{{char}}: 嗯，在整理书。',
        creatorNotes: '作者备注：不要外传',
        tags: ['治愈', '日常'],
      }),
      memory: EMPTY_MEMORY,
      recent: [],
      userInput: '在吗',
      userName: '阿岚',
    })

    const joined = joinedOf(messages)
    expect(joined).toContain('【角色简介】\n你叫小禾，住在旧书店楼上。')
    expect(joined).toContain('【性格】\n慢热、话少、爱观察。')
    expect(joined).toContain('【当前场景】\n深夜的书店，只剩你们两个。')
    expect(joined).toContain('【说话风格】')
    expect(joined).toContain('【行为规则】')
    // 三段设定在同一块里但各自有标题，不是一坨无法区分的文本
    expect(joined.indexOf('【角色简介】')).toBeLessThan(joined.indexOf('【性格】'))
    expect(joined.indexOf('【性格】')).toBeLessThan(joined.indexOf('【当前场景】'))

    // 示例对话单独一条消息，占位符已替换，内容本身不改写
    const example = messages.find((message) => String(message.content).includes('【示例对话】'))
    expect(example).toBeDefined()
    const exampleText = String(example!.content)
    expect(exampleText).toContain('阿岚: 还没睡？')
    expect(exampleText).toContain('小禾: 嗯，在整理书。')
    expect(exampleText).not.toContain('【角色简介】')
    expect(exampleText).not.toContain('{{user}}')

    // 创作者备注与标签属于元数据，不进上下文
    expect(joined).not.toContain('作者备注')
    expect(joined).not.toContain('治愈')
  })

  it('缺字段的 V2 卡：只为有内容的字段生成段落', () => {
    const messages = buildChatMessages({
      persona: persona({
        systemPrompt: '你是小禾。',
        description: '你叫小禾。',
        scenario: '',
        personality: null,
        exampleMessages: null,
        alternateGreetings: [],
      }),
      memory: EMPTY_MEMORY,
      recent: [],
      userInput: '在吗',
      userName: '阿岚',
    })

    const joined = joinedOf(messages)
    expect(joined).toContain('【角色简介】')
    expect(joined).not.toContain('【性格】')
    expect(joined).not.toContain('【当前场景】')
    expect(joined).not.toContain('【示例对话】')
  })
})

describe('系统提示词优先级', () => {
  it('replace 模式下角色提示词替换全局提示词，平台规则不再注入', () => {
    const { messages, systemPromptMode } = composeChatPrompt({
      persona: persona({
        systemPrompt: '你只按自己的规则说话。',
        systemPromptMode: 'replace',
        description: '你叫小禾。',
      }),
      memory: EMPTY_MEMORY,
      recent: [],
      userInput: '在吗',
      userName: '阿岚',
    })

    expect(systemPromptMode).toBe('replace')
    const joined = joinedOf(messages)
    expect(joined).toContain('你只按自己的规则说话。')
    expect(joined).not.toContain('不要用 Markdown 标题')
    expect(joined).toContain('正在对话的人叫「阿岚」')
    // 设定仍然照常注入，替换的只是系统提示词
    expect(joined).toContain('【角色简介】')
  })

  it('{{original}} 把全局提示词插到占位符位置，且不再单独成条', () => {
    const { messages, systemPromptMode } = composeChatPrompt({
      persona: persona({
        systemPrompt: '【原始规则】\n{{original}}\n【角色规则】\n你是小禾，别自称助手。',
      }),
      memory: EMPTY_MEMORY,
      recent: [],
      userInput: '在吗',
      userName: '阿岚',
    })

    expect(systemPromptMode).toBe('placeholder')
    const joined = joinedOf(messages)
    expect(countOf(joined, '正在对话的人叫「阿岚」')).toBe(1)
    expect(joined.indexOf('正在对话的人叫「阿岚」')).toBeLessThan(joined.indexOf('【原始规则】'))
    // 人设块本身含全局平台规则与角色规则，说明全局提示词没有再单独发一遍
    const personaIndex = messages.findIndex((message) =>
      String(message.content).includes('【原始规则】'),
    )
    expect(String(messages[personaIndex]!.content)).toContain('不要用 Markdown 标题')
    expect(String(messages[personaIndex]!.content)).not.toContain('正在对话的人叫「阿岚」')
  })

  it('replace 模式但没写提示词时回落到现有默认行为', () => {
    const { messages, systemPromptMode } = composeChatPrompt({
      persona: persona({ systemPrompt: '', systemPromptMode: 'replace' }),
      memory: EMPTY_MEMORY,
      recent: [],
      userInput: '在吗',
      userName: '阿岚',
    })

    expect(systemPromptMode).toBe('none')
    expect(String(messages[0]!.content)).toContain('不要用 Markdown 标题')
    expect(String(messages[1]!.content)).toContain('正在对话的人叫「阿岚」')
  })

  it('resolvePersonaPrompt 的四种解析结果互斥且不重复注入', () => {
    const base = { userName: '阿岚', globalSystemPrompt: 'GLOBAL' }

    expect(resolvePersonaPrompt({ ...base, persona: persona({ systemPrompt: '' }) })).toEqual({
      includeGlobal: true,
      instruction: '',
      mode: 'none',
    })
    expect(resolvePersonaPrompt({ ...base, persona: persona({ systemPrompt: 'CAR' }) })).toEqual({
      includeGlobal: true,
      instruction: 'CAR',
      mode: 'append',
    })
    expect(
      resolvePersonaPrompt({ ...base, persona: persona({ systemPrompt: 'CAR', systemPromptMode: 'replace' }) }),
    ).toEqual({ includeGlobal: false, instruction: 'CAR', mode: 'replace' })
    expect(resolvePersonaPrompt({ ...base, persona: persona({ systemPrompt: 'A{{original}}B' }) })).toEqual({
      includeGlobal: false,
      instruction: 'AGLOBALB',
      mode: 'placeholder',
    })
  })
})

describe('历史后指令', () => {
  it('排在聊天历史与本次输入之后、时间戳之前', () => {
    const messages = buildChatMessages({
      persona: persona({
        systemPrompt: '你是小禾。',
        postHistoryInstructions: '保持克制，最多两句话。',
      }),
      memory: EMPTY_MEMORY,
      recent: [
        { ...baseMessage, id: 'h1', content: '你好', createdAt: 1_700_000_000_000 },
        { ...baseMessage, id: 'h2', senderType: 'ai', content: '在的', createdAt: 1_700_000_000_100 },
      ],
      userInput: '今天好累',
      userName: '阿岚',
      now: 1_700_000_000_000,
    })

    const indexOf = (needle: string): number =>
      messages.findIndex((message) => String(message.content).includes(needle))

    const postHistory = indexOf('【补充指令】')
    expect(postHistory).toBeGreaterThan(indexOf('今天好累'))
    expect(postHistory).toBeGreaterThan(indexOf('在的'))
    expect(postHistory).toBeLessThan(messages.length - 1)
    expect(String(messages[messages.length - 1]!.content)).toMatch(/^【此刻】/)
    expect(String(messages[postHistory]!.content)).toContain('保持克制，最多两句话。')
    // 历史后指令只能出现在历史之后，不能提前混进人设块
    expect(String(messages[1]!.content)).not.toContain('保持克制')
  })

  it('没写历史后指令时不产生空段落', () => {
    const messages = buildChatMessages({
      persona: persona({ systemPrompt: '你是小禾。' }),
      memory: EMPTY_MEMORY,
      recent: [],
      userInput: '在吗',
      userName: '阿岚',
    })
    expect(joinedOf(messages)).not.toContain('【补充指令】')
  })
})

describe('组装结果的来源标注（预览用）', () => {
  it('每个 system 块都标出来源，顺序与消息数组一致', () => {
    const { messages, parts } = composeChatPrompt({
      persona: persona({ systemPrompt: '你是小禾。', description: '你叫小禾。', exampleMessages: '{{char}}: 嗯。' }),
      memory: EMPTY_MEMORY,
      recent: [],
      userInput: '在吗',
      userName: '阿岚',
    })

    const sources = parts.map((part) => part.source)
    expect(sources).toEqual(['global', 'userName', 'timeRules', 'persona', 'exampleMessages', 'now'])
    for (const part of parts) {
      expect(part.tokens).toBeGreaterThan(0)
      expect(messages.some((message) => String(message.content).length > 0)).toBe(true)
    }
  })
})

describe('稳定附加块与来源标注', () => {
  it('语音块与技能目录排在历史之前，【此刻】仍是最后一块', () => {
    const messages = buildChatMessages({
      persona: persona(),
      memory: EMPTY_MEMORY,
      recent: [{ ...baseMessage, id: 'h1', content: '早上好' }],
      userInput: '在吗',
      userName: '阿岚',
      voiceBlock: '【语音消息】\n用 [[voice]] 发语音。',
      skillCatalog: '【技能】\nread_skill',
    })

    const at = (needle: string) => messages.findIndex((m) => String(m.content).includes(needle))
    expect(at('【语音消息】')).toBeLessThan(at('早上好'))
    expect(at('【技能】')).toBeLessThan(at('早上好'))
    expect(messages[messages.length - 1]!.content).toContain('【此刻】')
  })

  it('所有注入块都在 parts 里标出来源', () => {
    const { messages, parts } = composeChatPrompt({
      persona: persona({ interests: ['独立音乐'], exampleMessages: '{{char}}: 嗯。' }),
      memory: {
        profile: '住在这里',
        summaries: [
          {
            id: 's1',
            conversationId: 'c1',
            fromSeq: 0,
            toSeq: 10,
            summary: '之前聊过音乐。',
            tokenEstimate: 10,
            kind: 'rolling',
            createdAt: 0,
          } satisfies AiMemorySummary,
        ],
        core: [],
        relevant: [],
      },
      recent: [{ ...baseMessage, id: 'h1', content: '早上好' }],
      userInput: '在吗',
      userName: '阿岚',
      stickers: [{ id: 'stk1', emotion: 'happy' }],
      voiceBlock: '【语音消息】\n用 [[voice]] 发语音。',
      skillCatalog: '【技能】\nread_skill',
      connectorContext: '【联网检索资料】\n一段资料。',
      connectorFetchContext: '【网页正文】\n一段正文。',
    })

    const sources = parts.map((part) => part.source)
    expect(sources).toEqual([
      'global',
      'userName',
      'timeRules',
      'persona',
      'exampleMessages',
      'profile',
      'summary',
      'stickers',
      'voice',
      'skills',
      'recent',
      'connector',
      'connectorFetch',
      'now',
    ])
    const total = parts.reduce((sum, part) => sum + part.tokens, 0)
    const actual = messages.reduce((sum, message) => sum + estimateTokens(String(message.content)), 0)
    expect(total / actual).toBeGreaterThan(0.8)
    expect(total / actual).toBeLessThan(1.2)
  })
})

describe('角色设定格式切换（旧版 / 新版）', () => {
  const both = () =>
    persona({
      systemPrompt: '你是小禾。',
      description: '你叫小禾，住在旧书店楼上。',
      personality: '慢热、话少。',
      scenario: '深夜的书店。',
      card: '角色卡原文：你在旧书店长大，认识城里的每一个夜猫子。',
    })

  it('两份内容都在时，legacy 只注入角色卡，structured 只注入结构化设定', () => {
    const legacy = joinedOf(
      buildChatMessages({
        persona: { ...both(), promptFormat: 'legacy' },
        memory: EMPTY_MEMORY,
        recent: [],
        userInput: '在吗',
        userName: '阿岚',
      }),
    )
    expect(legacy).toContain('【角色卡】')
    expect(legacy).not.toContain('【角色简介】')

    const structured = joinedOf(
      buildChatMessages({
        persona: { ...both(), promptFormat: 'structured' },
        memory: EMPTY_MEMORY,
        recent: [],
        userInput: '在吗',
        userName: '阿岚',
      }),
    )
    expect(structured).toContain('【角色简介】')
    expect(structured).not.toContain('【角色卡】')
  })

  it('两份内容都在时，另一份只是不注入，数据仍原样留在角色上', () => {
    const value = { ...both(), promptFormat: 'legacy' as const }
    buildChatMessages({
      persona: value,
      memory: EMPTY_MEMORY,
      recent: [],
      userInput: '在吗',
      userName: '阿岚',
    })
    expect(value.description).toBe('你叫小禾，住在旧书店楼上。')
    expect(value.card).toContain('旧书店长大')
  })

  it('指定格式下那份内容为空时回退到另一份，设定不会凭空消失', () => {
    const legacyWithoutCard = joinedOf(
      buildChatMessages({
        persona: {
          ...both(),
          card: null,
          promptFormat: 'legacy',
        },
        memory: EMPTY_MEMORY,
        recent: [],
        userInput: '在吗',
        userName: '阿岚',
      }),
    )
    expect(legacyWithoutCard).toContain('【角色简介】')
    expect(legacyWithoutCard).toContain('你叫小禾，住在旧书店楼上。')

    const structuredWithoutFields = joinedOf(
      buildChatMessages({
        persona: {
          ...both(),
          description: null,
          personality: null,
          scenario: null,
          promptFormat: 'structured',
        },
        memory: EMPTY_MEMORY,
        recent: [],
        userInput: '在吗',
        userName: '阿岚',
      }),
    )
    expect(structuredWithoutFields).toContain('【角色卡】')
  })

  it('没设置格式的旧数据按内容判断：结构化优先，其次角色卡', () => {
    expect(personaDefinitionSource(both())).toBe('structured')
    expect(personaDefinitionSource(persona({ card: '只有角色卡。' }))).toBe('card')
    expect(personaDefinitionSource(persona({}))).toBe('none')
  })
})

describe('AI 迁移提示词', () => {
  const messages = buildPersonaUpgradePrompt({
    name: '小禾',
    systemPrompt: '说话要短，别用书面语。',
    card: '你叫小禾，住在旧书店楼上。\n<START>\n{{user}}: 还没睡？\n{{char}}: 嗯，在整理书。',
    interests: ['旧书'],
  })

  it('把原文分段交给模型，并要求严格 JSON', () => {
    const system = String(messages[0]!.content)
    const user = String(messages[1]!.content)

    expect(system).toContain('输出严格 JSON')
    expect(system).toContain('"description"')
    expect(system).toContain('"postHistoryInstructions"')
    expect(system).toContain('不要自己编对话')
    expect(user).toContain('【旧版人设提示词】')
    expect(user).toContain('【旧版角色卡】')
    expect(user).toContain('说话要短，别用书面语。')
    expect(user).toContain('角色名：小禾')
    // 占位符在提示词里必须保持字面量，不能在这一层就被替换掉
    expect(system).toContain('{{user}}')
  })

  it('原文为空时明确告知，不让模型凭空编设定', () => {
    const empty = buildPersonaUpgradePrompt({ name: '空角色', systemPrompt: '   ', card: null })
    expect(String(empty[1]!.content)).toContain('原文为空')
    expect(String(empty[1]!.content)).not.toContain('【旧版角色卡】')
  })
})

describe('上下文窗口设置', () => {
  const longPersona = persona({
    description: '设定'.repeat(600),
    exampleMessages: `示例\n${'对话内容'.repeat(400)}`,
    postHistoryInstructions: '记住'.repeat(300),
  })

  const history = (count: number): Message[] =>
    Array.from({ length: count }, (_, i) => ({
      ...baseMessage,
      id: `w${i}`,
      content: line(i),
      createdAt: baseMessage.createdAt + i * 1000,
    }))

  const line = (index: number): string => `第${index}条${'话'.repeat(40)}`

  const base = {
    persona: longPersona,
    memory: { profile: '做过三年后端', summaries: [], core: [], relevant: [] },
    userName: '阿岚',
    now: 1_700_000_000_000,
  }

  const historyOf = (messages: ReturnType<typeof buildChatMessages>) =>
    messages.filter((message) => message.role !== 'system')

  it('档位越低，带的历史越少、人设被截得越短', () => {
    const lean = buildChatMessages({
      ...base,
      recent: history(60),
      userInput: line(59),
      contextLimits: AI_CONTEXT_LIMITS.lean,
    })
    const full = buildChatMessages({
      ...base,
      recent: history(60),
      userInput: line(59),
      contextLimits: AI_CONTEXT_LIMITS.full,
    })

    expect(historyOf(lean).length).toBeLessThan(historyOf(full).length)
    const personaOf = (messages: ReturnType<typeof buildChatMessages>) =>
      messages.find((message) => String(message.content).includes('【角色简介】'))
    expect(String(personaOf(lean)?.content ?? '').length).toBeLessThan(
      String(personaOf(full)?.content ?? '').length,
    )
  })

  it('历史条数上限是硬约束，超出的老消息不发出去', () => {
    const messages = buildChatMessages({
      ...base,
      recent: history(40),
      userInput: line(39),
      contextLimits: { ...AI_CONTEXT_LIMITS.full, historyMessages: 10 },
    })
    const kept = historyOf(messages)
    expect(kept.length).toBeLessThanOrEqual(10)
    expect(String(kept[kept.length - 1]!.content)).toContain('第39条')
  })

  it('单条消息自己就超预算时截断保留，而不是把历史整段丢掉', () => {
    const huge: Message = {
      ...baseMessage,
      id: 'huge',
      content: '长'.repeat(4000),
      createdAt: baseMessage.createdAt + 1000,
    }
    const messages = buildChatMessages({
      ...base,
      recent: [huge],
      userInput: huge.content,
      contextLimits: { ...AI_CONTEXT_LIMITS.lean, historyTokens: 300 },
    })
    const kept = historyOf(messages)
    // 历史里至少留下这条，且被截短了（末尾是省略号），不是整段丢弃
    const truncated = kept.find((message) => String(message.content).endsWith('…'))
    expect(truncated).toBeDefined()
    expect(String(truncated!.content).length).toBeLessThan(huge.content.length)
  })

  it('记忆与外部资料预算调到 0 时整块不注入，也不留空块', () => {
    const messages = buildChatMessages({
      ...base,
      recent: [],
      userInput: '在吗',
      memory: {
        profile: '做过三年后端',
        summaries: [{ summary: '聊过换工作的事' } as AiMemorySummary],
        core: [{ content: '怕冷' } as AiMemoryItem],
        relevant: [],
      },
      connectorContext: '搜索结果：今天降温',
      connectorFetchContext: '网页正文：一篇长文',
      contextLimits: { ...AI_CONTEXT_LIMITS.balanced, memoryTokens: 0, connectorTokens: 0 },
    })
    const systemParts = messages
      .filter((message) => message.role === 'system')
      .map((message) => String(message.content))
    const system = systemParts.join('\n')
    expect(system).not.toContain('【长期记忆】')
    expect(system).not.toContain('怕冷')
    expect(system).not.toContain('搜索结果')
    expect(system).not.toContain('网页正文')
    // 预算为 0 时不能留下空串或只有省略号的占位块
    expect(systemParts.every((part) => part.trim().length > 0)).toBe(true)
    expect(systemParts.some((part) => part.trim() === '…')).toBe(false)
  })
})

describe('动态广场的提示词精简与缓存前缀', () => {
  const richPersona = persona({
    card: '你在一间临街旧书店的楼上住了六年，习惯在雨天翻旧书，说话慢，句子短。'.repeat(8),
    interests: ['旧书', '雨天', '手冲咖啡'],
  })

  const comment = buildMomentCommentPrompt({
    persona: richPersona,
    postAuthor: '阿岚',
    postContent: '加班到现在，楼下便利店都收摊了。',
    imageCount: 0,
    minutesAgo: 12,
    comments: [],
    localTime: '2026-12-02 23:40',
    tzOffsetMinutes: 480,
  })

  const post = buildMomentPostPrompt({
    persona: richPersona,
    memoryDigest: '对方在做后端开发，最近很忙。',
    recentMoments: [],
    localTime: '2026-12-02 23:40',
    tzOffsetMinutes: 480,
  })

  it('评论与发帖带时间基准，具体时间只留在 user 行', () => {
    expect(String(comment[0]!.content)).toContain('关于时间和日期')
    expect(String(post[0]!.content)).toContain('关于时间和日期')
    expect(String(comment[1]!.content)).toContain('时间：2026-12-02 23:40')
    expect(String(post[1]!.content)).toContain('时间：2026-12-02 23:40')
  })

  it('评论与发帖的 system 共享同一段人设前缀，跨调用可命中缓存', () => {
    const a = String(comment[0]!.content)
    const b = String(post[0]!.content)
    let shared = 0
    while (shared < a.length && shared < b.length && a[shared] === b[shared]) shared += 1
    // 人设块 + 平台规则整段一致，分叉只发生在末尾的任务说明
    const sharedPrefix = a.slice(0, shared)
    expect(sharedPrefix).toContain('【兴趣】')
    expect(sharedPrefix).toContain('不要编造事实。')
    expect(shared).toBeGreaterThan(200)
  })
})

describe('主动消息与动态广场共用同一段人设前缀', () => {
  const chara = persona({
    card: '你在一间临街旧书店的楼上住了六年，习惯在雨天翻旧书，说话慢，句子短。'.repeat(8),
    interests: ['旧书', '雨天'],
    relationship: { stage: 'friend', description: '认识一年，偶尔一起吃饭。' },
  })

  it('两套提示词的 system 前缀字节一致，关系块让位到人设之后', () => {
    const proactiveSystem = String(
      buildProactivePrompt({
        persona: chara,
        memoryDigest: '',
        idleHours: 8,
        localTime: '2026-12-02 23:40',
        tzOffsetMinutes: 480,
        relationshipEnabled: true,
      })[0]!.content,
    )
    const commentSystem = String(
      buildMomentCommentPrompt({
        persona: chara,
        postAuthor: '阿岚',
        postContent: '加班到现在。',
        imageCount: 0,
        minutesAgo: 5,
        comments: [],
        localTime: '2026-12-02 23:40',
        tzOffsetMinutes: 480,
      })[0]!.content,
    )

    let shared = 0
    while (
      shared < proactiveSystem.length &&
      shared < commentSystem.length &&
      proactiveSystem[shared] === commentSystem[shared]
    ) {
      shared += 1
    }
    const prefix = proactiveSystem.slice(0, shared)
    expect(prefix).toContain('【兴趣】')
    expect(shared).toBeGreaterThan(200)
    // 关系块在共享前缀之后，不影响这段命中
    expect(prefix).not.toContain('认识一年')
    expect(proactiveSystem).toContain('认识一年')
  })
})

describe('记忆预算', () => {
  function memoryItem(id: string, content: string): AiMemoryItem {
    return {
      id,
      ownerId: 'u1',
      scope: 'persona',
      scopeId: 'p1',
      personaId: 'p1',
      kind: 'preference',
      content,
      importance: 0.6,
      confidence: 0.7,
      validFrom: 0,
      validTo: null,
      lastUsedAt: null,
      useCount: 0,
      status: 'active',
      sourceMessageId: null,
      createdAt: 0,
      updatedAt: 0,
    }
  }

  function summary(fromSeq: number, toSeq: number, text: string): AiMemorySummary {
    return {
      id: `s-${fromSeq}`,
      conversationId: 'c1',
      fromSeq,
      toSeq,
      summary: text,
      tokenEstimate: 0,
      kind: 'rolling',
      createdAt: 0,
    }
  }

  /** 记忆块的 token 合计：四块加起来的量不能超过用户设置的那个数 */
  function memoryTokens(messages: ReturnType<typeof buildChatMessages>): number {
    const heads = ['【长期记忆】', '【之前聊过的】', '关于对方你记得的事：', '和此刻话题有关的记忆']
    return messages
      .filter((m) => typeof m.content === 'string' && heads.some((head) => (m.content as string).startsWith(head)))
      .reduce((sum, m) => sum + estimateTokens(m.content as string), 0)
  }

  const longText = '这是一条比较长的记忆内容，用来把预算撑满，'.repeat(6)
  const facts = Array.from({ length: 8 }, (_, i) => memoryItem(`f${i}`, `${longText}第 ${i} 条`))

  it('画像 + 摘要 + 常驻 + 相关 合计不超过设置的总量', () => {
    const limits = { memoryTokens: 420 }
    const messages = buildChatMessages({
      persona: persona(),
      memory: {
        profile: longText,
        summaries: [summary(1, 10, longText)],
        core: facts.slice(0, 4),
        relevant: facts.slice(4),
      },
      recent: [{ ...baseMessage, id: 'm1', seq: 11, content: '在吗', createdAt: 1_700_000_000_000 }],
      userInput: '在吗',
      userName: '阿岚',
      now: 1_700_000_000_000,
      contextLimits: limits,
    })

    expect(memoryTokens(messages)).toBeLessThanOrEqual(420)
  })

  it('只记录常驻和相关块实际保留的完整条目，两块共用预算', () => {
    const contextLimits = { memoryTokens: 100 }
    const input = {
      persona: persona(),
      memory: {
        profile: null,
        summaries: [],
        core: [memoryItem('core', '我喜欢咖啡'), memoryItem('core-trimmed', longText)],
        relevant: [memoryItem('relevant', '我常买拿铁'), memoryItem('relevant-trimmed', longText)],
      },
      recent: [],
      userInput: '喝点什么？',
      userName: '阿岚',
      contextLimits,
    }
    const { messages, memoryItemIds } = composeChatPrompt(input)

    expect(memoryItemIds).toEqual(['core', 'relevant'])
    expect(joinedOf(messages)).toContain('我喜欢咖啡')
    expect(joinedOf(messages)).toContain('我常买拿铁')
    expect(joinedOf(messages)).not.toContain('这是一条比较长的记忆')
    expect(memoryTokens(messages)).toBeLessThanOrEqual(deriveContextBudget(contextLimits).memories)
    expect(composeChatPrompt({ ...input, chatMode: ChatMode.Roleplay }).memoryItemIds).toEqual([])
    expect(composeChatPrompt({ ...input, contextLimits: { memoryTokens: 0 } }).memoryItemIds).toEqual([])
  })

  it('摘要整段落在历史窗口里时不再注入', () => {
    const messages = buildChatMessages({
      persona: persona(),
      memory: {
        profile: null,
        // 摘要覆盖 31..40，历史窗口也从 31 开始：同一段话没必要发两遍
        summaries: [summary(31, 40, '之前聊过换工作的事。')],
        core: [],
        relevant: [],
      },
      recent: [{ ...baseMessage, id: 'm1', seq: 31, content: '所以我想换个方向', createdAt: 1_700_000_000_000 }],
      userInput: '所以我想换个方向',
      userName: '阿岚',
      now: 1_700_000_000_000,
    })

    expect(messages.some((m) => typeof m.content === 'string' && m.content.startsWith('【之前聊过的】'))).toBe(false)
  })

  it('摘要起点早于历史窗口时照常注入', () => {
    const messages = buildChatMessages({
      persona: persona(),
      memory: {
        profile: null,
        summaries: [summary(1, 20, '之前聊过换工作的事。')],
        core: [],
        relevant: [],
      },
      recent: [{ ...baseMessage, id: 'm1', seq: 31, content: '所以我想换个方向', createdAt: 1_700_000_000_000 }],
      userInput: '所以我想换个方向',
      userName: '阿岚',
      now: 1_700_000_000_000,
    })

    expect(messages.some((m) => typeof m.content === 'string' && m.content.startsWith('【之前聊过的】'))).toBe(true)
  })
})

describe('群聊历史注记', () => {
  it('表情与图片不会在转录里留下空行', () => {
    expect(groupHistoryContent({ type: 'sticker', content: '' })).toBe('[表情]')
    expect(groupHistoryContent({ type: 'image', content: '' })).toBe('[图片]')
    expect(groupHistoryContent({ type: 'text', content: '  你好  ' })).toBe('你好')
  })
})

describe('提示词细节', () => {
  const dated = () => persona({ systemPrompt: '今天是 {{date}}，现在 {{time}}。' })
  const localTime = '2000-01-02 23:30'

  it('{{date}} 来自本轮本地时间，不用服务端当天日期', () => {
    const proactive = buildProactivePrompt({
      persona: dated(),
      memoryDigest: '',
      idleHours: 2,
      localTime,
    })
    const group = buildGroupPrompt({
      persona: dated(),
      mood: '平静',
      energy: 60,
      groupName: '夜谈会',
      members: [{ name: '小禾', isSelf: true }],
      recent: [],
      mode: 'autonomy',
      localTime,
    })
    const comment = buildMomentCommentPrompt({
      persona: dated(),
      postAuthor: '阿岚',
      postContent: '在干嘛',
      imageCount: 0,
      minutesAgo: 3,
      comments: [],
      localTime,
    })
    const post = buildMomentPostPrompt({
      persona: dated(),
      memoryDigest: '',
      recentMoments: [],
      localTime,
    })

    for (const system of [proactive, group, comment, post].map((messages) => messages[0]!.content)) {
      expect(system).toContain('今天是 2000-01-02')
      expect(system).toContain('现在 2000-01-02 23:30')
    }
  })

  it('广场提示词带时间基准', () => {
    const comment = buildMomentCommentPrompt({
      persona: persona(),
      postAuthor: '阿岚',
      postContent: '在干嘛',
      imageCount: 0,
      minutesAgo: 3,
      comments: [],
      localTime,
    })
    const post = buildMomentPostPrompt({
      persona: persona(),
      memoryDigest: '',
      recentMoments: [],
      localTime,
    })
    expect(comment[0]!.content).toContain('关于时间和日期')
    expect(post[0]!.content).toContain('关于时间和日期')
  })

  it('不要 Markdown 只在平台规则里出现一次', () => {
    const proactive = buildProactivePrompt({
      persona: persona(),
      memoryDigest: '',
      idleHours: 2,
      localTime,
    })
    const group = buildGroupPrompt({
      persona: persona(),
      mood: '平静',
      energy: 60,
      groupName: '夜谈会',
      members: [{ name: '小禾', isSelf: true }],
      recent: [],
      mode: 'autonomy',
      localTime,
    })
    for (const system of [proactive, group].map((messages) => messages[0]!.content)) {
      expect(system).toContain('不要用 Markdown 标题')
      expect(system).not.toContain('不要用 Markdown。')
      expect(system).not.toContain('不要 Markdown；')
    }
  })
})

describe('表情消息的历史注记', () => {
  const stickers: StickerOption[] = [{ id: 'stk1', emotion: 'happy' }]

  it('助手自己的表情消息不进历史', () => {
    const messages = buildChatMessages({
      persona: persona(),
      recent: [
        { ...baseMessage, id: 's1', senderType: 'ai', type: 'sticker', content: '', seq: 1 },
        { ...baseMessage, id: 's2', senderType: 'ai', type: 'sticker', content: '', seq: 2 },
      ],
      userInput: '在吗',
      userName: '阿岚',
      stickers,
    })

    expect(messages.some((m) => m.role === 'assistant')).toBe(false)
    expect(JSON.stringify(messages.filter((m) => m.role !== 'system'))).not.toContain(
      '（发了一个表情包）',
    )
  })

  it('对方表情用 [表情]，不写括号动作描写', () => {
    const messages = buildChatMessages({
      persona: persona(),
      recent: [
        { ...baseMessage, id: 's1', type: 'sticker', content: '', seq: 1 },
        { ...baseMessage, id: 's2', content: '你好', seq: 2 },
        { ...baseMessage, id: 's3', senderType: 'ai', content: '嗨', seq: 3 },
      ],
      userInput: '在吗',
      userName: '阿岚',
      stickers,
    })

    const userLines = messages.filter((m) => m.role === 'user').map((m) => m.content)
    expect(userLines).toEqual(['[表情]', '你好', '在吗'])
    expect(JSON.stringify(messages.filter((m) => m.role !== 'system'))).not.toContain(
      '（发了一个表情包）',
    )
  })

  it('没有表情授权时不注入清单，也不注记历史表情', () => {
    const messages = buildChatMessages({
      persona: persona(),
      recent: [{ ...baseMessage, id: 's1', type: 'sticker', content: '', seq: 1 }],
      userInput: '在吗',
      userName: '阿岚',
    })

    expect(JSON.stringify(messages)).not.toContain('【表情包】')
    expect(JSON.stringify(messages)).not.toContain('[表情]')
    expect(JSON.stringify(messages.filter((m) => m.role !== 'system'))).not.toContain(
      '（发了一个表情包）',
    )
  })

  it('平台规则禁止括号动作描写', () => {
    const messages = buildChatMessages({
      persona: persona(),
      recent: [],
      userInput: '在吗',
      userName: '阿岚',
    })
    expect(JSON.stringify(messages)).toContain('不要用括号描写动作')
  })
})

describe('城镇概览注入', () => {
  it('世界状态使用独立预算，日程仍保持 420', () => {
    const budget = deriveContextBudget()
    expect(budget.schedule).toBe(420)
    expect(budget.worldState).toBe(700)
    expect(budget.worldStatePriority).toBe(900)
    const { messages } = composeChatPrompt({
      persona: persona(), recent: [], userInput: '你好', userName: '小禾',
      worldContext: '【世界状态】' + '世'.repeat(2000),
      schedule: { personaId: 'p1', dayKey: '2026-12-09', items: [{ start: '09:00', end: '18:00', activity: '日'.repeat(2000) }], source: 'manual', updatedAt: 0 },
    })
    const world = String(messages.find((message) => String(message.content).startsWith('【世界状态】'))?.content)
    const schedule = String(messages.find((message) => String(message.content).startsWith('【今日日程'))?.content)
    expect(estimateTokens(world)).toBeGreaterThan(420)
    expect(estimateTokens(world)).toBeLessThanOrEqual(701)
    expect(estimateTokens(schedule)).toBeLessThanOrEqual(421)
    expect(estimateTokens(schedule)).toBeGreaterThan(400)
    const priority = composeChatPrompt({
      persona: persona(), recent: [], userInput: '你好', userName: '小禾',
      worldContext: '【世界状态】【同住邀请】' + '世'.repeat(2000),
    }).messages.find((message) => String(message.content).startsWith('【世界状态】'))
    expect(estimateTokens(String(priority?.content))).toBeGreaterThan(700)
    expect(estimateTokens(String(priority?.content))).toBeLessThanOrEqual(901)
  })
  it('概览作为稳定块插在世界状态之前', () => {
    const { messages, parts } = composeChatPrompt({
      persona: persona({ systemPrompt: '你是林夏，河岸咖啡的咖啡师。' }),
      memory: EMPTY_MEMORY,
      recent: [],
      userInput: '去河岸咖啡坐坐？',
      userName: '小禾',
      now: 1_700_000_000_000,
      worldAtlas: '【你住的镇子】河岸小镇\n地方：河岸咖啡（店铺）\n人：林夏（河岸咖啡·咖啡师）',
      worldContext: '【世界状态】2026-12-09 周三 17:30\n你在公寓，没什么特别的事',
      worldClockLabel: '2026-12-09 周三 17:30',
    })

    const joined = joinedOf(messages)
    expect(joined).toContain('【你住的镇子】河岸小镇')
    // 概览比状态稳定，必须排在前面，缓存才会命中
    expect(joined.indexOf('【你住的镇子】')).toBeLessThan(joined.indexOf('【世界状态】'))
    expect(parts.some((part) => part.label === '城镇概览')).toBe(true)
  })

  it('没接世界时不注入概览，也不出现世界时间行', () => {
    const { messages } = composeChatPrompt({
      persona: persona({ systemPrompt: '你是林夏。' }),
      memory: EMPTY_MEMORY,
      recent: [],
      userInput: '在吗',
      userName: '小禾',
      now: 1_700_000_000_000,
    })
    const joined = joinedOf(messages)
    expect(joined).not.toContain('【你住的镇子】')
    expect(joined).not.toContain('【世界状态】')
  })
})

describe('扮演会话的主动消息', () => {
  it('World 扮演主动消息用扮演规则与世界时间，不注入现实记忆和 LLM 日程', () => {
    const messages = buildProactivePrompt({
      persona: persona({
        description: '在河岸咖啡上白班的咖啡师。',
        scenario: '傍晚的店里，客人不多。',
        relationship: { stage: RelationshipStage.CloseFriend, description: '认识三年。' },
      }),
      memoryDigest: '对方最近在搬家',
      chatMode: ChatMode.Roleplay,
      idleHours: 3,
      localTime: '2026-12-09 17:30',
      schedule: {
        personaId: 'p1',
        dayKey: '2026-12-09',
        items: [{ start: '09:00', end: '18:00', activity: '在咖啡店上班' }],
        source: 'manual',
        updatedAt: 0,
      },
      scheduleNowMinutes: 1050,
      worldContext: '【世界状态】2026-12-09 周三 17:30\n你在河岸咖啡，正在当班。',
      worldAtlas: '【你住的镇子】河岸小镇',
    })
    const system = String(messages[0]!.content)
    const user = String(messages[1]!.content)
    expect(system).toContain(PLATFORM_RULES_ROLEPLAY)
    expect(system).toContain(WORLD_TIME_RULES)
    expect(system).not.toContain('不要用括号描写动作')
    expect(system).not.toContain('与你的关系')
    expect(user).not.toContain('搬家')
    expect(user).not.toContain('今日日程')
    expect(user).not.toContain('你此刻正在')
  })
})
