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

  it('AI 对话在发起生成前就恢复贴底', () => {
    const sendAt = viewSource.indexOf('async function handleSend(')
    const aiAt = viewSource.indexOf('if (isAi.value)', sendAt)
    const after = viewSource.slice(aiAt, aiAt + 400)
    expect(after).toContain('messageList.value?.scrollToBottomOnSend()')
  })

  it('普通消息、附件、贴纸发送后都强制回底', () => {
    const calls = viewSource.match(/messageList\.value\?\.scrollToBottomOnSend\(\)/g) ?? []
    expect(calls.length).toBeGreaterThanOrEqual(4)
    expect(viewSource).not.toContain('messageList.value?.scrollToBottom(true)')
  })
})
