import { describe, expect, it } from 'vitest'
import dialogSource from './MemberProfileDialog.vue?raw'
import viewSource from '../../views/ConversationView.vue?raw'

describe('成员资料卡', () => {
  it('资料不全时就地补拉一次用户资料', () => {
    expect(dialogSource).toContain('const result = await userApi.get(userId)')
    expect(dialogSource).toMatch(/if \(!userId \|\| props\.member\?\.user\) return/)
  })

  it('备注优先，与消息列表的显示名一致', () => {
    expect(dialogSource).toContain('props.member.nickname || user.value?.displayName')
  })

  it('AI 影子账号的内部 username 不外露', () => {
    expect(dialogSource).toContain("username.startsWith('ai_')")
  })

  it('提供提及与发私聊，自己的资料不给这两个入口', () => {
    expect(dialogSource).toContain('v-if="!isSelf" size="sm" icon="at"')
    expect(dialogSource).toContain('v-if="!isSelf" size="sm" icon="message"')
  })

  it('点成员头像真的能打开面板，不再是空回调', () => {
    expect(viewSource).not.toContain('@open-profile="() => {}"')
    expect(viewSource.match(/@open-profile="openMemberProfile"/g)).toHaveLength(2)
  })

  it('发私聊复用既有建会话接口并跳过去', () => {
    expect(viewSource).toMatch(/conversationApi\.create\(\{ type: 'direct', targetUserId: userId \}\)/)
    expect(viewSource).toMatch(/await router\.push\(`\/c\/\$\{created\.conversation\.id\}`\)/)
  })
})
