/**
 * 「我要去某个地方」「我要买某个东西」的识别。
 *
 * 为什么不交给模型：模型十次里会有一两次只是嘴上答应，位置不动、钱不扣；
 * 而位置与账目一旦和聊天内容不一致，整条 World 的可信度就没了。
 * 这里用确定性规则兜住最常见的中文说法，模型愿意调工具仍然优先。
 *
 * 规则只做保守匹配：必须同时出现「动词 + 地名/商品名」，且前面没有否定词。
 */

export interface IntentPlace {
  id: string
  name: string
  kind: string
}

/** 地名之外，用户更可能说的口语说法 */
function aliasesOf(place: IntentPlace): string[] {
  const out = new Set<string>()
  const name = place.name

  if (name.includes('咖啡')) {
    out.add('咖啡')
    out.add('咖啡馆')
    out.add('咖啡厅')
  }
  if (name.includes('便利') || name.includes('超市')) {
    out.add('便利店')
    out.add('超市')
  }
  if (name.includes('餐') || name.includes('饭')) {
    out.add('餐厅')
    out.add('饭馆')
  }
  if (place.kind === 'home') {
    out.add('公寓')
    out.add('家')
    out.add('住处')
  }
  if (name.length >= 3) out.add(name.slice(-3))
  if (name.length >= 2) out.add(name.slice(-2))

  // 单字关键词太容易误伤（「街」「店」），只有「家」例外：
  // 「回家」是口语里最常见的说法，且前面必须带动词才认
  return [...out].filter((word) => (word.length >= 2 || (place.kind === 'home' && word === '家')) && word !== name)
}

const GO_VERBS = ['去', '到', '往', '回', '过去', '来', '走']

const NEGATIONS = ['不想', '不去', '别去', '不用去', '不要去', '没必要去', '不是去']

/** 引语、假设和明确由别人独自执行的行动不能移动用户。 */
const FUTURE_TRAVEL = /明天|后天|明早|明晚|下(?:一)?(?:周|星期|礼拜|个星期|个礼拜|个月)|改天|稍后|过会儿|等会儿|待会儿|晚点|到时候|下次/u

function explicitlyDeferred(before: string): boolean {
  return FUTURE_TRAVEL.test(before) && !/(?:现在|这就|立即|马上|立刻)/u.test(before)
}

export function isDeferredWorldMove(content: string): boolean {
  const actions = movementClauses(content).flatMap((clause) => {
    const verb = /(?:过去|回家|出门|去|到(?!时候)|往|回(?!头)|走)/u.exec(clause)
    return verb ? [clause.slice(0, verb.index)] : []
  })
  return actions.length > 0 && actions.every(explicitlyDeferred)
}

function moveClauseAllowed(clause: string, before: string): boolean {
  if (explicitlyDeferred(before)) return false
  if (/如果|假如|要是|倘若|假设/.test(clause)) return false
  if (NEGATIONS.some((word) => before.includes(word.replace(/去$/, '')) || before.includes(word))) return false
  const subject = before.match(/(?:我们|咱们|我俩|我|你们|你|他|她|他们|她们)(?!的)/g)?.at(-1)
  if (subject && /^(?:你|你们|他|她|他们|她们)$/.test(subject)) {
    // 「你带我去」「你陪我去」明确包含用户。
    if (!/(?:带|领|陪|送|拉|牵)(?:着)?我/.test(before)) return false
  }
  return true
}

function movementClauses(content: string): string[] {
  return content.replace(/“[^”]*(?:”|$)|「[^」]*(?:」|$)|『[^』]*(?:』|$)|‘[^’]*(?:’|$)|"[^"]*(?:"|$)|`[^`]*(?:`|$)/g, ' ')
    .split(/[，,。！？!?；;：:\n]/u)
}

/** 仅用于禁止工具和回家兜底：本轮明确在说别人独自移动。 */
export function isOtherOnlyMove(content: string): boolean {
  const clauses = movementClauses(content)
  const other = /(?:你们|你|他们|她们|他|她)(?!的)[^，。！？；]{0,16}(?:去|到|往|回|走)/
  const included = /(?:我们|咱们|我俩|我(?:要|想|先|也|去|回|走)|(?:带|领|陪|送|拉|牵)(?:着)?我)/
  return clauses.some((clause) => other.test(clause) && !included.test(clause)) &&
    !clauses.some((clause) => included.test(clause) && /(?:去|到|往|回|走)/.test(clause))
}

/** 找出用户要去的地点；每个目的地只检查其所在分句。 */
export function detectMoveTarget(content: string, places: IntentPlace[]): IntentPlace | null {
  let best: { place: IntentPlace; weight: number } | null = null
  for (const clause of movementClauses(content)) {
    for (const place of places) {
      for (const keyword of [place.name, ...aliasesOf(place)]) {
        let index = clause.indexOf(keyword)
        while (index >= 0) {
          const before = clause.slice(0, index)
          const nearby = before.slice(-6)
          if (GO_VERBS.some((verb) => nearby.includes(verb)) && moveClauseAllowed(clause, before)) {
            if (!best || keyword.length > best.weight) best = { place, weight: keyword.length }
          }
          index = clause.indexOf(keyword, index + keyword.length)
        }
      }
    }
  }
  return best?.place ?? null
}

/** 目的地明确出现在本轮行动中但不属于用户时，拒绝模型替用户移动。 */
export function isMoveTargetBlocked(content: string, place: IntentPlace): boolean {
  const mentioned = [place.name, ...aliasesOf(place)].some((keyword) => {
    let index = content.indexOf(keyword)
    while (index >= 0) {
      if (GO_VERBS.some((verb) => content.slice(Math.max(0, index - 6), index).includes(verb))) return true
      index = content.indexOf(keyword, index + keyword.length)
    }
    return false
  })
  return mentioned && !detectMoveTarget(content, [place])
}

/* ------------------------------- 购买 ------------------------------- */

export interface IntentProduct {
  id: string
  name: string
  price: number
  /** null 表示不限量 */
  stock: number | null
  onSale: boolean
}

export interface PurchaseIntent {
  product: IntentProduct
  quantity: number
}

/** 表示「我要这个东西」的动词；都要求紧跟商品名，避免整句乱命中 */
const BUY_VERBS = ['买', '要', '来', '拿', '带走', '打包', '续']

/** 动词前出现这些字就是「不买」，不要成交 */
const NEGATION_CHARS = ['不', '没', '别', '甭', '勿', '莫']

/** 这些字出现在动词前，说明在说别人，不是用户自己要买 */
const THIRD_PERSON_CHARS = ['他', '她', '它', '们']

/** 量词的顺序：先剥数量，再剥单位 */
const UNIT_CHARS = ['瓶', '杯', '罐', '包', '袋', '盒', '份', '个', '块', '根', '支', '碗', '碟', '听', '箱', '桶', '壶', '串']

const CN_DIGITS: Record<string, number> = {
  零: 0,
  一: 1,
  二: 2,
  两: 2,
  俩: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
}

/** 「两三瓶」「十二瓶」「2瓶」都认；认不出就是 1 */
function parseQuantity(text: string): number {
  const arabic = text.match(/^(\d+)/)
  if (arabic) return Math.max(1, Number(arabic[1]))

  if (text.startsWith('十')) {
    const rest = CN_DIGITS[text.slice(1, 2)] ?? 0
    return Math.max(1, 10 + rest)
  }
  if (text.length >= 2 && text[1] === '十') {
    const head = CN_DIGITS[text.slice(0, 1)] ?? 1
    const tail = CN_DIGITS[text.slice(2, 3)] ?? 0
    return Math.max(1, head * 10 + tail)
  }
  const single = CN_DIGITS[text.slice(0, 1)]
  return single && single > 0 ? single : 1
}

const CUT_CHARS = /[，。！？、,.!?；;：:…~～\s（）()「」“”"']/

/** 从动词之后截出「数量 + 单位 + 商品名」，返回商品名与数量 */
function readObjectAfter(content: string, from: number): { noun: string; quantity: number } | null {
  let raw = ''
  let stoppedAt = content.length
  for (let i = from; i < content.length && raw.length < 12; i++) {
    const char = content[i]!
    // 「买 2 瓶」这种带空格的写法：空格本身不算内容
    if (char === ' ') continue
    if (CUT_CHARS.test(char)) {
      stoppedAt = i
      break
    }
    // 「买点东西」「买些零食」里的量词不是数量，先跳过
    if (raw.length === 0 && (char === '点' || char === '些')) continue
    if (raw.length === 0 && char === '了') continue
    raw += char
  }
  if (!raw) return null
  // 带疑问的话不是下单：「要一瓶水？」「买水吗」
  const terminator = content.slice(stoppedAt, stoppedAt + 2)
  if (/[?？]/.test(raw) || raw.includes('吗') || /^[?？]/.test(terminator)) return null

  let quantity = 1
  let rest = raw
  for (let round = 0; round < 3; round++) {
    const before = rest
    const digits = rest.match(/^(\d+|[零一二两俩三四五六七八九十]+)/)
    const amount = digits?.[1]
    if (amount) {
      quantity = parseQuantity(amount)
      rest = rest.slice(amount.length)
    }
    rest = rest.trimStart()
    if (rest.startsWith('装')) rest = rest.slice(1)
    const unit = UNIT_CHARS.find((char) => rest.startsWith(char))
    if (unit) rest = rest.slice(unit.length)
    // 这一轮什么都没剥掉，再循环也是空转
    if (rest === before) break
  }
  // 句尾语气词不算商品名的一部分：「拿一瓶水吧」→ 水
  const noun = rest
    .replace(/^[的个]/, '')
    .replace(/[吧呢啊哦嘛呗呀啦哈]+$/, '')
    .trim()
  if (!noun) return null
  return { noun, quantity }
}

/** 商品名匹配：全名最优，其次包含关系；单字只认「名字里含这个字」 */
function scoreProduct(product: IntentProduct, noun: string): number {
  if (product.name === noun) return 100
  if (noun.length >= 2 && product.name.includes(noun)) return 60 + noun.length
  if (product.name.length >= 2 && noun.includes(product.name)) return 50 + product.name.length
  if (noun.length === 1 && product.name.includes(noun)) return 30
  return 0
}

/**
 * 找出用户这一句要买的东西。
 * 只在「动词 + 商品名」同时成立时命中，疑问、否定、说别人都不算。
 */
export function detectPurchaseIntent(content: string, products: IntentProduct[]): PurchaseIntent | null {
  if (products.length === 0) return null

  // 按出现位置从前往后排：一句里点两样时，先成交前面那一样，
  // 免得「先来个蛋糕，再来杯拿铁」被后一个更精确的名字盖掉
  const hits: Array<{ verb: string; index: number }> = []
  for (const verb of BUY_VERBS) {
    let index = content.indexOf(verb)
    while (index >= 0) {
      hits.push({ verb, index })
      index = content.indexOf(verb, index + verb.length)
    }
  }
  hits.sort((a, b) => a.index - b.index || b.verb.length - a.verb.length)

  for (const hit of hits) {
    // 「拿铁」里的「拿」是商品名的第一个字，不是动词——照动词读会拆出「铁」
    if (products.some((product) => content.startsWith(product.name, hit.index))) continue

    const before = content.slice(Math.max(0, hit.index - 2), hit.index)
    const blocked =
      NEGATION_CHARS.some((char) => before.includes(char)) ||
      THIRD_PERSON_CHARS.some((char) => before.endsWith(char))
    if (blocked) continue

    const parsed = readObjectAfter(content, hit.index + hit.verb.length)
    if (!parsed) continue

    let best: { product: IntentProduct; score: number } | null = null
    for (const product of products) {
      const score = scoreProduct(product, parsed.noun)
      if (score > 0 && (!best || score > best.score)) best = { product, score }
    }
    if (best) return { product: best.product, quantity: parsed.quantity }
  }

  return null
}
