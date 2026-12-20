import { describe, expect, it } from 'vitest'
import messageInputSource from '@/components/chat/MessageInput.vue?raw'
import messageItemSource from '@/components/chat/MessageItem.vue?raw'
import headerSource from '@/components/chat/ChatHeader.vue?raw'
import displaySource from '@/composables/message-display.ts?raw'
import routerSource from '@/app/router.ts?raw'
import conversationSource from '@/views/ConversationView.vue?raw'
import settingsSource from '@/views/ConversationSettingsView.vue?raw'
import mapSource from '@/views/WorldMapView.vue?raw'
import hubSource from '@/views/WorldHubView.vue?raw'
import sidePanelSource from '@/components/world/WorldSidePanel.vue?raw'
import navRailSource from '@/components/layout/NavRail.vue?raw'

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
    expect(source).toContain('item.actorMentions?.length ? { actorMentions: item.actorMentions } : undefined')
    expect(source).toContain('useWorldChatScene(')
    expect(source).toContain('messageInput?.insertActorMention($event)')
    expect(source).toContain('<template #top-overlay v-if="worldScene && !agentGuide">')
  })

  it('设置页提供接入与脱离城市的入口', () => {
    const source = lf(settingsSource)
    expect(source).toContain('async function attachWorld(): Promise<void> {')
    expect(source).toContain('async function detachWorld(): Promise<void> {')
    expect(source).toContain('接入城市')
  })

  it('地图页拉取排班与招聘，信息交给侧栏组件渲染', () => {
    const source = lf(mapSource)
    expect(source).toContain('token === request && id === worldId.value && server === servers.currentId && user === auth.user?.id')
    expect(source).toContain('world.loadSchedule(id, snapshot?.selfActorId')
    expect(source).toContain('world.loadJobs(id, current)')
    expect(source).toContain('<WorldSidePanel')
  })

  it('侧栏展示排班、当班记录与在招岗位', () => {
    const source = lf(sidePanelSource)
    expect(source).toContain('在招的岗位')
    expect(source).toContain('在岗 {{ session.minutes }} 分钟，结算 {{ session.wage }}')
    expect(source).toContain('工作')
  })

  it('城市详情是单页两栏：地图占主区，信息栏自己滚动', () => {
    const source = lf(mapSource)
    // 桌面端横排，整页不再长条滚动
    expect(source).toContain('lg:flex-row')
    expect(source).toContain('lg:w-[340px]')
    expect(source).toContain('xl:w-[560px]')
    expect(source).toContain('columns-1 xl:columns-2')
    expect(source).toContain('scroll-area min-h-0 flex-1 overflow-y-auto')
    // 移动端上下分区，地图固定高度
    expect(source).toContain('basis-[45vh]')
    expect(source).toContain(':aria-expanded="mobileDetailsOpen"')
    expect(source).toContain('aria-controls="world-details"')
  })

  it('世界有独立的侧边栏页面：列表页 + 导航入口', () => {
    const hub = lf(hubSource)
    expect(hub).toContain('async function create(): Promise<void> {')
    // 空状态也给出建城入口，不让用户对着空列表发呆
    expect(hub).toContain('创建河岸小镇')
    expect(hub).toContain('@click="onCardClick(row)"')
    expect(lf(routerSource)).toContain("path: '/world'")

    const rail = lf(navRailSource)
    // 功能名统一成 NenoWorld，并带 Beta 标记
    expect(rail).toContain("{ key: 'world', icon: 'globe', label: NENO_WORLD_NAME, to: '/world', beta: true")
    // 不参与消息/通讯录/动态那套可见性开关，但受自己的总开关控制
    expect(rail).toContain("if (item.key === 'world') return ui.nenoWorldEnabled")
    expect(rail).toContain("if (route.path.startsWith('/world')) return 'world'")
  })

  it('城市是独立路由，不挤占聊天入口', () => {
    expect(lf(routerSource)).toContain("path: '/world/:worldId'")
  })
})
