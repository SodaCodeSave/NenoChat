import { proposeShop } from './world-property-business'
import { moveOutcome, outcomeForTool, purchaseOutcome, type WorldActionJournal, type WorldActionKind, type WorldActionOutcome } from './world-action-outcome'
import {
  isMoveTargetBlocked,
  isOtherOnlyMove,
  isDeferredWorldMove,
  isOpenAt,
  renderOpenHours,
  worldClock,
  type ChatToolDef,
} from '@nenochat/shared'
import { createHash } from 'node:crypto'
import { all, one, type DB } from '../db'
import { withTx } from '../db/tx'
import { lockWorldClock, snapshotWorldClock } from './world-clock'
import { nextWorldClockOccurrence } from './world-clock-math'
import * as repo from '../db/repo/world'
import * as world from './world-service'
import { respondHousehold } from './world-household'

/**
 * 世界交互工具：供聊天模型按用户自然语言调用。
 * 独立于连接器体系——连接器是用户可开关的插件，World 是核心功能，
 * 关掉所有连接器也不能让世界失灵。
 */

export interface WorldToolsetOptions {
  db: DB
  ownerId: string
  worldId: string
  /** 当前会话的 AI Actor（主角色） */
  actorId: string
  /** 用户在这个世界里的 Actor；购买扣的是他的钱 */
  userActorId: string | null
  /** 本轮生成的幂等前缀，保证工具重放不会二次扣款 */
  generationKey: string
  /** 当前用户输入，用于校验移动对象。 */
  userText?: string
  /** 主角色在用户同意后的同行场景里可以主动带路；NPC 保留按用户明确请求移动。 */
  companionCanLead?: boolean
  allowAppointmentResponse?: boolean
  allowAppointmentDraft?: boolean
  actionJournal?: WorldActionJournal
  onToolStatus?: (tool: string, phase: 'start' | 'done') => void
}

export interface WorldToolset {
  tools: ChatToolDef[]
  call: (name: string, argsJson: string) => Promise<string>
  labelOf: (name: string) => string
  /** 本轮执行过的写操作（购买等），供消息 meta 展示 */
  actions: () => Array<{ name: string; detail: string }>
}

const LABELS: Record<string, string> = {
  draft_appointment: '起草约见',
  respond_to_appointment: '回应邀约',
  respond_to_household: '回应同住邀请',
  search_available_jobs: '看招聘',
  apply_for_job: '应聘',
  get_work_schedule: '看排班',
  start_work_shift: '上班',
  end_work_shift: '下班',
  get_world_status: '查看世界',
  get_actor_status: '查看状态',
  get_actor_wallet: '查看钱包',
  get_nearby_businesses: '看看附近',
  get_business_info: '查看店铺',
  purchase_product: '购买',
  get_inventory: '查看背包',
  get_transaction_history: '查看消费记录',
  move_to_location: '移动',
  give_money: '给钱',
}

function num(value: unknown): number | undefined {
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function parseArgs(argsJson: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(argsJson || '{}') as unknown
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

const APPOINTMENT_DRAFT_TOOL: ChatToolDef = {
  type: 'function',
  function: {
    name: 'draft_appointment',
    description: '只有用户在这条消息中明确提议与你见面并给出具体世界钟点时调用；仅在地图个人计划中创建待用户确认草稿，不代表任何一方同意。',
    parameters: {
      type: 'object',
      properties: { title: { type: 'string' }, hhmm: { type: 'string', description: '24 小时世界时间 HH:mm；若用户没有给出明确时间，请先询问' } },
      required: ['title', 'hhmm'],
    },
  },
}

const APPOINTMENT_TOOL: ChatToolDef = { type: 'function', function: { name: 'respond_to_appointment', description: '可选：对用户已确认发给你的待回应邀约接受或拒绝。仅工具成功才表示状态已更新。', parameters: { type: 'object', properties: { appointmentId: { type: 'string' }, response: { type: 'string', enum: ['accepted', 'declined'] } }, required: ['appointmentId', 'response'] } } }
const AGREEMENT_TOOL: ChatToolDef = { type: 'function', function: { name: 'respond_to_world_agreement', description: '对发给你的待回应约定自行接受或拒绝。只有工具成功才代表回应。', parameters: { type: 'object', properties: { agreementId: { type: 'string' }, response: { type: 'string', enum: ['accepted', 'declined'] } }, required: ['agreementId', 'response'] } } }
const HOUSEHOLD_TOOL: ChatToolDef = { type: 'function', function: { name: 'respond_to_household', description: '自行接受或拒绝发给你的同住邀请。只有调用成功才代表回应；不会移动人物。', parameters: { type: 'object', properties: { householdId: { type: 'string' }, response: { type: 'string', enum: ['accepted', 'declined'] } }, required: ['householdId', 'response'] } } }

const SHOP_PROPOSAL_TOOL: ChatToolDef = { type: 'function', function: {
  name: 'propose_claimed_shop', description: '为用户已分配给你的认领地点提出店名、营业时间和商品示例。先不传参数调用以查看你的待开业地点及 claimId；再用完整参数保存提案。用户确认后才开业。',
  parameters: { type: 'object', properties: { claimId: { type: 'string' }, name: { type: 'string' }, kind: { type: 'string', enum: ['cafe', 'convenience', 'restaurant', 'shop'] }, openMinute: { type: 'integer' }, closeMinute: { type: 'integer' }, products: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, kind: { type: 'string', enum: ['drink', 'food', 'goods'] }, price: { type: 'integer' } }, required: ['name', 'price'] } } }, required: [] }
} }
const TOOL_DEFS: ChatToolDef[] = [
  {
    type: 'function',
    function: {
      name: 'get_world_status',
      description: '查看当前世界的时间、你在哪、在做什么，以及所在店铺是否营业。',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_actor_status',
      description: '查看某个人的位置、当前活动与职业。不传 actorName 时查看你自己。',
      parameters: {
        type: 'object',
        properties: { actorName: { type: 'string', description: '人物名字' } },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_actor_wallet',
      description: '查看钱包余额、今日收入与累计收支。不传 actorName 时查看你自己的钱包。',
      parameters: {
        type: 'object',
        properties: { actorName: { type: 'string', description: '人物名字' } },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_nearby_businesses',
      description: '列出这个镇上的店铺、营业状态与所在位置。',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_business_info',
      description:
        '查询一家店铺的营业时间、商品与真实售价、剩余库存。' +
        '用户问到价格、问店里有什么、问还剩多少时必须调用，不许凭印象回答。',
      parameters: {
        type: 'object',
        properties: { businessName: { type: 'string', description: '店铺名，可省略表示当前所在店铺' } },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'purchase_product',
      description:
        '为用户购买商品并真实扣款、记账、放进背包。' +
        '用户说要买、来一份、拿一瓶、或者表示已经付钱时都必须调用；' +
        '价格与库存以返回结果为准，不要自己编。没有返回成功就不能说买到了。',
      parameters: {
        type: 'object',
        properties: {
          productName: { type: 'string', description: '商品名' },
          quantity: { type: 'number', description: '数量，默认 1' },
          businessName: { type: 'string', description: '店铺名，可省略表示当前所在店铺' },
        },
        required: ['productName'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_inventory',
      description: '查看用户身上带着的东西。',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_transaction_history',
      description: '查看用户最近的收支流水。',
      parameters: {
        type: 'object',
        properties: { limit: { type: 'number', description: '条数，默认 10' } },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_available_jobs',
      description: '查看镇上正在招人的岗位、薪资、工作时段与是否还有空位。',
      parameters: {
        type: 'object',
        properties: { keyword: { type: 'string', description: '岗位或店铺关键词，可省略' } },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'apply_for_job',
      description:
        '为某人应聘一个岗位。只有用户明确说要去做这份工作才调用；录用结果以返回为准，不要自己宣布。',
      parameters: {
        type: 'object',
        properties: {
          jobTitle: { type: 'string', description: '岗位名，如「咖啡师」' },
          businessName: { type: 'string', description: '店铺名，可省略' },
          actorName: { type: 'string', description: '替谁应聘；省略表示用户自己' },
        },
        required: ['jobTitle'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_work_schedule',
      description: '查看某人已有的班次安排。不传 actorName 时查看用户自己的。',
      parameters: {
        type: 'object',
        properties: { actorName: { type: 'string', description: '人物名字' } },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'start_work_shift',
      description: '让用户现在去上班。只有用户明确说要去上班/上班时调用。',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'end_work_shift',
      description: '让用户下班，按在岗时长结算工资。',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'move_to_location',
      description:
        '把用户（以及和他一起的人）移动到镇上某个地点。用户表示要前往某处时必须调用——' +
        '「去」「过去」「走吧」「一起去」都算；移动结果以返回为准，不要只用文字假装到了。' +
        '只是问到某地、聊到某地时不要调用。',
      parameters: {
        type: 'object',
        properties: { locationName: { type: 'string', description: '地点名' } },
        required: ['locationName'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'give_money',
      description:
        '把用户自己的钱给身边某个人。用户说「给她点钱」「借他 50」「这顿我请」时调用；' +
        '对方开口要钱时也要调用，不要只答应不动手。只能给和用户站在同一个地方的人。',
      parameters: {
        type: 'object',
        properties: {
          actorName: { type: 'string', description: '收钱的人，如「林夏」' },
          amount: { type: 'number', description: '金额，正整数' },
          memo: { type: 'string', description: '备注，如「先垫上」「饭钱」，可省略' },
        },
        required: ['actorName', 'amount'],
      },
    },
  },
]

export function buildWorldToolset(options: WorldToolsetOptions): WorldToolset {
  const { db, ownerId, worldId } = options
  const executed: Array<{ name: string; detail: string }> = []

  const resolveActorByName = async (name: string) => {
    if (!name) return null
    const actors = await repo.listActors(db, worldId)
    return actors.find((actor) => actor.name === name) ?? actors.find((actor) => actor.name.includes(name)) ?? null
  }

  /** 按名字找在场的人，用于「替某个角色应聘」 */
  const targetActorIdByName = async (raw: unknown): Promise<string | null> => {
    const actor = await resolveActorByName(str(raw))
    return actor?.id ?? null
  }

  const targetActorId = async (raw: unknown): Promise<string | null> => {
    const name = str(raw)
    if (!name) return options.userActorId ?? options.actorId
    const actor = await resolveActorByName(name)
    return actor?.id ?? null
  }

  const report = async (outcome: WorldActionOutcome): Promise<string> =>
    outcomeForTool(await options.actionJournal?.record(outcome) ?? outcome)
  const rejected = (kind: WorldActionKind, key: string, text: string) => report({ kind, key, status: 'rejected', text })
  const work = (key: string, text: string, status: WorldActionOutcome['status'] = 'confirmed') =>
    report({ kind: 'work', key, status, text })

  const call = async (name: string, argsJson: string): Promise<string> => {
    const args = parseArgs(argsJson)
    options.onToolStatus?.(LABELS[name] ?? name, 'start')
    try {
      return await dispatch(name, args)
    } catch (e) {
      if (name === 'move_to_location') return rejected('move', name, '没有移动：服务端没有确认完成')
      if (name === 'purchase_product') return rejected('purchase', name, '没有确认成交，请按钱包和账单为准')
      if (['apply_for_job', 'start_work_shift', 'end_work_shift'].includes(name)) {
        return work(name, '服务端没有确认这次工作操作完成', 'rejected')
      }
      return `操作失败：${e instanceof Error ? e.message : '未知错误'}`
    } finally {
      options.onToolStatus?.(LABELS[name] ?? name, 'done')
    }
  }

  const dispatch = async (name: string, args: Record<string, unknown>): Promise<string> => {
    const worldRow = await repo.findWorld(db, worldId)
    if (!worldRow) return '这个世界不存在了'

    switch (name) {
      case 'respond_to_world_agreement': {
        const response = str(args.response)
        if (!options.allowAppointmentResponse || worldRow.owner_id !== ownerId || !['accepted', 'declined'].includes(response)) return '无法回应约定'
        const updated = await one(db, `UPDATE world_relationship_agreements SET response = ?, updated_at = ? WHERE id = ? AND owner_id = ? AND world_id = ? AND actor_id = ? AND response = 'pending' AND EXISTS (SELECT 1 FROM world_actors WHERE id = ? AND world_id = ? AND owner_id = ? AND kind = 'ai') RETURNING id`, [response, Date.now(), str(args.agreementId), ownerId, worldId, options.actorId, options.actorId, worldId, ownerId])
        return updated ? (response === 'accepted' ? '已接受约定' : '已拒绝约定') : '无法回应约定'
      }
      case 'respond_to_household': {
        const response = str(args.response)
        if (!options.allowAppointmentResponse || !['accepted', 'declined'].includes(response) || worldRow.owner_id !== ownerId) return '无法回应同住邀请'
        const updated = await respondHousehold(db, { worldId, ownerId, actorId: options.actorId, householdId: str(args.householdId), response: response as 'accepted' | 'declined' })
        return updated ? (response === 'accepted' ? '已接受同住邀请，人物位置未改变' : '已拒绝同住邀请') : '无法回应同住邀请'
      }
      case 'propose_claimed_shop': {
        if (!options.allowAppointmentResponse || worldRow.owner_id !== ownerId) return '只有当前角色的本人聊天可以提出开店方案'
        const { claimId, ...proposal } = args
        if (!str(claimId)) {
          const claims = await all(db, `SELECT c.id, l.name FROM world_property_claims c JOIN world_locations l ON l.id = c.location_id WHERE c.world_id = ? AND c.owner_id = ? AND c.actor_id = ? AND c.business_id IS NULL`, [worldId, ownerId, options.actorId])
          return JSON.stringify(claims)
        }
        await proposeShop(db, worldId, ownerId, options.actorId, str(claimId), proposal)
        return '店铺提案已保存，等待用户确认开业'
      }
      case 'draft_appointment': {
        const title = str(args.title).trim()
        const hhmm = str(args.hhmm)
        if (!options.allowAppointmentDraft || !title || title.length > 120 || !/^([01]\d|2[0-3]):[0-5]\d$/.test(hhmm)) {
          return '缺少明确的约见内容或世界时间，未起草约见'
        }
        const id = 'chat-plan-' + createHash('sha256')
          .update(JSON.stringify([ownerId, worldId, options.actorId, options.generationKey])).digest('hex')
        return withTx(db, async (tx) => {
          await lockWorldClock(tx, worldId)
          const lockedWorld = await repo.findWorld(tx, worldId)
          const actor = await repo.findActor(tx, options.actorId)
          if (lockedWorld?.owner_id !== ownerId || actor?.owner_id !== ownerId || actor.world_id !== worldId || actor.kind !== 'ai') return '无法为此角色起草约见'
          const clock = snapshotWorldClock(lockedWorld)
          const targetAt = nextWorldClockOccurrence(clock.tz, clock.worldNow, hhmm)
          await one(tx, "INSERT INTO world_appointments (id, owner_id, world_id, title, target_at, tz, status, created_at, invited_actor_id, response) VALUES (?, ?, ?, ?, ?, ?, 'draft', ?, ?, 'pending') ON CONFLICT (id) DO NOTHING RETURNING id",
            [id, ownerId, worldId, title, targetAt, clock.tz, Date.now(), actor.id])
          return '约见草稿已记录，请在世界地图的「个人计划」确认；角色还没有接受'
        })
      }
      case 'respond_to_appointment': {
        const response = str(args.response)
        if (!options.allowAppointmentResponse || !['accepted', 'declined'].includes(response)) return '无法回应此邀约'
        const updated = await one(db, `UPDATE world_appointments SET response = ? WHERE id = ? AND owner_id = ? AND world_id = ? AND invited_actor_id = ? AND status = 'confirmed' AND response = 'pending' AND target_at > ? AND EXISTS (SELECT 1 FROM world_actors WHERE id = ? AND world_id = ? AND owner_id = ? AND kind = 'ai') RETURNING id`, [response, str(args.appointmentId), ownerId, worldId, options.actorId, snapshotWorldClock(worldRow).worldNow, options.actorId, worldId, ownerId])
        return updated ? (response === 'accepted' ? '已接受邀约' : '已拒绝邀约') : '无法回应此邀约'
      }
      case 'get_world_status': {
        const context = await world.buildWorldContext(db, {
          ownerId,
          worldId,
          actorId: options.actorId,
          budgetTokens: 1200,
          includeAppointmentInvites: options.allowAppointmentResponse,
        })
        return context.text
      }

      case 'get_actor_status': {
        const actorId = await targetActorId(args.actorName)
        if (!actorId) return '没有找到这个人'
        const actor = await repo.findActor(db, actorId)
        if (!actor) return '没有找到这个人'
        const location = actor.location_id ? await repo.findLocation(db, actor.location_id) : undefined
        const parts = [
          `${actor.name}：${location ? `在${location.name}` : '不在任何地点'}`,
          actor.activity ? `当前：${actor.activity}` : '',
          actor.job_title ? `职业：${actor.job_title}` : '',
        ].filter(Boolean)
        return parts.join('，')
      }

      case 'get_actor_wallet': {
        const actorId = await targetActorId(args.actorName)
        if (!actorId) return '没有找到这个人'
        const wallet = await world.walletView(db, actorId, worldClock(worldRow.tz).minutes)
        if (!wallet) return '这个人还没有钱包'
        return `余额 ${wallet.balance} ${worldRow.currency}，今天收入 ${wallet.todayIncome}，累计收入 ${wallet.totalIncome}，累计支出 ${wallet.totalExpense}`
      }

      case 'get_nearby_businesses': {
        const clock = world.clockOf(worldRow)
        const [businesses, locations] = await Promise.all([
          repo.listBusinesses(db, worldId),
          repo.listLocations(db, worldId),
        ])
        const where = new Map(locations.map((row) => [row.id, row.name]))
        return businesses
          .map((row) => {
            const open = isOpenAt(row.open_minute, row.close_minute, clock.minutes)
            return `${row.name}（${where.get(row.location_id) ?? '某处'}，${open ? '营业中' : '未营业'}，${renderOpenHours(row.open_minute, row.close_minute)}）`
          })
          .join('\n')
      }

      case 'get_business_info': {
        const actor = await repo.findActor(db, options.actorId)
        const wanted = str(args.businessName)
        let business = wanted ? await repo.findBusinessByName(db, worldId, wanted) : undefined
        if (!business && actor?.location_id) {
          business = await repo.findBusinessAtLocation(db, worldId, actor.location_id)
        }
        if (!business) return '没有找到这家店'
        const clock = world.clockOf(worldRow)
        const open = isOpenAt(business.open_minute, business.close_minute, clock.minutes)
        const products = await repo.listProducts(db, business.id)
        const lines = products.map((product) => {
          const stock =
            product.stock === null ? '不限量' : product.stock > 0 ? `剩 ${product.stock}` : '已售完'
          return `- ${product.name} ${product.price} ${worldRow.currency}（${stock}${product.on_sale === 1 ? '' : '，已下架'}）`
        })
        return [
          `${business.name}，${open ? '正在营业' : '当前没营业'}，营业时间 ${renderOpenHours(business.open_minute, business.close_minute)}`,
          ...lines,
        ].join('\n')
      }

      case 'purchase_product': {
        const wanted = str(args.productName)
        if (!options.userActorId) return rejected('purchase', wanted, '这次没买成：用户在世界里没有身份，没有扣款')
        if (!wanted) return rejected('purchase', wanted, '这次没买成：没有指定商品，没有扣款')
        const quantity = Math.max(1, Math.min(20, Math.floor(num(args.quantity) ?? 1)))
        const buyer = await repo.findActor(db, options.userActorId)
        const here = buyer?.location_id
          ? (await repo.listBusinesses(db, worldId)).filter((row) => row.location_id === buyer.location_id)
          : []
        const wantedBusiness = str(args.businessName)
        // 明确点过店名就不能替换到另一家；一个地方有多家店时请指明，别替用户选店。
        const exactBusinesses = wantedBusiness ? here.filter((row) => row.name === wantedBusiness || row.biz_key === wantedBusiness) : []
        const candidates = exactBusinesses.length ? exactBusinesses
          : wantedBusiness ? here.filter((row) => row.name.includes(wantedBusiness)) : here
        if (candidates.length !== 1) {
          const reason = candidates.length
            ? '这个地点有多家符合的店，请先确认店名'
            : `你不在${wantedBusiness ? `「${wantedBusiness}」` : '可以购买的店里'}`
          return rejected('purchase', JSON.stringify([wantedBusiness, wanted]), `这次没买成：${reason}，没有扣款`)
        }
        const business = candidates[0]!
        const products = await repo.listProducts(db, business.id)
        const exact = products.filter((row) => row.name === wanted || row.prod_key === wanted)
        const matching = exact.length ? exact : products.filter((row) => row.name.includes(wanted))
        if (matching.length !== 1) {
          return rejected('purchase', JSON.stringify([business.id, wanted]),
            `这次没买成：${matching.length ? '有多个同名商品，需要确认是哪一个' : `${business.name}没有「${wanted}」`}，没有扣款`)
        }
        const product = matching[0]!
        // 兜底、NPC 与主角色可能重复处理。规范化成同一个商品，并沿用本轮已确认的数量和结果。
        const previous = options.actionJournal?.get('purchase', product.id)
        if (previous) return outcomeForTool(previous)
        const result = await world.purchaseProduct(db, {
          worldId,
          buyerActorId: options.userActorId,
          businessId: business.id,
          productId: product.id,
          quantity,
          idempotencyKey: world.purchaseIdempotencyKey(options.generationKey, {
            productName: product.name,
            quantity,
            businessId: business.id,
          }),
          handledByActorId: options.companionCanLead ? null : options.actorId,
          requiredLocationId: business.location_id,
        })
        if (result.ok && !result.replayed) {
          executed.push({
            name: 'purchase_product',
            detail: `${result.businessName}·${result.productName}×${result.quantity}，${result.total} ${worldRow.currency}`,
          })
        }
        return report(purchaseOutcome(result, worldRow.currency, product.id))
      }

      case 'get_inventory': {
        if (!options.userActorId) return '用户在这个世界还没有身份'
        const items = await world.listInventory(db, options.userActorId)
        if (items.length === 0) return '身上什么都没带'
        return items.map((item) => `${item.name}×${item.quantity}`).join('、')
      }

      case 'get_transaction_history': {
        if (!options.userActorId) return '用户在这个世界还没有身份'
        const rows = await world.listTransactions(db, options.userActorId, Math.floor(num(args.limit) ?? 10))
        if (rows.length === 0) return '还没有任何收支'
        return rows
          .map(
            (row) =>
              `${new Date(row.createdAt).toISOString().slice(0, 16).replace('T', ' ')} ${row.memo || row.kind} ${row.amount > 0 ? '+' : ''}${row.amount}（余额 ${row.balanceAfter}）`,
          )
          .join('\n')
      }

      case 'search_available_jobs': {
        const keyword = str(args.keyword)
        const jobs = await world.listJobViews(db, worldId)
        const matched = keyword
          ? jobs.filter(
              (job) =>
                job.title.includes(keyword) ||
                job.businessName.includes(keyword) ||
                job.description.includes(keyword),
            )
          : jobs
        if (matched.length === 0) return '现在没有在招的岗位'
        return matched
          .map(
            (job) =>
              `${job.businessName}·${job.title}（时薪 ${job.hourlyWage}，${job.shiftText}，${job.hasVacancy ? `还招 ${job.openings - job.hired} 人` : '已招满'}）`,
          )
          .join('\n')
      }

      case 'apply_for_job': {
        const jobTitle = str(args.jobTitle)
        if (!jobTitle) return work('hire', '这次没应聘成：没有指定岗位', 'rejected')
        const targetActorId = str(args.actorName)
          ? await targetActorIdByName(args.actorName)
          : options.userActorId
        if (!targetActorId) return work('hire', '这次没应聘成：找不到要应聘的人', 'rejected')

        const jobs = await world.listJobViews(db, worldId)
        const businessName = str(args.businessName)
        const job = jobs.find((row) =>
          row.title === jobTitle && (!businessName || row.businessName.includes(businessName)) && row.hasVacancy,
        ) ?? jobs.find((row) =>
          row.title.includes(jobTitle) && (!businessName || row.businessName.includes(businessName)) && row.hasVacancy,
        )
        const key = JSON.stringify(['hire', targetActorId, businessName, jobTitle])
        const previous = options.actionJournal?.get('work', key)
        if (previous) return outcomeForTool(previous)
        if (!job) return work(key, `这次没应聘成：${businessName ? `「${businessName}」` : ''}没有在招的${jobTitle}`, 'rejected')
        const hired = await world.hireActor(db, {
          worldId,
          ownerId,
          actorId: targetActorId,
          jobId: job.id,
        })
        if (!hired.ok) return work(key, `这次没应聘成：${hired.reason ?? '岗位已满'}`, 'rejected')
        executed.push({ name: 'apply_for_job', detail: `${hired.businessName}·${hired.jobTitle}` })
        return work(key, `应聘成功：${hired.businessName}的${hired.jobTitle}，上班时间 ${hired.shiftText}`)
      }

      case 'get_work_schedule': {
        const actorName = str(args.actorName)
        const targetId = actorName ? await targetActorIdByName(actorName) : options.userActorId
        if (!targetId) return '用户在这个世界还没有身份'
        const schedule = await world.workSchedule(db, worldId, targetId)
        if (schedule.length === 0) return '还没有工作'
        return schedule.map((row) => `${row.businessName}·${row.title}：${row.text}，时薪 ${row.hourlyWage}`).join('\n')
      }

      case 'start_work_shift': {
        const previous = options.actionJournal?.get('work', 'start')
        if (previous) return outcomeForTool(previous)
        if (!options.userActorId) return work('start', '没有打卡上班：用户在世界里没有身份', 'rejected')
        const result = await world.reconcileActorShifts(db, { worldId, actorId: options.userActorId })
        if (!result.onShift) return work('start', '没有打卡上班：现在没有可开始的班次，没有开始计薪', 'rejected')
        const actor = await repo.findActor(db, options.userActorId)
        const location = actor?.location_id ? await repo.findLocation(db, actor.location_id) : undefined
        executed.push({ name: 'start_work_shift', detail: location?.name ?? '上班' })
        return work('start', `你已在${location?.name ?? '店里'}上班，正在记录工时`)
      }

      case 'end_work_shift': {
        const previous = options.actionJournal?.get('work', 'end')
        if (previous) return outcomeForTool(previous)
        if (!options.userActorId) return work('end', '没有下班结算：用户在世界里没有身份', 'rejected')
        const done = await world.endShift(db, { worldId, actorId: options.userActorId })
        if (!done.ended) return work('end', '现在没有正在进行的班，不用下班，也没有工资结算', 'unchanged')
        executed.push({ name: 'end_work_shift', detail: `${done.minutes} 分钟，${done.wage} ${worldRow.currency}` })
        return work('end', `下班了：这次在岗 ${done.minutes} 分钟，结算 ${done.wage} ${worldRow.currency}`)
      }

      case 'move_to_location': {
        const wanted = str(args.locationName)
        if (options.userText && (isDeferredWorldMove(options.userText) || isOtherOnlyMove(options.userText))) {
          return rejected('move', wanted, '没有移动：用户说的是未来行程或别人独自移动')
        }
        if (!options.userActorId) return rejected('move', wanted, '没有移动：用户在世界里没有身份')
        if (!wanted) return rejected('move', wanted, '没有移动：没有指定目的地')
        const locations = await repo.listLocations(db, worldId)
        const exact = locations.filter((row) => row.name === wanted || row.loc_key === wanted)
        const matches = exact.length ? exact : locations.filter((row) => row.name.includes(wanted))
        if (matches.length !== 1) return rejected('move', wanted,
          matches.length ? `没有移动：有多个地点符合「${wanted}」，请确认地点全名` : `没有移动：镇上没有叫「${wanted}」的地方`)
        if (options.userText && isMoveTargetBlocked(options.userText, { id: matches[0]!.id, name: matches[0]!.name, kind: matches[0]!.kind })) return rejected('move', wanted, '没有移动：用户没有表示自己要去该地点')
        const moved = await world.moveWithCompanion(db, {
          worldId,
          ownerId,
          actorId: options.userActorId,
          locationId: matches[0]!.id,
          companionId: options.actorId,
        })
        executed.push({ name: 'move_to_location', detail: moved.locationName })
        return report(moveOutcome(moved))
      }

      case 'give_money': {
        if (!options.userActorId) return '用户在这个世界还没有身份，没法给钱'
        const targetId = await targetActorIdByName(args.actorName)
        if (!targetId) return '没有找到这个人'
        const amount = Math.floor(num(args.amount) ?? 0)

        const result = await world.transferToActor(db, {
          worldId,
          ownerId,
          fromActorId: options.userActorId,
          toActorId: targetId,
          amount,
          memo: str(args.memo),
          idempotencyKey: world.giveMoneyIdempotencyKey(options.generationKey, { targetId, amount }),
        })
        if (!result.ok) return `没给成：${result.detail ?? '转账失败'}`
        executed.push({ name: 'give_money', detail: `${result.toName} ${amount} ${worldRow.currency}` })
        const suffix = result.replayed ? '（这笔之前已经给过，没有重复扣钱）' : ''
        return `给了 ${result.toName} ${amount} ${worldRow.currency}，你的余额 ${result.balanceAfter}${suffix}`
      }

      default:
        return `没有名为「${name}」的世界工具`    }
  }

  return {
    tools: options.companionCanLead
      ? [...TOOL_DEFS, ...(options.allowAppointmentResponse ? [APPOINTMENT_TOOL, HOUSEHOLD_TOOL, AGREEMENT_TOOL, SHOP_PROPOSAL_TOOL] : []), ...(options.allowAppointmentDraft ? [APPOINTMENT_DRAFT_TOOL] : [])].map((tool) => tool.function.name === 'move_to_location'
        ? {
          ...tool,
          function: {
            ...tool.function,
            description: tool.function.description +
              ' 两人本来就在一起、都没在上班，用户已同意同行且剧情确实在本轮抵达时，即使是你带路也要调用。' +
              '用镇子概览里的地点全名；仅提议、计划、回忆、独自前往时不要调用。',
          },
        }
        : tool)
      : TOOL_DEFS,
    call,
    labelOf: (name) => LABELS[name] ?? name,
    actions: () => [...executed],
  }
}
