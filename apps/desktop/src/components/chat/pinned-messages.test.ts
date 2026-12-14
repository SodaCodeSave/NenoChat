import { describe, expect, it } from 'vitest'
import headerSource from './ChatHeader.vue?raw'
import itemSource from './MessageItem.vue?raw'
import panelSource from './PinnedMessagesPanel.vue?raw'
import viewSource from '../../views/ConversationView.vue?raw'

describe('置顶消息', () => {
  it('消息上带置顶标记，置顶后不用点开列表也能看出来', () => {
    expect(itemSource).toContain('<Icon v-if="message.pinnedAt && !isSimple" name="pin"')
  })

  it('头部入口按置顶数量显隐', () => {
    expect(headerSource).toContain('pinnedCount?: number')
    expect(headerSource).toMatch(/v-if="pinnedCount"[\s\S]*?@click="emit\('open-pins'\)"/)
  })

  it('列表复用服务端已有的 pins 接口，只在当前会话仍匹配时落值', () => {
    expect(viewSource).toContain("import { messageApi, conversationApi } from '@/api/endpoints'")
    expect(viewSource).toMatch(/const result = await messageApi\.pins\(id\)/)
    expect(viewSource).toContain('if (id === conversationId.value) pinnedMessages.value = result.messages')
  })

  it('置顶/取消置顶后本地列表同步，不再多拉一次接口', () => {
    expect(viewSource).toContain('pinnedMessages.value = [updated, ...pinnedMessages.value]')
    expect(viewSource).toContain('pinnedMessages.value = pinnedMessages.value.filter((m) => m.id !== messageId)')
  })

  it('点一条关面板并跳到原消息', () => {
    expect(panelSource).toMatch(/function jump\(id: string\): void \{[\s\S]*?open\.value = false[\s\S]*?emit\('jump', id\)/)
    expect(viewSource).toContain('@jump="(id) => messageList?.jumpTo(id)"')
  })

  it('面板里可以直接取消置顶', () => {
    expect(panelSource).toContain("emit('unpin', message.id)")
    expect(viewSource).toContain('@unpin="onPinnedUnpin"')
  })
})
