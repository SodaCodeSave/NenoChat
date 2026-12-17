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

function mountStreaming(content: string, markdown = true): Harness {
  const pinia = createPinia()
  if (!markdown) useUiStore(pinia).setAiMarkdown(false)

  const message = reactive({
    id: 'm1',
    conversationId: 'c1',
    senderId: 'ai',
    senderType: SenderType.Ai,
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
