import { reactive } from 'vue'
import { copyToClipboard } from '@/api/error-display'
import { isTauri } from '@/platform/device'

/** 右键菜单的场景：输入框编辑 / 选中文字 / 图片 / 链接 */
export type ContextMenuKind = 'editable' | 'selection' | 'image' | 'link'

export interface ContextMenuPayload {
  x: number
  y: number
  kind: ContextMenuKind
  /** 输入框场景下被右键的元素 */
  editable: HTMLElement | null
  /** 选中文字 / 图片地址 / 链接地址 */
  text: string
  /** 图片的文件名，另存为时用 */
  fileName: string
}

export interface ContextMenuState extends ContextMenuPayload {
  visible: boolean
}

interface ContextMenuStore {
  state: ContextMenuState
  open: (payload: ContextMenuPayload) => void
  close: () => void
  copy: (text: string) => Promise<boolean>
  /** 剪切输入框选中内容：先复制再删除，返回是否成功写入剪贴板 */
  cut: (editable: HTMLElement) => Promise<boolean>
  /** 读取剪贴板并插入输入框光标处 */
  paste: (editable: HTMLElement) => Promise<boolean>
  undo: (editable: HTMLElement) => Promise<boolean>
  selectAll: (editable: HTMLElement) => void
  /** 静态文本的全选：选中包含选区的文本节点所在元素 */
  selectTextAll: () => void
  copyImage: (url: string) => Promise<boolean>
  saveImage: (url: string, fileName: string) => Promise<boolean>
  openLink: (url: string) => Promise<boolean>
}

const EDITABLE_SELECTOR = 'input, textarea, [contenteditable="true"]'

/** 可右键编辑的文本输入类型，排除按钮/复选框之类没有文本语义的控件 */
const TEXT_INPUT_TYPES = new Set([
  'text', 'search', 'url', 'tel', 'email', 'password', 'number', 'date',
  'datetime-local', 'month', 'week', 'time',
])

/** 可安全交给外部程序打开的协议 */
const SAFE_LINK_PROTOCOLS = new Set(['http:', 'https:', 'mailto:'])

const initialState = (): ContextMenuState => ({
  visible: false,
  x: 0,
  y: 0,
  kind: 'editable',
  editable: null,
  text: '',
  fileName: '',
})

const state = reactive<ContextMenuState>(initialState())

/** 右键落在哪个可编辑元素上；非文本控件不算 */
export function findEditable(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Element)) return null
  const el = target.closest<HTMLElement>(EDITABLE_SELECTOR)
  if (!el) return null
  if (el instanceof HTMLInputElement && !TEXT_INPUT_TYPES.has(el.type)) return null
  return el
}

/** 当前选中的文字，折叠选区返回空串 */
export function selectedText(): string {
  return window.getSelection()?.toString() ?? ''
}

/** 右键位置是否落在选区里，避免别处残留的选区被误当成这次的选择 */
export function hasSelectionAt(target: EventTarget | null): boolean {
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed || !selection.toString().trim()) return false
  if (!(target instanceof Node)) return false
  try {
    return selection.getRangeAt(0).intersectsNode(target)
  } catch {
    return false
  }
}

/** 按右键落点判定该弹哪种菜单；优先级：输入框 > 选中文字 > 图片 > 链接 > 无 */
export function resolveContextMenu(
  target: EventTarget | null,
): Omit<ContextMenuPayload, 'x' | 'y'> | null {
  const editable = findEditable(target)
  if (editable) return { kind: 'editable', editable, text: '', fileName: '' }

  if (hasSelectionAt(target)) {
    return { kind: 'selection', editable: null, text: selectedText(), fileName: '' }
  }

  const img = imageInfo(target)
  if (img.url) return { kind: 'image', editable: null, text: img.url, fileName: img.fileName }

  const href = linkHref(target)
  if (href) return { kind: 'link', editable: null, text: href, fileName: '' }

  return null
}

/**
 * 桌面端接管右键菜单：一律拦掉浏览器原生菜单，按右键落点弹出应用自己的菜单。
 * 未命中任何场景时放行事件，让消息/会话/世界卡片自己的右键菜单照常工作。
 */
export function installContextMenuCapture(): void {
  const mobile = window.matchMedia('(max-width: 767px)')
  document.addEventListener(
    'contextmenu',
    (event) => {
      if (mobile.matches) return
      event.preventDefault()
      const resolved = resolveContextMenu(event.target)
      if (!resolved) return
      // 自定义菜单已接管，阻止同一落点上的业务菜单重复弹出
      event.stopPropagation()
      useContextMenu().open({ ...resolved, x: event.clientX, y: event.clientY })
    },
    { capture: true, passive: false },
  )
}

/** 右键链接的地址，限定安全协议 */
export function linkHref(target: EventTarget | null): string {
  if (!(target instanceof Element)) return ''
  const anchor = target.closest<HTMLAnchorElement>('a[href]')
  if (!anchor) return ''
  const href = anchor.getAttribute('href') ?? ''
  return safeExternalUrl(href) ?? ''
}

/** 右键图片的地址与文件名 */
export function imageInfo(target: EventTarget | null): { url: string; fileName: string } {
  if (!(target instanceof Element)) return { url: '', fileName: '' }
  const img = target.closest<HTMLImageElement>('img[src]')
  if (!img) return { url: '', fileName: '' }
  const url = img.currentSrc || img.src
  return { url, fileName: fileNameFromUrl(url, img.alt) }
}

/** 从地址末段取文件名，缺失时用兜底名 */
export function fileNameFromUrl(url: string, fallback = ''): string {
  try {
    const last = new URL(url, window.location.href).pathname.split('/').pop() ?? ''
    if (last) return decodeURIComponent(last)
  } catch {
    /* 非法地址直接走兜底名 */
  }
  return fallback || 'image'
}

/** 只放行外部程序能安全处理的协议 */
export function safeExternalUrl(url: string): string | null {
  try {
    const parsed = new URL(url, window.location.href)
    return SAFE_LINK_PROTOCOLS.has(parsed.protocol) ? parsed.href : null
  } catch {
    return null
  }
}

/** 输入框的选区范围 */
export function editableRange(el: HTMLElement): { start: number; end: number } {
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    return { start: el.selectionStart ?? 0, end: el.selectionEnd ?? 0 }
  }
  return { start: 0, end: 0 }
}

function editableValue(el: HTMLElement): string {
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return el.value
  return el.textContent ?? ''
}

function setEditableValue(el: HTMLElement, value: string, start: number, end: number): void {
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    const next = el.value.slice(0, start) + value + el.value.slice(end)
    el.value = next
    const cursor = start + value.length
    el.setSelectionRange(cursor, cursor)
    // 手动改值不会触发 v-model，补一个 input 事件
    el.dispatchEvent(new Event('input', { bubbles: true }))
    return
  }
  el.focus()
  document.execCommand('delete')
  document.execCommand('insertText', false, value)
}

function useContextMenu(): ContextMenuStore {
  const open = (payload: ContextMenuPayload): void => {
    Object.assign(state, payload, { visible: true })
  }
  const close = (): void => {
    state.visible = false
  }

  const cut = async (editable: HTMLElement): Promise<boolean> => {
    const { start, end } = editableRange(editable)
    const value = editableValue(editable).slice(start, end)
    if (!value) return false
    const copied = await copyToClipboard(value)
    if (!copied) return false
    setEditableValue(editable, '', start, end)
    return true
  }

  const paste = async (editable: HTMLElement): Promise<boolean> => {
    let text: string
    try {
      text = await navigator.clipboard.readText()
    } catch {
      return false
    }
    if (!text) return false
    const { start, end } = editableRange(editable)
    setEditableValue(editable, text, start, end)
    return true
  }

  const undo = async (editable: HTMLElement): Promise<boolean> => {
    editable.focus()
    try {
      const ok = document.execCommand('undo')
      if (!ok) return false
      editable.dispatchEvent(new Event('input', { bubbles: true }))
      return true
    } catch {
      return false
    }
  }

  const selectAll = (editable: HTMLElement): void => {
    if (editable instanceof HTMLInputElement || editable instanceof HTMLTextAreaElement) {
      editable.focus()
      editable.select()
      return
    }
    const range = document.createRange()
    range.selectNodeContents(editable)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
  }

  const selectTextAll = (): void => {
    const selection = window.getSelection()
    const node = selection?.anchorNode
    if (!node) return
    const container = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement
    if (!container) return
    const range = document.createRange()
    range.selectNodeContents(container)
    selection?.removeAllRanges()
    selection?.addRange(range)
  }

  const copyImage = async (url: string): Promise<boolean> => {
    try {
      const response = await fetch(url)
      const blob = await response.blob()
      if (typeof ClipboardItem === 'undefined') return false
      await navigator.clipboard.write([new ClipboardItem({ [blob.type || 'image/png']: blob })])
      return true
    } catch {
      return false
    }
  }

  const saveImage = async (url: string, fileName: string): Promise<boolean> => {
    const { saveImageFile } = await import('@/platform/save-image')
    try {
      const response = await fetch(url)
      const blob = await response.blob()
      const result = await saveImageFile(fileName, blob)
      return result !== null
    } catch {
      return false
    }
  }

  const openLink = async (url: string): Promise<boolean> => {
    const safe = safeExternalUrl(url)
    if (!safe) return false
    try {
      if (isTauri()) {
        const { openUrl } = await import('@tauri-apps/plugin-opener')
        await openUrl(safe)
      } else {
        window.open(safe, '_blank', 'noopener')
      }
      return true
    } catch {
      return false
    }
  }

  return {
    state,
    open,
    close,
    copy: copyToClipboard,
    cut,
    paste,
    undo,
    selectAll,
    selectTextAll,
    copyImage,
    saveImage,
    openLink,
  }
}

export { useContextMenu }
