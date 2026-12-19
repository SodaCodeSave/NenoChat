import { describe, expect, it } from 'vitest'
import listSource from './MessageList.vue?raw'
import viewSource from '../../views/ConversationView.vue?raw'

/** 发送消息后强制回到底部：翻历史时发消息也不能停在原地 */
describe('发送消息后强制回到底部', () => {
  it('列表暴露独立的发送回底方法', () => {
    expect(listSource).toContain('function scrollToBottomOnSend(): void')
    expect(listSource).toContain('defineExpose({ scrollToBottom, scrollToBottomOnSend, jumpTo, fadeBranch })')
  })

  it('回底前清掉待跳转、补偿与新消息计数', () => {
    const fnAt = listSource.indexOf('function scrollToBottomOnSend()')
    expect(fnAt).toBeGreaterThan(-1)
    const body = listSource.slice(fnAt, fnAt + 300)
    expect(body).toContain('pendingJump.value = null')
    expect(body).toContain('pendingAnchor = null')
    expect(body).toContain('stickBottom.value = true')
    expect(body).toContain('newBelow.value = 0')
  })

  it('发送回底仍走平滑曲线', () => {
    const fnAt = listSource.indexOf('function scrollToBottomOnSend()')
    const body = listSource.slice(fnAt, fnAt + 300)
    expect(body).toContain('scrollToBottom(true)')
  })

  it('父组件持有发送回底方法的类型', () => {
    expect(viewSource).toContain('scrollToBottomOnSend: () => void')
  })

  it('乐观气泡一出现就回底，不等待 AI 预检或服务端确认', () => {
    const start = viewSource.indexOf('async function submitComposerMessage(')
    expect(start).toBeGreaterThanOrEqual(0)
    const stage = viewSource.indexOf('messages.stageSend({', start)
    const scroll = viewSource.indexOf('messageList.value?.scrollToBottomOnSend()', stage)
    expect(stage).toBeGreaterThan(start)
    expect(scroll).toBeGreaterThan(stage)
    expect(scroll).toBeLessThan(viewSource.indexOf('await ai.sendTurn(', start))
    expect(scroll).toBeLessThan(viewSource.indexOf('await messages.send(', start))
  })

  it('文字、附件、贴纸共用同一发送回底路径', () => {
    for (const handler of ['handleSend', 'handleAttachment', 'handleSticker']) {
      const start = viewSource.indexOf('async function ' + handler + '(')
      expect(start).toBeGreaterThanOrEqual(0)
      const body = viewSource.indexOf('): Promise<void> {', start)
      expect(body).toBeGreaterThan(start)
      const end = viewSource.indexOf('\n}', body)
      expect(viewSource.slice(start, end)).toContain('await submitComposerMessage(')
    }
    expect(viewSource).not.toContain('messageList.value?.scrollToBottom(true)')
  })
})
