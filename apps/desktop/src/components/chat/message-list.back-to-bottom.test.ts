import { describe, expect, it } from 'vitest'
import listSource from './MessageList.vue?raw'

/**
 * 回到底部：翻历史时新消息只在底部提示，不把视野拽走。
 * 关键在于区分「末尾追加」与「向上补历史」——后者也会让消息数变多。
 */
describe('回到底部与 N 条新消息', () => {
  it('贴底状态是响应式的，模板才能跟着显隐', () => {
    expect(listSource).toContain('const stickBottom = ref(true)')
    expect(listSource).not.toContain('let stickBottom = true')
  })

  it('按旧末条定位追加条数，不把补拉的历史算成新消息', () => {
    expect(listSource).toMatch(/function countAppended\(prevTailId: string \| null\): number/)
    expect(listSource).toMatch(/const index = props\.messages\.findIndex\(\(message\) => message\.id === prevTailId\)/)
    expect(listSource).toMatch(/return props\.messages\.length - index - 1/)
  })

  it('没贴底才累加，贴底时清零', () => {
    expect(listSource).toMatch(/if \(appended > 0 && !stickBottom\.value && !pendingJump\.value\) \{/)
    expect(listSource).toMatch(/newBelow\.value \+= appended/)
    expect(listSource).toMatch(/if \(stickBottom\.value && \(!props\.highlightId \|\| completedHighlight === props\.highlightId\)\) \{\s*newBelow\.value = 0/)
  })

  it('点击回到底部：置贴底、清零、平滑滚到底', () => {
    const fnAt = listSource.indexOf('function backToBottom()')
    expect(fnAt).toBeGreaterThan(-1)
    const body = listSource.slice(fnAt, fnAt + 200)
    expect(body).toContain('stickBottom.value = true')
    expect(body).toContain('newBelow.value = 0')
    expect(body).toContain('scrollToBottom(true)')
  })

  it('按钮文案随计数切换，并带读屏标签', () => {
    expect(listSource).toContain('v-if="!stickBottom || newBelow > 0"')
    expect(listSource).toContain('{{ newBelow > 0 ? `${newBelow} 条新消息` : \'回到底部\' }}')
    expect(listSource).toContain(':aria-label="newBelow > 0 ? `${newBelow} 条新消息，点击回到底部` : \'回到底部\'"')
  })

  it('切会话重置计数，避免把上一个会话的未读带过来', () => {
    const switchAt = listSource.indexOf('() => props.conversationId,')
    expect(switchAt).toBeGreaterThan(-1)
    const body = listSource.slice(switchAt, switchAt + 260)
    expect(body).toContain('newBelow.value = 0')
    expect(body).toContain('lastTailId = null')
  })
})
