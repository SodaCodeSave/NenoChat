import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import messageItem from '@/components/chat/MessageItem.vue?raw'
import messageList from '@/components/chat/MessageList.vue?raw'
import messageInput from '@/components/chat/MessageInput.vue?raw'
import linkCard from '@/components/chat/LinkCard.vue?raw'
import icon from '@/components/ui/Icon.vue?raw'
import conversationView from '@/views/ConversationView.vue?raw'
import loginForm from '@/components/auth/LoginForm.vue?raw'
import conversationList from '@/components/layout/ConversationList.vue?raw'
import momentsComposer from '@/components/moments/MomentsComposer.vue?raw'
import newChatDialog from '@/components/layout/NewChatDialog.vue?raw'

/** CSS 走不了 ?raw（会被当样式模块吃掉），直接读源文件 */
const styles = readFileSync(new URL('./index.css', import.meta.url), 'utf8')

/** 取某个选择器块的花括号内容，断言配色只在对应主题里生效 */
function block(source: string, selector: string): string {
  const start = source.indexOf(`${selector} {`)
  if (start === -1) return ''
  return source.slice(start, source.indexOf('}', start))
}

describe('层级不靠边框', () => {
  it('底色不用纯白，浅色走 f5f5f3 / fcfcfb', () => {
    const light = block(styles, ':root')
    expect(light).toContain('--surface: #fcfcfb')
    expect(light).toContain('--surface-2: #f5f5f3')
    expect(light).not.toContain('--surface: #ffffff')
  })

  it('暗色走 0b0b0a / 151515 / 1a1a19 / 20201e 四档', () => {
    const dark = block(styles, '.dark')
    expect(dark).toContain('--surface: #151515')
    expect(dark).toContain('--surface-2: #1a1a19')
    expect(dark).toContain('--surface-3: #20201e')
    expect(dark).toContain('--rail: #0b0b0a')
  })

  it('整套样式里没有纯黑底色', () => {
    expect(styles).not.toContain('#000')
    expect(styles).not.toContain('rgb(0 0 0')
  })

  it('输入框外壳不再画边框，只留明度分层', () => {
    expect(messageInput).toContain('class="field-shell relative"')
    expect(messageInput).toContain("capsule ? 'field-shell-capsule rounded-[22px]' : 'rounded-xl'")
    expect(messageInput).not.toContain('focus-within:border-accent')
  })
})

describe('输入框聚焦', () => {
  it('前景面是纯白，静息只有一层软投影', () => {
    // 抬升面统一走 --raised：浅色纯白、暗色 #20201e，两套主题都是浮起方向
    expect(block(styles, ':root')).toContain('--raised: #ffffff')
    expect(block(styles, ':root')).toContain('--field-bg: var(--raised)')
    expect(block(styles, ':root')).toContain('--field-shadow:')
    expect(styles).toMatch(/\.field-shell\s*\{[^}]*box-shadow: var\(--field-shadow\)/)
  })

  it('暗色的抬升面比画布亮，不会跟在浅色里一样取反', () => {
    expect(block(styles, '.dark')).toContain('--raised: #20201e')
    expect(block(styles, '.dark')).toContain('--field-bg: var(--raised)')
  })

  it('聚焦套一圈灰环并把投影加重，不加 outline', () => {
    expect(styles).toContain('--field-ring:')
    expect(styles).toContain('--field-shadow-focus:')
    expect(styles).toMatch(/\.field-shell:focus-within\s*\{[^}]*outline: none/)
    expect(styles).toMatch(
      /\.field-shell:focus-within\s*\{[^}]*0 0 0 1px var\(--field-ring\)[^}]*var\(--field-shadow-focus\)/,
    )
  })

  it('散落的手写输入框也走同一套双环', () => {
    for (const source of [loginForm, conversationList, momentsComposer, newChatDialog]) {
      expect(source).not.toContain('focus:border-accent')
    }
    expect(conversationList).toContain('field-shell h-10 w-full rounded-xl')
  })
})

describe('暗色字重补偿', () => {
  it('暗色下整套字重降 40', () => {
    const dark = block(styles, '.dark')
    expect(dark).toContain('--font-weight-normal: 360')
    expect(dark).toContain('--font-weight-medium: 460')
    expect(dark).toContain('--font-weight-semibold: 560')
  })
})

describe('流式出字', () => {
  it('单字 260ms、相邻错开 24ms、总错开封顶 160ms、模糊要停留得够久', () => {
    expect(styles).toContain('--dur-char-in: 260ms')
    expect(styles).toContain('--stagger-char-in: 24ms')
    expect(styles).toContain('--stagger-char-budget: 160ms')
    expect(styles).toContain('--ease-char-in: cubic-bezier(0.2, 0.6, 0.3, 1)')
    expect(styles).toMatch(/@keyframes neno-char-in[\s\S]*blur\(10px\)[\s\S]*blur\(5px\)[\s\S]*blur\(0\)/)
  })

  it('生成中不画闪烁光标，模糊出字本身就是反馈', () => {
    expect(messageItem).not.toContain('typing-caret')
    expect(styles).not.toContain('.typing-caret')
  })

  it('逐字成块，已经稳定下来的字不重播', () => {
    expect(messageItem).toContain('const streamPieces = computed<StreamPiece[]>')
    expect(messageItem).toContain(':style="piece.delay ? { animationDelay: piece.delay } : undefined"')
    // 稳定段整体渲染，不逐字拆，也就不会重播
    expect(messageItem).toContain("pieces.push({ key: 'settled', text: content.slice(0, settled), delay: null })")
    // 逐字段按字在原文里的偏移做 key，新增的字必然重新挂载
    expect(messageItem).toContain('key: `c${offset}`')
  })

  it('Markdown 正文同样逐字浮现：v-html 落地后再包尾部新字', () => {
    expect(messageItem).toContain('ref="markdownBody"')
    expect(messageItem).toContain('revealAppendedText(el)')
    expect(messageItem).toContain("{ flush: 'post' }")
    // 挂载时记基线，流式的第一批字才不会被当成「已经存在」
    expect(messageItem).toContain("takeAppended(el, el.textContent ?? '')")
  })

  it('逐字 span 不许是内联块，否则拉丁词会从中间断行', () => {
    const rule = block(styles, '.stream-char')
    expect(rule).toContain('animation: neno-char-in')
    expect(rule).not.toContain('display: inline-block')
  })
})

describe('新消息入场', () => {
  it('收发各有一套弹簧入场，依靠 token 统一收口', () => {
    expect(styles).toContain('--dur-msg: 480ms')
    expect(styles).toContain('--ease-msg-spring: linear(')
    expect(styles).toMatch(/@keyframes neno-msg-row-send[\s\S]*translate3d\(60px, 16px, 0\)/)
    expect(styles).toMatch(/@keyframes neno-msg-row-receive[\s\S]*translate3d\(-60px, 16px, 0\)/)
    expect(styles).toMatch(/\.msg-enter-send\s*\{[^}]*var\(--ease-msg-spring\)/)
    expect(styles).toMatch(/\.msg-enter-receive\s*\{[^}]*var\(--ease-msg-spring\)/)
  })

  it('按发送方选入场方向，流式正文落库后不重播整行', () => {
    expect(messageList).toContain("? 'msg-enter-send'")
    expect(messageList).toContain(": 'msg-enter-receive'")
    expect(messageList).toContain('ai.consumeStreamedMessage(message.id)')
    expect(messageItem).toContain('class="animate-fade-in py-0.5 text-[13px] text-muted italic"')
    expect(messageItem).toContain(':key="statusLabel"')
    expect(messageItem).toContain('class="animate-fade-in text-[11px]"')
  })
})

describe('排版细节', () => {
  it('行内图标压 1/8 em 对齐中心', () => {
    expect(styles).toMatch(/\.inline-icon\s*\{\s*vertical-align: -0\.125em/)
    expect(icon).toContain('class="inline-icon shrink-0"')
  })

  it('悬浮按钮里的图标才回弹，方向图标轻转、其余放大', () => {
    expect(styles).toContain(
      ":where(button, a, [role='button']):hover .inline-icon.icon-motion-rotate",
    )
    expect(styles).toContain(
      ":where(button, a, [role='button']):hover .inline-icon.icon-motion-scale",
    )
    expect(styles).toMatch(/@keyframes icon-nudge-rotate\s*\{[\s\S]*?rotate\(var\(--icon-turn\)\)/)
    expect(styles).toMatch(/@keyframes icon-nudge-scale\s*\{[\s\S]*?scale\(var\(--icon-pop\)\)/)
    expect(styles).toContain('icon-nudge-rotate var(--icon-motion-time)')
    expect(styles).toContain('icon-nudge-scale var(--icon-motion-time)')
    expect(styles).toContain('prefers-reduced-motion: reduce')
  })

  it('缩小与左滑动效也纳入悬浮回弹并支持减少动态', () => {
    expect(styles).toContain(
      ":where(button, a, [role='button']):hover .inline-icon.icon-motion-shrink",
    )
    expect(styles).toContain(
      ":where(button, a, [role='button']):hover .inline-icon.icon-motion-slide-left",
    )
    expect(styles).toMatch(/@keyframes icon-nudge-shrink\s*\{[\s\S]*?scale\(var\(--icon-dip\)\)/)
    expect(styles).toMatch(/@keyframes icon-nudge-slide-left\s*\{[\s\S]*?translateX\(calc\(var\(--icon-slide\) \* -1\)\)/)
    expect(icon).toContain("motion?: 'rotate' | 'scale' | 'shrink' | 'slide-left'")
    expect(icon).toContain('props.motion ?? (directionalIcons.has(props.name)')
  })

  it('数字锁等宽，正文不留孤字', () => {
    expect(styles).toContain('font-variant-numeric: tabular-nums')
    expect(styles).toContain('text-wrap: pretty')
    expect(messageItem).toContain('text-pretty')
  })
})

describe('折叠与弹簧', () => {
  it('总结面板用 grid 0fr → 1fr 过渡，不靠 JS 量高度', () => {
    expect(linkCard).toContain("grid-rows-[0fr]")
    expect(linkCard).toContain("grid-rows-[1fr]")
    expect(linkCard).toContain('transition-[grid-template-rows]')
  })

  it('过阻尼曲线单调不回弹，欠阻尼曲线收尾有微弹', () => {
    const firm = /--ease-spring-firm: linear\(\s*([^)]+)\)/.exec(styles)?.[1]
    const soft = /--ease-spring-soft: linear\(\s*([^)]+)\)/.exec(styles)?.[1]
    const parse = (value?: string) =>
      (value ?? '').split(',').map((point) => Number(point.trim()))

    const firmPoints = parse(firm)
    const softPoints = parse(soft)

    expect(firmPoints.every((point) => point <= 1)).toBe(true)
    for (let index = 1; index < firmPoints.length; index += 1) {
      expect(firmPoints[index]!).toBeGreaterThanOrEqual(firmPoints[index - 1]!)
    }
    expect(Math.max(...softPoints)).toBeGreaterThan(1.1)
    expect(softPoints[softPoints.length - 1]).toBe(1)
  })

  it('拖拽遮罩弹入、点赞与对勾用弹簧曲线', () => {
    expect(conversationView).toContain('<Transition name="drag-veil">')
    expect(styles).toMatch(/\.drag-veil-enter-active[\s\S]*--ease-spring-firm/)
    expect(styles).toMatch(/\.like-tap\s*\{[\s\S]*--ease-spring-soft/)
    expect(styles).toMatch(/\.check-pop\s*\{[\s\S]*--ease-spring-soft/)
    expect(messageItem).toContain('check-pop absolute')
  })
})

describe('反馈自熄', () => {
  it('复制后的对勾 2.5s 自动淡出', () => {
    expect(conversationView).toContain("showToast('已复制', { icon: 'check', duration: 2500 })")
    expect(conversationView).toMatch(/toastTimer = window\.setTimeout\([\s\S]*?options\?\.duration \?\? 1800/)
  })
})
