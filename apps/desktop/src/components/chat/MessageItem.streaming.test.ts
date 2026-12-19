// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { createApp, h, nextTick, reactive, type App } from 'vue'
import { createPinia } from 'pinia'
import { SenderType, type Message } from '@nenochat/shared'
import MessageItem from './MessageItem.vue'
import { useUiStore } from '@/stores/ui'

let app: App | null = null
const host = document.createElement('div')
document.body.appendChild(host)

interface Harness {
  message: Message
  flush: () => Promise<void>
}

function mountStreaming(content: string, markdown = true, sceneActions = false, senderType: Message['senderType'] = SenderType.Ai): Harness {
  const pinia = createPinia()
  if (!markdown) useUiStore(pinia).setAiMarkdown(false)

  const message = reactive({
    id: 'm1',
    conversationId: 'c1',
    senderId: 'ai',
    senderType,
    type: 'text',
    content,
    seq: 1,
    createdAt: 0,
    updatedAt: 0,
  }) as Message

  app = createApp({
    render: () =>
      h(MessageItem, {
        message,
        senderName: 'AI',
        isOwn: false,
        showHeader: true,
        streaming: true,
        sceneActions,
      }),
  })
  app.use(pinia)
  app.mount(host)

  return {
    message,
    async flush() {
      await nextTick()
      await nextTick()
    },
  }
}

function actions(): string {
  return Array.from(host.querySelectorAll('.scene-action'), (node) => node.textContent).join('')
}

function chars(): string[] {
  return Array.from(host.querySelectorAll<HTMLElement>('.stream-char'), (node) => node.textContent ?? '')
}

afterEach(() => {
  app?.unmount()
  app = null
  host.innerHTML = ''
  localStorage.clear()
})

/** 流式 Markdown 按节拍落地，等一拍再 flush */
async function waitMarkdownFrame(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 80))
}

describe('流式正文逐字浮现', () => {
  it('挂载即出字不报错：setup 期不能先于 store 初始化读状态', () => {
    expect(() => mountStreaming('你好')).not.toThrow()
    expect(host.textContent).toContain('你好')
  })

  it('Markdown 开启时，挂载即出的首批字也逐字浮现，尾部新增的字接着播', async () => {
    const { message, flush } = mountStreaming('你好')
    await flush()
    expect(chars()).toEqual(['你', '好'])

    message.content = '你好世界'
    await waitMarkdownFrame()
    await flush()
    expect(host.textContent).toContain('你好世界')
    expect(chars()).toEqual(['你', '好', '世', '界'])

    // 下一帧整段重写，上一帧还在淡入的字一起续播，模糊不会被清掉
    message.content = '你好世界，今天'
    await waitMarkdownFrame()
    await flush()
    expect(chars()).toEqual(['你', '好', '世', '界', '，', '今', '天'])
    expect(host.querySelector('.typing-caret')).toBeNull()
  })

  it('带 Markdown 语法时，包裹不破坏渲染结果', async () => {
    const { message, flush } = mountStreaming('**加粗**')
    await flush()
    message.content = '**加粗**后面'
    await waitMarkdownFrame()
    await flush()
    expect(host.querySelector('.ai-md')?.textContent).toContain('加粗后面')
    expect(chars()).toEqual(['加', '粗', '后', '面'])
  })

  it('Markdown 关闭时走逐字 span，稳定段不重播', async () => {
    const { message, flush } = mountStreaming('a', false)
    await flush()
    expect(host.querySelector('.ai-md')).toBeNull()
    expect(chars()).toEqual(['a'])
    expect(host.querySelector('.typing-caret')).toBeNull()

    message.content = 'ab'
    await flush()
    expect(chars()).toEqual(['b'])
  })
})

describe('场景模式的动作展示', () => {
  it.each([false, true])('Markdown=%s 只在成对动作后应用样式，保持原文', async (markdown) => {
    const { message, flush } = mountStreaming('你好，*挥', markdown, true)
    await flush()
    expect(actions()).toBe('')
    expect(host.querySelector('.msg-text')?.textContent).toBe('你好，*挥')

    message.content = '你好，*挥挥手* 今天很开心'
    await waitMarkdownFrame()
    await flush()
    expect(actions()).toBe('挥挥手')
    expect(host.querySelector('.msg-text')?.textContent).toBe('你好，挥挥手 今天很开心')
    expect(message.content).toBe('你好，*挥挥手* 今天很开心')

    message.content += '。'
    await waitMarkdownFrame()
    await flush()
    expect(actions()).toBe('挥挥手')
    expect(host.querySelector('.msg-text')?.textContent).toBe('你好，挥挥手 今天很开心。')
  })

  it.each([false, true])('Markdown=%s 保留代码、转义和非动作语法', async (markdown) => {
    const { flush } = mountStreaming('2 * 3 **强调** ***强调*** `*代码*` \\*原样\\* _斜体_ *微笑*', markdown, true)
    await flush()
    expect(actions()).toBe('微笑')
    expect(host.querySelector('.msg-text')?.textContent).toContain('*代码*')
    expect(host.querySelector('.msg-text')?.textContent).toContain('2 * 3')
  })

  it('普通聊天与用户消息不会应用场景动作样式', async () => {
    const daily = mountStreaming('*微笑*', true)
    await daily.flush()
    expect(actions()).toBe('')
    app?.unmount()
    const own = mountStreaming('*挥手*', false, true, SenderType.User)
    await own.flush()
    expect(actions()).toBe('')
    expect(host.querySelector('.msg-text')?.textContent).toBe('*挥手*')
  })
})
