import { describe, expect, it } from 'vitest'
import listSource from './MessageList.vue?raw'
import viewSource from '../../views/ConversationView.vue?raw'

/**
 * 未读分隔线：进入会话时快照已读位置，画在第一条新消息之前。
 * 标记已读会把游标清零，所以快照必须在 markRead 之前取。
 */
describe('未读分隔线', () => {
  it('进入会话先快照已读位置，再推进已读', () => {
    expect(viewSource).toContain('const unreadAfterSeq = ref<number | null>(null)')
    expect(viewSource).toMatch(
      /unreadAfterSeq\.value =\s*before && \(before\.unreadCount \?\? 0\) > 0 \? \(before\.myLastReadSeq \?\? 0\) : null/,
    )
    // 源码可能是 CRLF，比对前统一换行符，否则 indexOf 找不到
    const flat = viewSource.replace(/\r\n/g, '\n')
    const snapshotAt = flat.indexOf('unreadAfterSeq.value =\n    before &&')
    const markReadAt = flat.indexOf('await conversations.markRead(id, last.seq)')
    expect(snapshotAt).toBeGreaterThan(-1)
    expect(markReadAt).toBeGreaterThan(snapshotAt)
  })

  it('历史定位完成前不把列表末条当作已读', () => {
    expect(viewSource).toContain('if (!focusId && last && conversationId.value === id)')
    expect(listSource).toContain('!props.highlightId || completedHighlight === props.highlightId')
    expect(listSource).toContain('if (props.highlightId === id) completedHighlight = id')
  })

  it('没有未读时不画线', () => {
    expect(viewSource).toContain(':unread-after-seq="unreadAfterSeq"')
  })

  it('分隔线只插一次，跟在日期分隔之后', () => {
    expect(listSource).toContain("output.push({ kind: 'unread', key: 'unread-divider' })")
    expect(listSource).toMatch(/if \(!unreadPlaced && message\.seq > unreadAfter!\) \{/)
    expect(listSource).toContain('let unreadPlaced = unreadAfter === null')
  })

  it('估算高度包含分隔行，避免滚动条跳变', () => {
    expect(listSource).toMatch(/unread: 32/)
  })
})
