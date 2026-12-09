import type { WorldDefinitionLocation } from './definition'

/**
 * 地图布局规则。
 *
 * 画布固定 1000×860（与地图视图的 viewBox 一致），地点是矩形：
 * 拖拽时按 10px 吸附，保存前必须过 `layoutIssues`——重叠的方块在界面上没法看，
 * 也会让「谁在这个地点」这类查询变得含糊。
 */

export const LAYOUT = {
  width: 1000,
  height: 860,
  /** 两个地点之间至少留这么多像素 */
  gap: 8,
  minW: 120,
  minH: 90,
  /** 拖拽吸附粒度 */
  snap: 10,
} as const

export interface LayoutRect {
  key: string
  name: string
  x: number
  y: number
  w: number
  h: number
}

export interface LayoutIssue {
  key: string
  reason: string
}

export function snapToGrid(value: number): number {
  return Math.round(value / LAYOUT.snap) * LAYOUT.snap
}

function overlaps(a: LayoutRect, b: LayoutRect, gap: number): boolean {
  return (
    a.x < b.x + b.w + gap &&
    b.x < a.x + a.w + gap &&
    a.y < b.y + b.h + gap &&
    b.y < a.y + a.h + gap
  )
}

/** 检查每个方块是否在画布内、尺寸是否够用、彼此是否重叠 */
export function layoutIssues(locations: LayoutRect[]): LayoutIssue[] {
  const issues: LayoutIssue[] = []

  for (const rect of locations) {
    if (rect.w < LAYOUT.minW || rect.h < LAYOUT.minH) {
      issues.push({ key: rect.key, reason: `「${rect.name}」太小了，宽至少 ${LAYOUT.minW}、高至少 ${LAYOUT.minH}` })
      continue
    }
    if (rect.x < 0 || rect.y < 0 || rect.x + rect.w > LAYOUT.width || rect.y + rect.h > LAYOUT.height) {
      issues.push({ key: rect.key, reason: `「${rect.name}」超出地图边界` })
    }
  }

  for (let i = 0; i < locations.length; i += 1) {
    for (let j = i + 1; j < locations.length; j += 1) {
      const a = locations[i]!
      const b = locations[j]!
      if (overlaps(a, b, LAYOUT.gap)) {
        issues.push({ key: a.key, reason: `「${a.name}」和「${b.name}」压在一起了` })
      }
    }
  }

  return issues
}

/**
 * 一键整理：按行列网格重排所有地点，营业场所排在上面、住处在下面。
 * 拖乱了、或者生成结果重叠时用它复位。
 */
export function autoArrange(locations: WorldDefinitionLocation[]): WorldDefinitionLocation[] {
  if (locations.length === 0) return []

  const ordered = [...locations].sort((a, b) => {
    const rank = (kind: string): number => (kind === 'business' ? 0 : kind === 'public' ? 2 : 1)
    return rank(a.kind) - rank(b.kind)
  })

  const cols = Math.max(1, Math.min(ordered.length, Math.ceil(Math.sqrt(ordered.length))))
  const rows = Math.ceil(ordered.length / cols)
  const cellW = Math.floor((LAYOUT.width - LAYOUT.gap * (cols + 1)) / cols)
  const cellH = Math.floor((LAYOUT.height - LAYOUT.gap * (rows + 1)) / rows)

  return ordered.map((location, index) => {
    const col = index % cols
    const row = Math.floor(index / cols)
    return {
      ...location,
      x: LAYOUT.gap + col * (cellW + LAYOUT.gap),
      y: LAYOUT.gap + row * (cellH + LAYOUT.gap),
      w: cellW,
      h: cellH,
    }
  })
}
