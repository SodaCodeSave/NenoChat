// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  fileNameFromUrl,
  findEditable,
  hasSelectionAt,
  imageInfo,
  linkHref,
  resolveContextMenu,
  safeExternalUrl,
  useContextMenu,
} from './use-context-menu'

afterEach(() => {
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

describe('右键目标识别', () => {
  it('输入框与多行文本算可编辑，非文本控件不算', () => {
    const text = document.createElement('input')
    text.type = 'text'
    const area = document.createElement('textarea')
    const checkbox = document.createElement('input')
    checkbox.type = 'checkbox'
    const rich = document.createElement('div')
    rich.setAttribute('contenteditable', 'true')
    document.body.append(text, area, checkbox, rich)

    expect(findEditable(text)).toBe(text)
    expect(findEditable(area)).toBe(area)
    expect(findEditable(rich)).toBe(rich)
    expect(findEditable(checkbox)).toBeNull()
  })

  it('从子元素右键也能找到外层的输入框', () => {
    const label = document.createElement('label')
    const area = document.createElement('textarea')
    label.appendChild(area)
    document.body.appendChild(label)
    expect(findEditable(area)).toBe(area)
  })

  it('图片取当前地址并从地址末段推文件名', () => {
    const img = document.createElement('img')
    img.src = 'https://example.com/files/%E7%BE%8E%E5%A5%B3.png'
    document.body.appendChild(img)
    const info = imageInfo(img)
    expect(info.url).toContain('example.com/files')
    expect(info.fileName).toBe('美女.png')
  })

  it('链接只接受安全协议', () => {
    const good = document.createElement('a')
    good.href = 'https://example.com/a'
    const evil = document.createElement('a')
    evil.href = 'javascript:alert(1)'
    document.body.append(good, evil)

    expect(linkHref(good)).toContain('https://example.com/a')
    expect(linkHref(evil)).toBe('')
    expect(safeExternalUrl('javascript:alert(1)')).toBeNull()
    expect(safeExternalUrl('mailto:a@b.com')).toBe('mailto:a@b.com')
  })

  it('文件名缺失时用 alt 兜底', () => {
    expect(fileNameFromUrl('https://x/y/', '备用')).toBe('备用')
  })

  it('只有右键落在选区里才算选中文字', () => {
    const paragraph = document.createElement('p')
    paragraph.textContent = '一段可以被选中的文字'
    const other = document.createElement('p')
    other.textContent = '别处'
    document.body.append(paragraph, other)

    const range = document.createRange()
    range.selectNodeContents(paragraph)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)

    expect(hasSelectionAt(paragraph.firstChild)).toBe(true)
    expect(hasSelectionAt(other)).toBe(false)
    selection?.removeAllRanges()
  })
})

describe('右键场景判定', () => {
  it('空白区域返回 null，交给业务菜单', () => {
    const div = document.createElement('div')
    document.body.appendChild(div)
    expect(resolveContextMenu(div)).toBeNull()
  })

  it('输入框优先于图片', () => {
    const area = document.createElement('textarea')
    const img = document.createElement('img')
    img.src = 'https://x/a.png'
    area.appendChild(img)
    expect(resolveContextMenu(img)?.kind).toBe('editable')
  })

  it('图片优先于链接', () => {
    const anchor = document.createElement('a')
    anchor.href = 'https://x'
    const img = document.createElement('img')
    img.src = 'https://x/a.png'
    anchor.appendChild(img)
    expect(resolveContextMenu(img)?.kind).toBe('image')
  })

  it('链接返回安全地址', () => {
    const anchor = document.createElement('a')
    anchor.href = 'https://x/page'
    document.body.appendChild(anchor)
    const resolved = resolveContextMenu(anchor)
    expect(resolved?.kind).toBe('link')
    expect(resolved?.text).toContain('https://x/page')
  })
})

describe('右键菜单动作', () => {
  it('复制写入剪贴板', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(globalThis, 'navigator', {
      value: { clipboard: { writeText } },
      configurable: true,
    })
    const menu = useContextMenu()
    expect(await menu.copy('要复制的文字')).toBe(true)
    expect(writeText).toHaveBeenCalledWith('要复制的文字')
  })

  it('剪切先复制再删除输入框选中内容，并触发 input', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(globalThis, 'navigator', {
      value: { clipboard: { writeText } },
      configurable: true,
    })
    const area = document.createElement('textarea')
    area.value = '甲乙丙'
    document.body.appendChild(area)
    area.setSelectionRange(0, 2)

    const menu = useContextMenu()
    const onInput = vi.fn()
    area.addEventListener('input', onInput)
    expect(await menu.cut(area)).toBe(true)
    expect(writeText).toHaveBeenCalledWith('甲乙')
    expect(area.value).toBe('丙')
    expect(onInput).toHaveBeenCalled()
  })

  it('粘贴把剪贴板内容插入光标处', async () => {
    const readText = vi.fn().mockResolvedValue('粘贴内容')
    Object.defineProperty(globalThis, 'navigator', {
      value: { clipboard: { readText } },
      configurable: true,
    })
    const area = document.createElement('textarea')
    area.value = '前后'
    document.body.appendChild(area)
    area.setSelectionRange(1, 1)

    const menu = useContextMenu()
    expect(await menu.paste(area)).toBe(true)
    expect(area.value).toBe('前粘贴内容后')
  })

  it('无剪贴板读取权限时粘贴返回失败', async () => {
    Object.defineProperty(globalThis, 'navigator', {
      value: { clipboard: { readText: vi.fn().mockRejectedValue(new Error('denied')) } },
      configurable: true,
    })
    const area = document.createElement('textarea')
    const menu = useContextMenu()
    expect(await menu.paste(area)).toBe(false)
  })
})
