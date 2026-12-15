<script setup lang="ts">
/**
 * 网格揭示：生成中显示分裂网格，图片到达后逐步揭示成照片
 * 移植自 https://www.rareui.com/components/gridreveal（Rare UI，MIT with Commons Clause）
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { prefersReducedMotion } from '@/composables/motion'

const props = withDefaults(
  defineProps<{
    src?: string | null
    alt?: string
    progress?: number
    aspect?: number
    caption?: string
    estimatedDuration?: number
    className?: string
    style?: Record<string, string | number>
  }>(),
  {
    src: null,
    alt: '',
    aspect: 1,
    estimatedDuration: 6000,
    className: '',
  },
)

const emit = defineEmits<{
  (e: 'reveal-complete'): void
  (e: 'error'): void
}>()

const CELLS = 180
const OPENING_CELLS = 4
const HOLD = 0.9
const WAIT_CAP = 0.72
const LAST_SPLIT = 0.92
const MORPH = 0.055
const SAMPLE = 128
const COLOR_MS = 420
const GUTTER_FROM = 0.35
const GUTTER_TO = 0.75
const PHOTO_FROM = 0.93

type Cell = {
  x: number
  y: number
  w: number
  h: number
  r: number
  g: number
  b: number
  tone: number
  detail: number
  splitAt: number
  parent: Cell | null
  kids: [Cell, Cell] | null
}

type Sums = {
  n: number
  r: number
  g: number
  b: number
  l: number
  l2: number
}

type Patch = {
  x: number
  y: number
  w: number
  h: number
  r: number
  g: number
  b: number
  tone: number
}

type Scene = {
  ctx: CanvasRenderingContext2D
  root: Cell
  width: number
  height: number
  scale: number
  dark: boolean
  clock: number
  split: number
  fade: number
  hasColors: boolean
  image: HTMLImageElement | null
}

const clamp01 = (n: number): number => (n > 0 ? (n < 1 ? n : 1) : 0)
const mix = (a: number, b: number, t: number): number => a + (b - a) * t
const easeOut = (t: number): number => 1 - Math.pow(1 - t, 3)

function smoothstep(a: number, b: number, x: number): number {
  const t = clamp01((x - a) / (b - a))
  return t * t * (3 - 2 * t)
}

function selfPaced(elapsed: number, duration: number): number {
  const span = duration > 0 ? duration : 1
  return HOLD * (1 - Math.exp(-elapsed / span))
}

function hash(x: number, y: number, z: number): number {
  const n = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453
  return n - Math.floor(n)
}

function makeCell(x: number, y: number, w: number, h: number, parent: Cell | null): Cell {
  return {
    x,
    y,
    w,
    h,
    r: 0,
    g: 0,
    b: 0,
    tone: hash(x + 3.1, y + 1.7, w * 31.7),
    detail: 0,
    splitAt: 0,
    parent,
    kids: null,
  }
}

function buildTree(aspect: number): { root: Cell; branches: Cell[] } {
  const root = makeCell(0, 0, 1, 1, null)
  const leaves: Cell[] = [root]
  const branches: Cell[] = []

  while (leaves.length < CELLS) {
    let pick = 0
    let widest = -1
    for (let i = 0; i < leaves.length; i++) {
      const c = leaves[i]
      const area = c.w * aspect * c.h * (1 + 0.12 * hash(c.x, c.y, 7.3))
      if (area > widest) {
        widest = area
        pick = i
      }
    }

    const parent = leaves.splice(pick, 1)[0]
    const wide = parent.w * aspect >= parent.h
    const half = wide ? parent.w / 2 : parent.h / 2
    const a = wide
      ? makeCell(parent.x, parent.y, half, parent.h, parent)
      : makeCell(parent.x, parent.y, parent.w, half, parent)
    const b = wide
      ? makeCell(parent.x + half, parent.y, half, parent.h, parent)
      : makeCell(parent.x, parent.y + half, parent.w, half, parent)

    parent.kids = [a, b]
    branches.push(parent)
    leaves.push(a, b)
  }

  const opening = OPENING_CELLS - 1
  const rest = Math.max(1, branches.length - opening)
  branches.forEach((cell, i) => {
    cell.splitAt = i < opening ? -MORPH : (LAST_SPLIT * (i - opening + 1)) / rest
  })

  return { root, branches }
}

function measureTree(root: Cell, pixels: Uint8ClampedArray, size: number): void {
  const gather = (cell: Cell): Sums => {
    let s: Sums

    if (cell.kids) {
      const a = gather(cell.kids[0])
      const b = gather(cell.kids[1])
      s = {
        n: a.n + b.n,
        r: a.r + b.r,
        g: a.g + b.g,
        b: a.b + b.b,
        l: a.l + b.l,
        l2: a.l2 + b.l2,
      }
    } else {
      s = { n: 0, r: 0, g: 0, b: 0, l: 0, l2: 0 }
      const x0 = Math.round(cell.x * size)
      const y0 = Math.round(cell.y * size)
      const x1 = Math.max(x0 + 1, Math.round((cell.x + cell.w) * size))
      const y1 = Math.max(y0 + 1, Math.round((cell.y + cell.h) * size))

      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const i = (y * size + x) * 4
          const r = pixels[i]
          const g = pixels[i + 1]
          const b = pixels[i + 2]
          const l = 0.299 * r + 0.587 * g + 0.114 * b
          s.n++
          s.r += r
          s.g += g
          s.b += b
          s.l += l
          s.l2 += l * l
        }
      }
    }

    const n = s.n || 1
    cell.r = s.r / n
    cell.g = s.g / n
    cell.b = s.b / n
    cell.detail = Math.max(0, s.l2 / n - (s.l / n) * (s.l / n))
    return s
  }

  gather(root)
}

function orderByDetail(branches: Cell[], openedBefore: number): void {
  const pending = branches.filter((c) => c.splitAt > openedBefore)
  if (pending.length < 2) return

  const slots = pending.map((c) => c.splitAt).sort((a, b) => a - b)
  const queue = pending.filter((c) => !c.parent || c.parent.splitAt <= openedBefore)

  let next = 0
  while (queue.length && next < slots.length) {
    let pick = 0
    for (let i = 1; i < queue.length; i++) {
      if (queue[i].detail > queue[pick].detail) pick = i
    }
    const cell = queue.splice(pick, 1)[0]
    cell.splitAt = slots[next++]
    for (const kid of cell.kids ?? []) {
      if (kid.kids) queue.push(kid)
    }
  }
}

function coverRect(iw: number, ih: number, w: number, h: number) {
  const s = Math.max(w / iw, h / ih)
  return { dx: (w - iw * s) / 2, dy: (h - ih * s) / 2, dw: iw * s, dh: ih * s }
}

function greyOf(tone: number, dark: boolean, clock: number): number {
  return (dark ? 30 : 228) + tone * 13 + Math.sin(clock * 1.5 + tone * 6.28) * 3
}

function drawScene(s: Scene): void {
  const { ctx, root, width, height, split } = s
  const tint = s.hasColors ? s.fade : 0
  const shade = (grey: number, target: number): number => Math.round(mix(grey, target, tint))
  const base = greyOf(root.tone, s.dark, s.clock)

  ctx.fillStyle = `rgb(${Math.round(shade(base, root.r) * 0.92)},${Math.round(
    shade(base, root.g) * 0.92,
  )},${Math.round(shade(base, root.b) * 0.92)})`
  ctx.fillRect(0, 0, width, height)

  const soft = 1 - smoothstep(GUTTER_FROM, GUTTER_TO, split)
  const gutter = s.scale * soft
  const rounded = soft > 0.01 && typeof ctx.roundRect === 'function'

  const paint = (p: Patch): void => {
    const x = Math.round(p.x)
    const y = Math.round(p.y)
    const w = Math.round(p.x + p.w) - x
    const h = Math.round(p.y + p.h) - y

    const onLeft = x <= 0
    const onTop = y <= 0
    const onRight = x + w >= width
    const onBottom = y + h >= height

    const left = onLeft ? 0 : gutter
    const top = onTop ? 0 : gutter
    const innerW = w - left - (onRight ? 0 : gutter)
    const innerH = h - top - (onBottom ? 0 : gutter)
    if (innerW <= 0 || innerH <= 0) return

    const grey = greyOf(p.tone, s.dark, s.clock)
    ctx.fillStyle = `rgb(${shade(grey, p.r)},${shade(grey, p.g)},${shade(grey, p.b)})`

    if (rounded) {
      const radius = Math.min(innerW, innerH) * 0.12 * soft
      ctx.beginPath()
      ctx.roundRect(x + left, y + top, innerW, innerH, [
        !onLeft && !onTop ? radius : 0,
        !onRight && !onTop ? radius : 0,
        !onRight && !onBottom ? radius : 0,
        !onLeft && !onBottom ? radius : 0,
      ])
      ctx.fill()
    } else {
      ctx.fillRect(x + left, y + top, innerW, innerH)
    }
  }

  const walk = (cell: Cell, p: Patch): void => {
    if (!cell.kids || split < cell.splitAt) {
      paint(p)
      return
    }
    const t = easeOut(clamp01((split - cell.splitAt) / MORPH))
    for (const kid of cell.kids) {
      walk(kid, {
        x: mix(p.x, kid.x * width, t),
        y: mix(p.y, kid.y * height, t),
        w: mix(p.w, kid.w * width, t),
        h: mix(p.h, kid.h * height, t),
        r: mix(p.r, kid.r, t),
        g: mix(p.g, kid.g, t),
        b: mix(p.b, kid.b, t),
        tone: mix(p.tone, kid.tone, t),
      })
    }
  }

  walk(root, {
    x: 0,
    y: 0,
    w: width,
    h: height,
    r: root.r,
    g: root.g,
    b: root.b,
    tone: root.tone,
  })

  if (!s.image) return
  const photo = s.hasColors ? smoothstep(PHOTO_FROM, 1, split) * s.fade : s.fade
  if (photo <= 0.002) return

  const fit = coverRect(s.image.naturalWidth, s.image.naturalHeight, width, height)
  ctx.globalAlpha = photo
  ctx.drawImage(s.image, fit.dx, fit.dy, fit.dw, fit.dh)
  ctx.globalAlpha = 1
}

function readAverages(el: HTMLImageElement, root: Cell, branches: Cell[], at: number): boolean {
  const buffer = document.createElement('canvas')
  buffer.width = SAMPLE
  buffer.height = SAMPLE
  const ctx = buffer.getContext('2d', { willReadFrequently: true })
  if (!ctx) return false

  const fit = coverRect(el.naturalWidth, el.naturalHeight, SAMPLE, SAMPLE)
  ctx.drawImage(el, fit.dx, fit.dy, fit.dw, fit.dh)

  try {
    measureTree(root, ctx.getImageData(0, 0, SAMPLE, SAMPLE).data, SAMPLE)
    orderByDetail(branches, at)
    return true
  } catch {
    return false
  }
}

/**
 * 已经揭示完成的图片源。按 src 记住，切走再回来（组件重新挂载）时直接显示终态，
 * 避免每次进入历史对话都把整段分裂动画重播一遍。
 * sessionStorage 让刷新页面后也不重播；只在本标签页会话内存活，不污染别的窗口。
 */
const SETTLED_KEY = 'nenochat.grid-reveal-settled'
const SETTLED_LIMIT = 500

function loadSettled(): Set<string> {
  try {
    const raw = sessionStorage.getItem(SETTLED_KEY)
    const list: unknown = raw ? JSON.parse(raw) : []
    return new Set(Array.isArray(list) ? list.filter((item): item is string => typeof item === 'string').slice(-SETTLED_LIMIT) : [])
  } catch {
    return new Set()
  }
}

const settledSources = loadSettled()

function markSettled(source: string): void {
  if (!source || settledSources.has(source)) return
  settledSources.add(source)
  const bounded = [...settledSources].slice(-SETTLED_LIMIT)
  settledSources.clear()
  bounded.forEach((item) => settledSources.add(item))
  try {
    sessionStorage.setItem(SETTLED_KEY, JSON.stringify(bounded))
  } catch {
    /* 隐私模式下写不进去，内存缓存仍生效 */
  }
}

const frameRef = ref<HTMLDivElement | null>(null)
const canvasRef = ref<HTMLCanvasElement | null>(null)
const reduce = ref(false)
const finished = ref(false)
const ratio = computed(() =>
  Number.isFinite(props.aspect) && (props.aspect ?? 0) > 0 ? props.aspect ?? 1 : 1,
)

let teardownCurrent: (() => void) | null = null

function init(): void {
  teardownCurrent?.()
  teardownCurrent = null
  const source = props.src ?? ''
  // 历史图片：揭示动画已经看过，本轮只落到终态，不再从头分裂
  const instant = Boolean(source) && settledSources.has(source)
  finished.value = instant

  const canvas = canvasRef.value
  const frame = frameRef.value
  if (!canvas || !frame) return
  const ctx = canvas.getContext('2d')
  if (!ctx) return

  const { root, branches } = buildTree(ratio.value)
  const scene: Scene = {
    ctx,
    root,
    width: 0,
    height: 0,
    scale: 1,
    dark: false,
    clock: 0,
    split: 0,
    fade: 0,
    hasColors: false,
    image: null,
  }

  let loadedAt = -1
  let cancelled = false

  const render = (split: number, now: number): void => {
    scene.dark = document.documentElement.classList.contains('dark')
    scene.split = split
    scene.fade = loadedAt < 0 ? 0 : smoothstep(0, COLOR_MS, now - loadedAt)
    drawScene(scene)
  }

  const repaint = (): void => {
    if (!reduce.value && !instant) return render(scene.split, performance.now())
    const settled = loadedAt < 0 ? performance.now() : loadedAt + COLOR_MS
    render(scene.image ? 1 : WAIT_CAP, settled)
  }

  const resize = (): void => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const rect = frame.getBoundingClientRect()
    const w = Math.max(1, Math.round(rect.width * dpr))
    const h = Math.max(1, Math.round(rect.height * dpr))
    scene.scale = dpr
    if (w === scene.width && h === scene.height) return
    scene.width = w
    scene.height = h
    canvas.width = w
    canvas.height = h
    repaint()
  }

  resize()
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : null
  observer?.observe(frame)

  const load = (url: string, withCors: boolean): void => {
    const el = new Image()
    if (withCors) el.crossOrigin = 'anonymous'
    el.decoding = 'async'
    el.onload = () => {
      if (cancelled) return
      if (!el.naturalWidth || !el.naturalHeight) {
        emit('error')
        return
      }
      scene.image = el
      loadedAt = performance.now()
      scene.hasColors = readAverages(el, root, branches, scene.split)
      if (reduce.value || instant) {
        finished.value = true
        // 记住这张图已经揭示过，之后切会话或刷新再挂载时不再重播
        markSettled(source)
        emit('reveal-complete')
        repaint()
      }
    }
    el.onerror = () => {
      if (cancelled) return
      if (withCors) load(url, false)
      else emit('error')
    }
    el.src = url
  }

  if (props.src) load(props.src, true)

  if (reduce.value || instant) {
    repaint()
    teardownCurrent = () => {
      cancelled = true
      observer?.disconnect()
    }
    return
  }

  let frameId = 0
  let last = 0
  let elapsed = 0
  let eased = 0
  let split = 0
  let fired = false
  let stopped = false
  let visible = true

  const tick = (now: number): void => {
    frameId = requestAnimationFrame(tick)
    if (!last) last = now
    const dt = Math.min((now - last) / 1000, 0.05)
    last = now
    elapsed += dt
    scene.clock = elapsed

    const ready = scene.image !== null
    const paced = props.progress === undefined
    let target: number

    if (ready) target = 1
    else if (paced) target = selfPaced(elapsed * 1000, props.estimatedDuration ?? 6000)
    else target = Math.min(clamp01(props.progress ?? 0), HOLD)

    eased += (target - eased) * (1 - Math.exp(-dt * 5.5))
    const wanted = Math.min(eased, ready ? 1 : WAIT_CAP)
    split += (wanted - split) * (1 - Math.exp(-dt * 4))
    render(split, now)

    if (!fired && ready && eased > 0.995 && now - loadedAt > COLOR_MS) {
      fired = true
      finished.value = true
      // 播完即落账，之后同一张图再次挂载直接显示终态
      markSettled(source)
      emit('reveal-complete')
    }

    if (fired && split > 0.9995) {
      render(1, now)
      stopped = true
      cancelAnimationFrame(frameId)
    }
  }

  const start = (): void => {
    if (stopped) return
    last = 0
    cancelAnimationFrame(frameId)
    frameId = requestAnimationFrame(tick)
  }

  const visibility =
    typeof IntersectionObserver === 'function'
      ? new IntersectionObserver(
          ([entry]) => {
            if (entry.isIntersecting === visible) return
            visible = entry.isIntersecting
            if (visible) start()
            else cancelAnimationFrame(frameId)
          },
          { rootMargin: '150px' },
        )
      : null
  visibility?.observe(frame)

  start()

  teardownCurrent = () => {
    cancelled = true
    cancelAnimationFrame(frameId)
    observer?.disconnect()
    visibility?.disconnect()
  }
}

let mediaQuery: MediaQueryList | null = null
let attributeObserver: MutationObserver | null = null

function syncReducedMotion(): void {
  reduce.value = prefersReducedMotion()
}

watch(() => [props.src, ratio.value, reduce.value] as const, init)

onMounted(() => {
  syncReducedMotion()
  mediaQuery = window.matchMedia('(prefers-reduced-motion: reduce)')
  mediaQuery.addEventListener('change', syncReducedMotion)
  attributeObserver = new MutationObserver(syncReducedMotion)
  attributeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-reduce-motion'],
  })
  init()
})

onBeforeUnmount(() => {
  teardownCurrent?.()
  mediaQuery?.removeEventListener('change', syncReducedMotion)
  attributeObserver?.disconnect()
})
</script>

<template>
  <div
    ref="frameRef"
    data-slot="grid-reveal"
    :class="['relative w-full overflow-hidden rounded-2xl bg-surface [corner-shape:squircle]', props.className]"
    :style="{ aspectRatio: ratio, ...(props.style ?? {}) }"
  >
    <canvas
      ref="canvasRef"
      class="block h-full w-full"
      :role="props.alt ? 'img' : undefined"
      :aria-label="props.alt || undefined"
      :aria-hidden="props.alt ? undefined : true"
    />
    <Transition name="grid-reveal-fade">
      <div
        v-if="props.caption && !finished"
        class="pointer-events-none absolute bottom-3 left-3 flex h-6 items-center overflow-hidden bg-black/45 px-2.5 backdrop-blur-md"
        style="border-radius: 9999px"
      >
        <span
          class="grid-reveal-caption-text block whitespace-nowrap text-[11px] font-medium leading-6"
          :class="{ 'is-static': reduce }"
        >{{ props.caption }}</span>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.grid-reveal-caption-text {
  background-image: linear-gradient(
    90deg,
    rgba(255, 255, 255, 0.5) 40%,
    rgba(255, 255, 255, 0.98) 50%,
    rgba(255, 255, 255, 0.5) 60%
  );
  background-size: 250% 100%;
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
  animation: grid-reveal-shimmer 1.6s ease-in-out 0.5s infinite;
}

.grid-reveal-caption-text.is-static {
  background-image: none;
  color: rgba(255, 255, 255, 0.75);
  animation: none;
}

@keyframes grid-reveal-shimmer {
  0% {
    background-position: 105% 0;
  }
  82%,
  100% {
    background-position: -5% 0;
  }
}

.grid-reveal-fade-enter-active,
.grid-reveal-fade-leave-active {
  transition: opacity 0.28s cubic-bezier(0.4, 0, 0.2, 1);
}

.grid-reveal-fade-enter-from,
.grid-reveal-fade-leave-to {
  opacity: 0;
}
</style>
