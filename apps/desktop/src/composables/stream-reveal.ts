/**
 * 流式出字的浮现：把「这一帧新出现的字」逐字包一层交给 CSS 播动画。
 *
 * 两种渲染路径共用同一套节拍：
 * - 纯文本路径按字素建 span，靠稳定的 key 让新字挂载；
 * - Markdown 走 v-html，整段 DOM 每帧重建，只能等重写完成后从文字流尾部倒着找新字再包一层。
 *
 * 逐字错开的节拍按本次新增字数自适应，总错开时长封顶，
 * 这样增量再快也不会积压出一长串待播动画（那看起来就是文字瞬间全出现）。
 */

/** 相邻两字的节拍，与 index.css 的同名 token 对齐 */
const FALLBACK_STAGGER_MS = 30
/** 一次增量里所有字错开的总时长上限，与 index.css 的同名 token 对齐 */
const FALLBACK_BUDGET_MS = 120
/** 单帧最多包多少个字：超大增量只包尾部，否则一帧要造出几百个节点 */
const MAX_REVEAL_CHARS = 120

interface RevealTokens {
  stagger: number
  budget: number
}

let cachedTokens: RevealTokens | null = null

function readMs(value: string, fallback: number): number {
  const parsed = Number.parseFloat(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

/** 节拍的真相在 CSS token 上，这里只读一次 */
export function revealTokens(): RevealTokens {
  if (cachedTokens) return cachedTokens
  const fallback = { stagger: FALLBACK_STAGGER_MS, budget: FALLBACK_BUDGET_MS }
  if (typeof window === 'undefined' || typeof getComputedStyle !== 'function') {
    cachedTokens = fallback
    return cachedTokens
  }
  const style = getComputedStyle(document.documentElement)
  cachedTokens = {
    stagger: readMs(style.getPropertyValue('--stagger-char-in'), fallback.stagger),
    budget: readMs(style.getPropertyValue('--stagger-char-budget'), fallback.budget),
  }
  return cachedTokens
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

const seenLength = new WeakMap<object, number>()

/** 结尾空白不算新字：Markdown 输出末尾的换行每帧都在，按原样计数会顶掉真正的新字 */
const TRAILING_SPACE = /\s+$/u

function visibleLength(text: string): number {
  return text.replace(TRAILING_SPACE, '').length
}

/**
 * 这一帧新出现了多少个字。
 * 首次见到该容器时不播动画（历史消息、刚打开设置的那一批不该整段晕开），
 * 内容变短视为整体替换，同样不播。
 */
export function takeAppended(key: object, text: string): number {
  const length = visibleLength(text)
  const previous = seenLength.get(key)
  seenLength.set(key, length)
  if (previous === undefined) return 0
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
}

/**
 * 把刚追加到文字流尾部的字逐字包上动画，返回实际包了多少个字。
 * 空白不包（看不见，还平白多出节点）。
 */
export function revealAppendedText(root: HTMLElement, options: RevealOptions = {}): number {
  const text = root.textContent ?? ''
  const appended = takeAppended(root, text)
  if (appended <= 0) return 0

  let remaining = Math.min(appended, options.maxChars ?? MAX_REVEAL_CHARS)
  const targets: Array<{ node: Text; take: number; head: string; tail: string[] }> = []
  const nodes = textNodesOf(root)
  /** 最右侧那段文字先摘掉结尾空白，新字的起点才对得上 */
  let trimming = true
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
    targets.unshift({ node, take, head, tail })
    remaining -= tail.reduce((sum, unit) => sum + unit.length, 0)
  }
  if (targets.length === 0) return 0

  const delays = charDelays(targets.reduce((sum, item) => sum + item.tail.length, 0))
  const doc = root.ownerDocument
  let cursor = 0
  let wrapped = 0

  for (const target of targets) {
    const fragment = doc.createDocumentFragment()
    if (target.head) fragment.appendChild(doc.createTextNode(target.head))
    for (const unit of target.tail) {
      if (unit.trim() === '') {
        fragment.appendChild(doc.createTextNode(unit))
        continue
      }
      const span = doc.createElement('span')
      span.className = 'stream-char'
      span.style.animationDelay = `${delays[cursor] ?? 0}ms`
      span.textContent = unit
      fragment.appendChild(span)
      cursor += 1
      wrapped += 1
    }
    target.node.parentNode?.replaceChild(fragment, target.node)
  }

  return wrapped
}
