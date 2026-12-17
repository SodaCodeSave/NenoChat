/**
 * 流式出字的浮现：把「这一帧新出现的字」逐字包一层交给 CSS 播动画。
 *
 * 两种渲染路径共用同一套节拍：
 * - 纯文本路径按字素建 span，靠稳定的 key 让新字挂载；
 * - Markdown 走 v-html，整段 DOM 每帧重建，只能在重写后从文字流尾部找字再包一层。
 *   已经挂上但还没淡完的字会被重新包回来，并用负的 animation-delay 接着播，
 *   这样输出再快、重写再频繁，模糊也不会被下一帧清掉。
 *
 * 逐字错开的节拍按本次新增字数自适应，总错开时长封顶，
 * 这样增量再快也不会积压出一长串待播动画（那看起来就是文字瞬间全出现）。
 */

/** 相邻两字的节拍，与 index.css 的同名 token 对齐 */
const FALLBACK_STAGGER_MS = 24
/** 一次增量里所有字错开的总时长上限，与 index.css 的同名 token 对齐 */
const FALLBACK_BUDGET_MS = 160
/** 单字淡入时长，与 index.css 的同名 token 对齐 */
const FALLBACK_DURATION_MS = 260
/** 单帧最多包多少个字：超大增量只包尾部，否则一帧要造出几百个节点 */
const MAX_REVEAL_CHARS = 120

interface RevealTokens {
  stagger: number
  budget: number
  duration: number
}

let cachedTokens: RevealTokens | null = null

function readMs(value: string, fallback: number): number {
  const parsed = Number.parseFloat(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

/** 节拍的真相在 CSS token 上，这里只读一次 */
export function revealTokens(): RevealTokens {
  if (cachedTokens) return cachedTokens
  const fallback = {
    stagger: FALLBACK_STAGGER_MS,
    budget: FALLBACK_BUDGET_MS,
    duration: FALLBACK_DURATION_MS,
  }
  if (typeof window === 'undefined' || typeof getComputedStyle !== 'function') {
    cachedTokens = fallback
    return cachedTokens
  }
  const style = getComputedStyle(document.documentElement)
  cachedTokens = {
    stagger: readMs(style.getPropertyValue('--stagger-char-in'), fallback.stagger),
    budget: readMs(style.getPropertyValue('--stagger-char-budget'), fallback.budget),
    duration: readMs(style.getPropertyValue('--dur-char-in'), fallback.duration),
  }
  return cachedTokens
}

function nowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now()
  }
  return Date.now()
}

let segmenter: Intl.Segmenter | null | undefined

/** 按字素拆开：代理对与组合 emoji 都不会被切成两半 */
export function graphemes(text: string): string[] {
  if (segmenter === undefined) {
    segmenter =
      typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
        ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
        : null
  }
  if (!segmenter) return Array.from(text)
  return Array.from(segmenter.segment(text), (item) => item.segment)
}

/** 相邻字的错开步长：字少就按常规节拍，字多就把总时长压进预算 */
export function staggerStep(count: number): number {
  if (count <= 1) return 0
  const { stagger, budget } = revealTokens()
  return Math.min(stagger, budget / (count - 1))
}

/** 每个字的延迟：第一个字不延迟，最后一个字不超过总预算 */
export function charDelays(count: number): number[] {
  const step = staggerStep(count)
  const delays: number[] = []
  for (let index = 0; index < count; index += 1) delays.push(Math.round(index * step))
  return delays
}

/** 按字素从尾部取够 take 个 UTF-16 单位，返回不动的头部与逐字的尾部 */
export function splitTail(text: string, take: number): { head: string; tail: string[] } {
  const units = graphemes(text)
  let index = units.length
  let covered = 0
  while (index > 0 && covered < take) {
    index -= 1
    covered += units[index]!.length
  }
  return { head: units.slice(0, index).join(''), tail: units.slice(index) }
}

/** 结尾空白不算新字：Markdown 输出末尾的换行每帧都在，按原样计数会顶掉真正的新字 */
const TRAILING_SPACE = /\s+$/u

function visibleLength(text: string): number {
  return text.replace(TRAILING_SPACE, '').length
}

/** 还没淡完的尾部字：startAt 是它开始播的时间戳，length 是 UTF-16 长度 */
interface PendingUnit {
  startAt: number
  length: number
  animated: boolean
}

interface RevealState {
  length: number
  pending: PendingUnit[]
}

const revealStates = new WeakMap<object, RevealState>()

/**
 * 这一帧新出现了多少个字。
 * 首次见到该容器时不播动画（历史消息、刚打开设置的那一批不该整段晕开），
 * 内容变短视为整体替换，同样不播。
 */
export function takeAppended(key: object, text: string): number {
  const length = visibleLength(text)
  const state = revealStates.get(key)
  if (!state) {
    revealStates.set(key, { length, pending: [] })
    return 0
  }
  const previous = state.length
  state.length = length
  if (length < previous) state.pending = []
  return Math.max(0, length - previous)
}

function textNodesOf(root: Node): Text[] {
  const output: Text[] = []
  const visit = (node: Node): void => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === 3) output.push(child as Text)
      else if (child.nodeType === 1) visit(child)
    }
  }
  visit(root)
  return output
}

export interface RevealOptions {
  /** 单帧最多包多少个字 */
  maxChars?: number
  /** 当前时间（毫秒），测试里可注入；默认取 performance.now() */
  now?: number
}

/**
 * 把文字流尾部「这一帧新增的」与「还在淡入中的」字逐字包上动画，返回本次包了几层。
 * 还在淡入中的字用负延迟续播，跨帧重写后模糊不会断。
 */
export function revealAppendedText(root: HTMLElement, options: RevealOptions = {}): number {
  const text = root.textContent ?? ''
  const visible = text.replace(TRAILING_SPACE, '')
  const state = revealStates.get(root)
  if (!state) {
    revealStates.set(root, { length: visible.length, pending: [] })
    return 0
  }
  if (visible.length < state.length) {
    // 内容被整体替换（重新生成、切换会话）：重置，不整段重播
    state.length = visible.length
    state.pending = []
    return 0
  }

  const now = options.now ?? nowMs()
  const tokens = revealTokens()
  const appended = visible.length - state.length
  state.length = visible.length

  // 先摘掉已经淡完的字，剩下的都还在往清晰走
  let pending = state.pending.filter((unit) => unit.startAt + tokens.duration > now)

  if (appended > 0) {
    const take = Math.min(appended, options.maxChars ?? MAX_REVEAL_CHARS)
    // 增量超过上限时中间隔着没动画的字，旧尾巴对不齐，只留新尾巴
    if (appended > take) pending = []
    const slice = visible.slice(Math.max(0, visible.length - take - 4))
    const { tail } = splitTail(slice, take)
    const delays = charDelays(tail.length)
    for (const [index, unit] of tail.entries()) {
      pending.push({
        startAt: now + (delays[index] ?? 0),
        length: unit.length,
        animated: unit.trim() !== '',
      })
    }
  }

  if (pending.length === 0) {
    state.pending = []
    return 0
  }

  const totalLength = pending.reduce((sum, unit) => sum + unit.length, 0)
  const targets: Array<{ node: Text; head: string; tail: string[] }> = []
  const nodes = textNodesOf(root)
  /** 最右侧那段文字先摘掉结尾空白，新字的起点才对得上 */
  let trimming = true
  let remaining = totalLength
  for (let index = nodes.length - 1; index >= 0 && remaining > 0; index -= 1) {
    const node = nodes[index]!
    let raw = node.textContent ?? ''
    if (trimming) {
      raw = raw.replace(TRAILING_SPACE, '')
      if (raw.length === 0) continue
      trimming = false
    }
    if (raw.length === 0) continue
    const take = Math.min(raw.length, remaining)
    const { head, tail } = splitTail(raw, take)
    targets.unshift({ node, head, tail })
    remaining -= tail.reduce((sum, unit) => sum + unit.length, 0)
  }

  const collected = targets.reduce((sum, target) => sum + target.tail.length, 0)
  const offset = pending.length - collected
  const doc = root.ownerDocument
  let cursor = 0
  let wrapped = 0

  for (const target of targets) {
    const fragment = doc.createDocumentFragment()
    if (target.head) fragment.appendChild(doc.createTextNode(target.head))
    for (const unit of target.tail) {
      const entry = pending[offset + cursor]
      if (!entry || !entry.animated) {
        fragment.appendChild(doc.createTextNode(unit))
      } else {
        const span = doc.createElement('span')
        span.className = 'stream-char'
        // 可以是负值：中段进入的动画从当前位置接着播，不会重新从最糊开始
        span.style.animationDelay = `${Math.round(entry.startAt - now)}ms`
        span.textContent = unit
        fragment.appendChild(span)
        wrapped += 1
      }
      cursor += 1
    }
    target.node.parentNode?.replaceChild(fragment, target.node)
  }

  state.pending = pending
  return wrapped
}
