// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

const update = vi.fn(async (_patch: unknown) => ({ settings: {} }))

vi.mock('@/api/endpoints', () => ({
  settingsApi: { update: (patch: unknown) => update(patch) },
}))

const { useUiStore } = await import('@/stores/ui')
const { default: navRailRaw } = await import('@/components/layout/NavRail.vue?raw')
const { default: tabBarRaw } = await import('@/components/layout/MobileTabBar.vue?raw')
const { default: settingsRaw } = await import('@/views/SettingsView.vue?raw')
const { default: inputRaw } = await import('@/components/chat/MessageInput.vue?raw')
const { default: headerRaw } = await import('@/components/chat/ChatHeader.vue?raw')
const { default: modeRaw } = await import('@/components/settings/sections/ModeSettings.vue?raw')

beforeEach(() => {
  localStorage.clear()
  update.mockClear()
  setActivePinia(createPinia())
})

afterEach(() => {
  vi.clearAllMocks()
})

describe('角色扮演总开关（前端）', () => {
  it('默认开着，关掉后写本地镜像与账号设置', async () => {
    const ui = useUiStore()
    expect(ui.roleplayEnabled).toBe(true)

    ui.setRoleplayEnabled(false)
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(ui.roleplayEnabled).toBe(false)
    expect(localStorage.getItem('nenochat.roleplayEnabled')).toBe('false')
    // 关扮演一定连带关世界：否则会出现没有角色却还在跑城市的状态
    expect(ui.nenoWorldEnabled).toBe(false)
    expect(update).toHaveBeenCalledWith({ roleplayEnabled: false, nenoWorldEnabled: false })
  })

  it('重新打开时只回写扮演开关，不擅自恢复世界', async () => {
    const ui = useUiStore()
    ui.setRoleplayEnabled(false)
    await new Promise((resolve) => setTimeout(resolve, 0))
    update.mockClear()

    ui.setRoleplayEnabled(true)
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(ui.roleplayEnabled).toBe(true)
    expect(update).toHaveBeenCalledWith({ roleplayEnabled: true })
    expect(ui.nenoWorldEnabled).toBe(false)
  })

  it('服务端写入失败时回滚本地镜像，避免客户端与服务端模式不一致', async () => {
    const ui = useUiStore()
    update.mockRejectedValueOnce(new Error('网络错误'))

    await expect(ui.setRoleplayEnabled(false)).rejects.toThrow('网络错误')
    expect(ui.roleplayEnabled).toBe(true)
    expect(ui.nenoWorldEnabled).toBe(true)
    expect(localStorage.getItem('nenochat.roleplayEnabled')).toBe('true')
  })

  it('切换开关会等账号设置写成功，并同步刷新会话与角色列表', () => {
    expect(modeRaw).toContain('await ui.setRoleplayEnabled(next)')
    expect(modeRaw).toContain('conversations.refresh()')
    expect(modeRaw).toContain('ai.load(true)')
    expect(modeRaw).toContain(':disabled="saving"')
  })

  it('服务端下发缺字段时按开着处理，不把功能误关', async () => {
    const ui = useUiStore()
    ui.applyServerSettings({
      theme: 'system',
      accent: 'blue',
      fontScale: 1,
      density: 'cozy',
      sendKey: 'enter',
      locale: 'zh-CN',
      reduceMotion: false,
      chatBgUrl: null,
      chatBgAccent: null,
      nenoWorldEnabled: true,
    } as never)
    expect(ui.roleplayEnabled).toBe(true)
  })

  it('导航与设置页按开关隐藏扮演相关入口', () => {
    expect(navRailRaw).toContain("if (item.key === 'moments' && !ui.roleplayEnabled) return false")
    expect(tabBarRaw).toContain("if (tab.navKey === 'moments' && !ui.roleplayEnabled) return false")
    // 角色、表情包、NenoWorld 三个分区整体消失
    expect(settingsRaw).toContain(
      "new Set<SectionKey>(['persona', 'stickers', 'nenoWorld'])",
    )
  })

  it('聊天界面里表情入口与模式切换按钮都跟着开关走', () => {
    expect(inputRaw).toContain('v-if="ui.roleplayEnabled" icon="smile"')
    expect(inputRaw).toContain('if (!ui.roleplayEnabled) return')
    expect(headerRaw).toContain('v-if="isAi && ui.roleplayEnabled"')
  })
})
