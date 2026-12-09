import { describe, expect, it } from 'vitest'
import messageInputSource from '@/components/chat/MessageInput.vue?raw'
import messageItemSource from '@/components/chat/MessageItem.vue?raw'
import headerSource from '@/components/chat/ChatHeader.vue?raw'
import displaySource from '@/composables/message-display.ts?raw'
import routerSource from '@/app/router.ts?raw'
import conversationSource from '@/views/ConversationView.vue?raw'
import settingsSource from '@/views/ConversationSettingsView.vue?raw'
import mapSource from '@/views/WorldMapView.vue?raw'

const lf = (text: string): string => text.replace(/\r\n/g, '\n')

describe('场景 @ 人物', () => {
  it('输入框接受世界人物候选，并在发送时带上 actorMentions', () => {
    const source = lf(messageInputSource)
    expect(source).toContain('worldActors?: WorldMentionCandidate[]')
    expect(source).toContain('const worldCandidates = computed<MentionCandidate[]>(()')
    expect(source).toContain('actorMentions?: string[]')
    expect(source).toContain('function collectActorMentions(): string[]')
    // AI 会话不再因为 aiMode 直接关掉 @ 面板，只要求有人可选
    expect(source).toContain('props.aiMode && worldCandidates.value.length === 0')
  })

  it('名字与身份分开渲染：人物消息带职务角标', () => {
    const source = lf(messageItemSource)
    expect(source).toContain("message.senderType === 'actor'")
    expect(source).toContain('message.meta?.actor?.role')
  })

  it('消息展示层认识 actor，不去成员表里找人', () => {
    const source = lf(displaySource)
    expect(source).toContain("if (message.senderType === 'actor') return message.meta?.actor?.name ?? '镇上的人'")
    expect(source).toContain("if (message.senderType === 'actor') return message.meta?.actor?.id ?? message.id")
  })

  it('会话头部只在接入 World 后出现城市入口', () => {
    const source = lf(headerSource)
    expect(source).toContain('worldEnabled?: boolean')
    expect(source).toContain("(e: 'open-world'): void")
    expect(source).toContain('v-if="worldEnabled"')
  })

  it('会话视图把候选喂给输入框，并把 @ 结果写进消息 meta', () => {
    const source = lf(conversationSource)
    expect(source).toContain(':world-actors="worldActors"')
    expect(source).toContain('actorMentions && actorMentions.length > 0 ? { actorMentions } : undefined')
    expect(source).toContain('world.loadSessionWorld(conversationId.value)')
  })

  it('设置页提供接入与脱离城市的入口', () => {
    const source = lf(settingsSource)
    expect(source).toContain('async function attachWorld(): Promise<void> {')
    expect(source).toContain('async function detachWorld(): Promise<void> {')
    expect(source).toContain('接入城市')
  })

  it('地图页展示排班、当班记录与在招岗位', () => {
    const source = lf(mapSource)
    expect(source).toContain('world.loadSchedule(worldId.value')
    expect(source).toContain('world.loadJobs(worldId.value')
    expect(source).toContain('在招的岗位')
    expect(source).toContain('在岗 {{ session.minutes }} 分钟，结算 {{ session.wage }}')
  })

  it('城市是独立路由，不挤占聊天入口', () => {
    expect(lf(routerSource)).toContain("path: '/world/:worldId'")
  })
})
