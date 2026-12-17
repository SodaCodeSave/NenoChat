// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import {
  charDelays,
  graphemes,
  revealAppendedText,
  splitTail,
  staggerStep,
  takeAppended,
} from './stream-reveal'

function mount(html: string): HTMLElement {
  const root = document.createElement('div')
  root.innerHTML = html
  return root
}

function delaysOf(root: HTMLElement): number[] {
  return Array.from(root.querySelectorAll<HTMLElement>('.stream-char'), (span) =>
    Number.parseFloat(span.style.animationDelay || '0'),
  )
}

function textsOf(root: HTMLElement): string[] {
  return Array.from(root.querySelectorAll<HTMLElement>('.stream-char'), (span) => span.textContent ?? '')
}

describe('按字素拆分', () => {
  it('中文逐字、代理对与组合 emoji 不被切开', () => {
    expect(graphemes('你好')).toEqual(['你', '好'])
    expect(graphemes('a😀b')).toEqual(['a', '😀', 'b'])
    expect(graphemes('👨‍👩‍👧')).toEqual(['👨‍👩‍👧'])
  })

  it('从尾部取字不会切出半个字符', () => {
    const { head, tail } = splitTail('ab😀cd', 3)
    expect(tail.join('')).toBe('😀cd')
    expect(head).toBe('ab')
  })
})

describe('错开节拍', () => {
  it('单字不延迟，少数字按常规节拍走', () => {
    expect(charDelays(1)).toEqual([0])
    expect(charDelays(4)).toEqual([0, 24, 48, 72])
  })

  it('一次来很多字时把总错开压进预算，不会积压', () => {
    for (const count of [10, 40, 200]) {
      const delays = charDelays(count)
      expect(delays[0]).toBe(0)
      expect(delays.at(-1)).toBeLessThanOrEqual(160)
      for (let index = 1; index < delays.length; index += 1) {
        expect(delays[index]!).toBeGreaterThanOrEqual(delays[index - 1]!)
      }
    }
    expect(staggerStep(200)).toBeLessThan(staggerStep(4))
  })
})

describe('新字数的记账', () => {
  it('首次见到容器不算新增，内容变短也不算', () => {
    const key = {}
    expect(takeAppended(key, '甲乙')).toBe(0)
    expect(takeAppended(key, '甲乙丙')).toBe(1)
    expect(takeAppended(key, '甲')).toBe(0)
    expect(takeAppended(key, '甲乙丙丁')).toBe(3)
  })
})

describe('Markdown 正文尾部逐字浮现', () => {
  it('首次渲染不播，避免历史消息整段晕开', () => {
    const root = mount('<p>已经存在的一段话</p>')
    expect(revealAppendedText(root, { now: 0 })).toBe(0)
    expect(root.querySelectorAll('.stream-char')).toHaveLength(0)
  })

  it('只包这一帧新增的字，正文本身不变形', () => {
    const root = mount('<p>你好</p>')
    revealAppendedText(root, { now: 0 })
    root.innerHTML = '<p>你好世界</p>'
    expect(revealAppendedText(root, { now: 0 })).toBe(2)
    expect(root.textContent).toBe('你好世界')
    expect(root.querySelectorAll('.stream-char')).toHaveLength(2)
    expect(delaysOf(root)).toEqual([0, 24])
  })

  it('空格不包 span，延迟也不会被空白吃掉', () => {
    const root = mount('<p>a</p>')
    revealAppendedText(root, { now: 0 })
    root.innerHTML = '<p>a b c</p>'
    expect(revealAppendedText(root, { now: 0 })).toBe(2)
    expect(root.textContent).toBe('a b c')
    expect(textsOf(root)).toEqual(['b', 'c'])
    // 空白也占错开节拍：a 后面依次是空格、b、空格、c
    expect(delaysOf(root)).toEqual([24, 72])
  })

  it('包裹不会破坏 Markdown 结构', () => {
    const root = mount('<p>前面 <strong>加粗</strong></p>')
    revealAppendedText(root, { now: 0 })
    root.innerHTML = '<p>前面 <strong>加粗</strong>结尾</p>'
    expect(revealAppendedText(root, { now: 0 })).toBe(2)
    expect(root.querySelector('strong')?.textContent).toBe('加粗')
    expect(root.textContent).toBe('前面 加粗结尾')
    expect(root.querySelectorAll('p .stream-char')).toHaveLength(2)
  })

  it('新增的字跨两个段落时，两段各自包上', () => {
    const root = mount('<p>甲</p><p>乙</p>')
    revealAppendedText(root, { now: 0 })
    root.innerHTML = '<p>甲新增</p><p>乙新增</p>'
    expect(revealAppendedText(root, { now: 0 })).toBe(4)
    const paragraphs = root.querySelectorAll('p')
    expect(paragraphs[0]!.querySelectorAll('.stream-char')).toHaveLength(1)
    expect(paragraphs[1]!.querySelectorAll('.stream-char')).toHaveLength(3)
  })

  it('Markdown 末尾那段换行每帧都在，不能顶掉真正的新字', () => {
    const root = document.createElement('div')
    const paragraph = document.createElement('p')
    paragraph.textContent = '你好'
    root.append(paragraph, document.createTextNode('\n'))
    revealAppendedText(root, { now: 0 })

    paragraph.textContent = '你好世界'
    expect(revealAppendedText(root, { now: 0 })).toBe(2)
    expect(textsOf(root)).toEqual(['世', '界'])
    expect(root.textContent).toBe('你好世界\n')
  })

  it('内容被整体替换时按首次处理，不整段重播', () => {
    const root = mount('<p>一段很长很长的旧内容</p>')
    revealAppendedText(root, { now: 0 })
    root.innerHTML = '<p>新</p>'
    expect(revealAppendedText(root, { now: 0 })).toBe(0)
    expect(root.querySelectorAll('.stream-char')).toHaveLength(0)
  })

  it('超大增量只包尾部，节点数有上限', () => {
    const root = mount('<p>头</p>')
    revealAppendedText(root, { now: 0 })
    root.innerHTML = `<p>头${'字'.repeat(200)}</p>`
    expect(revealAppendedText(root, { now: 0, maxChars: 20 })).toBe(20)
    expect(root.querySelectorAll('.stream-char')).toHaveLength(20)
  })

  it('延迟总量受预算约束', () => {
    const root = mount('<p></p>')
    revealAppendedText(root, { now: 0 })
    root.innerHTML = `<p>${'字'.repeat(50)}</p>`
    revealAppendedText(root, { now: 0 })
    const delays = delaysOf(root)
    expect(delays.at(-1)).toBeLessThanOrEqual(160)
  })

  it('下一帧重写时，还在淡入的字带负延迟续播', () => {
    const root = mount('<p>甲</p>')
    revealAppendedText(root, { now: 0 })
    root.innerHTML = '<p>甲乙</p>'
    expect(revealAppendedText(root, { now: 0 })).toBe(1)
    expect(textsOf(root)).toEqual(['乙'])

    // 100ms 后整段重建：乙 已播了 100ms，负延迟接着播；丙 是新字从头播
    root.innerHTML = '<p>甲乙丙</p>'
    expect(revealAppendedText(root, { now: 100 })).toBe(2)
    expect(textsOf(root)).toEqual(['乙', '丙'])
    expect(delaysOf(root)).toEqual([-100, 0])
  })

  it('淡完的字不再包，恢复成普通文本', () => {
    const root = mount('<p>甲</p>')
    revealAppendedText(root, { now: 0 })
    root.innerHTML = '<p>甲乙</p>'
    revealAppendedText(root, { now: 0 })

    // 260ms 后乙已经淡完，只剩新到的丙带动画
    root.innerHTML = '<p>甲乙丙</p>'
    expect(revealAppendedText(root, { now: 300 })).toBe(1)
    expect(textsOf(root)).toEqual(['丙'])
    expect(root.textContent).toBe('甲乙丙')
  })
})
