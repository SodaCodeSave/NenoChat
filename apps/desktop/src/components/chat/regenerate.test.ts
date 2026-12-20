import { describe, expect, it } from 'vitest'
import viewSource from '../../views/ConversationView.vue?raw'
import listSource from './MessageList.vue?raw'
import menuSource from './MessageContextMenu.vue?raw'
import branchSource from '../../composables/reply-branches.ts?raw'
import aiSource from '../../stores/ai.ts?raw'
import schemaSource from '../../../../../packages/shared/src/schemas/ai.ts?raw'

/**
 * 重生成 / 接着写 / 分支切换：
 * 服务端把旧回复标成被替换的分支，客户端只负责发起请求与在本地把旧版本藏起来。
 */
describe('重新生成与接着写', () => {
  it('生成请求带模式，重生成还要指定被替换的回复', () => {
    expect(schemaSource).toContain("mode: z.enum(['reply', 'regenerate', 'continue']).default('reply')")
    expect(schemaSource).toContain('regenerateMessageId: z.string().min(1).optional()')
    expect(aiSource).toContain('export type GenerationMode =')
    expect(aiSource).toContain("'regenerate',")
    expect(aiSource).toContain('mode: extra.mode')
    expect(aiSource).toContain('...(extra.regenerateMessageId ? { regenerateMessageId: extra.regenerateMessageId } : {})')
  })

  it('重生成复用同一句用户输入，不重发、也不传正文', () => {
    const at = aiSource.indexOf('async function regenerate(')
    expect(at).toBeGreaterThan(-1)
    const body = aiSource.slice(at, at + 520)
    expect(body).toContain("generateOnServer(conversationId, persona, provider, '', ulid(), 'regenerate', messageId)")
  })

  it('接着写把续写指令当本轮输入，模式是 continue', () => {
    expect(aiSource).toContain("const CONTINUE_INSTRUCTION = '（接着你上一条回复继续往下写")
    const at = aiSource.indexOf('async function continueTurn(')
    const body = aiSource.slice(at, at + 420)
    expect(body).toContain("'continue'")
    expect(body).toContain('CONTINUE_INSTRUCTION')
  })

  it('最后一条回复由 allMessages 推导，且 allMessages 必须先声明', () => {
    // lastReplyId 挂的是 immediate watch，setup 阶段就会读 allMessages；
    // 两者声明顺序反了会抛 TDZ 的 ReferenceError，整个会话页直接白屏。
    const declared = viewSource.indexOf('const allMessages = computed(')
    expect(declared).toBeGreaterThan(-1)
    expect(viewSource.indexOf('allMessages.value')).toBeGreaterThan(declared)
    expect(viewSource.indexOf('const lastReplyId = computed')).toBeGreaterThan(declared)
  })

  it('只有最后一条 AI 回复能重生成', () => {
    expect(viewSource).toContain('const lastReplyId = computed<string | null>(()')
    expect(viewSource).toContain(':can-regenerate="contextMenu.message.id === lastReplyId"')
    expect(menuSource).toContain('canRegenerate?: boolean')
    expect(menuSource).toContain("(e: 'regenerate'): void")
    expect(menuSource).toContain("(e: 'continue-writing'): void")
  })
})

describe('分支切换', () => {
  it('被替换的旧回复不进消息列表', () => {
    expect(viewSource).toContain('&& !message.replacedAt')
  })

  it('候选超过一条才显示切换器，切换后重新拉最近的记录', () => {
    expect(viewSource).toContain('useReplyBranches(conversationId, lastReplyId, messageApi.branches)')
    expect(branchSource).toContain('if (request !== epoch || branches.length < 2) return')
    expect(viewSource).toContain('await messageApi.activateBranch(target)')
    expect(viewSource).toContain('await messages.loadInitial(activeConversation, { force: true })')
  })

  it('切换器挂在最后一条回复下面，两端禁用而不是绕圈', () => {
    expect(listSource).toContain("v-if=\"branchInfo && row.kind === 'message' && row.message.id === lastReplyId\"")
    expect(listSource).toContain("{{ branchInfo.index + 1 }}/{{ branchInfo.ids.length }}")
    expect(listSource).toContain(':disabled="branchInfo.index <= 0"')
    expect(listSource).toContain(':disabled="branchInfo.index >= branchInfo.ids.length - 1"')
  })
})
