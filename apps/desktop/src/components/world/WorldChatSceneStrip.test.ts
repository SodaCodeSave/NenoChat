// @vitest-environment happy-dom
import { createApp, h, nextTick, shallowRef } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import WorldChatSceneStrip from './WorldChatSceneStrip.vue'
import { resolveWorldMentions } from '../chat/world-mentions'
import type { WorldChatScene, WorldChatScenePerson, WorldClockSnapshot } from '@nenochat/shared'

const first = { actorId: 'one', name: '周叔', role: '店员', locationName: '咖啡馆', present: true, canMention: true }
const second = { ...first, actorId: 'two', role: '居民' }
const companion = { ...first, actorId: 'ai', name: '小满', canMention: false }
const away = { ...first, actorId: 'away', name: '老陈', locationName: '街道', present: false }

const worldNow = Date.UTC(2026, 11, 20, 9, 59, 55)
const virtual: WorldClockSnapshot = {
  mode: 'virtual', rate: 8, tz: 'Asia/Shanghai', serverNow: worldNow,
  worldNow, dayKey: '2026-12-20', hhmm: '17:59',
}
const town: WorldChatScene = { worldId: 'river', locationName: '咖啡馆', people: [first] }

describe('世界聊天里的虚拟时间', () => {
  it('旧服务端或现实时间保持原来的场景条，不增加时钟', async () => {
    const scene = shallowRef<WorldChatScene & { clock?: WorldClockSnapshot }>(town)
    const host = document.createElement('div')
    const app = createApp({ render: () => h(WorldChatSceneStrip, { scene: scene.value, canAddress: true }) })
    app.mount(host)
    try {
      expect(host.textContent).toContain('咖啡馆')
      expect(host.querySelector('[data-world-virtual-time]')).toBeNull()
      scene.value = { ...town, clock: { ...virtual, mode: 'real', rate: 1 } }
      await nextTick()
      expect(host.querySelector('[data-world-virtual-time]')).toBeNull()
    } finally {
      app.unmount()
    }
  })

  it('折叠和展开都显示时间，按世界时区和倍率走，刷新后对齐跳时、暂停即停止', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    let realMs = 0
    const performanceNow = vi.spyOn(performance, 'now').mockImplementation(() => realMs)
    const scene = shallowRef({ ...town, clock: virtual })
    const host = document.createElement('div')
    const app = createApp({ render: () => h(WorldChatSceneStrip, { scene: scene.value, canAddress: true }) })
    app.mount(host)
    const time = () => host.querySelector('[data-world-virtual-time] time')?.textContent
    try {
      expect(host.querySelector('button')?.getAttribute('aria-expanded')).toBe('false')
      expect(time()).toBe('17:59')
      expect(host.querySelector('[data-world-virtual-time]')?.textContent).toContain('虚拟')
      host.querySelector('button')!.click()
      await nextTick()
      expect(host.querySelector('button')?.getAttribute('aria-expanded')).toBe('true')
      expect(time()).toBe('17:59')

      realMs = 1_000
      await vi.advanceTimersByTimeAsync(1_000)
      expect(time()).toBe('18:00')
      scene.value = { ...town, clock: { ...virtual, worldNow: Date.UTC(2026, 11, 20, 23), hhmm: '07:00', rate: 0 } }
      await nextTick()
      expect(time()).toBe('07:00')
      expect(host.querySelector('[data-world-virtual-time]')?.textContent).toContain('暂停')
      expect(vi.getTimerCount()).toBe(0)
      realMs = 30_000
      await vi.advanceTimersByTimeAsync(29_000)
      expect(time()).toBe('07:00')

      scene.value = { ...town, clock: virtual }
      await nextTick()
      expect(vi.getTimerCount()).toBe(1)
    } finally {
      app.unmount()
      expect(vi.getTimerCount()).toBe(0)
      performanceNow.mockRestore()
      vi.useRealTimers()
    }
  })
})

describe('聊天里的在场名单和 @ 选择', () => {
  it('只在允许收尾时显示操作，并交给父组件处理', async () => {
    const ended = vi.fn()
    const allowed = shallowRef(false)
    const host = document.createElement('div')
    const app = createApp({ render: () => h(WorldChatSceneStrip, { scene: town, canAddress: true, canEndScene: allowed.value, onEndScene: ended }) })
    app.mount(host)
    try {
      expect(host.textContent).not.toContain('结束场景')
      allowed.value = true
      await nextTick()
      const button = [...host.querySelectorAll('button')].find((item) => item.textContent?.includes('结束场景'))!
      button.click()
      expect(ended).toHaveBeenCalledOnce()
    } finally { app.unmount() }
  })
  it('折叠仍显示地点，展开后在场 NPC 可点，离场标出真实位置', async () => {
    const scene: WorldChatScene = { worldId: 'w', locationName: '咖啡馆', people: [first, second, companion, away] }
    let selected: WorldChatScenePerson | undefined
    const host = document.createElement('div')
    const app = createApp({
      render: () => h(WorldChatSceneStrip, { scene, canAddress: true, onAddress: (person) => { selected = person } }),
    })
    app.mount(host)
    try {
      expect(host.textContent).toContain('咖啡馆')
      expect(host.textContent).not.toContain('街道')
      expect(host.textContent).not.toContain('周叔')
      expect(host.querySelector('section')?.classList.contains('absolute')).toBe(true)
      const fade = host.querySelector('[data-world-scene-fade]')
      expect(fade?.getAttribute('aria-hidden')).toBe('true')
      expect(fade?.classList.contains('pointer-events-none')).toBe(true)
      expect(fade?.classList.contains('to-transparent')).toBe(true)
      expect(host.querySelector('section > div > button')?.classList.contains('w-full')).toBe(false)
      host.querySelector('button')!.click()
      await nextTick()
      expect(host.textContent).toContain('街道')
      const buttons = host.querySelectorAll<HTMLButtonElement>('button[aria-label^="与周叔"]')
      expect(buttons).toHaveLength(2)
      expect(host.querySelector('button[aria-label="与小满搭话"]')).toBeNull()
      expect(host.querySelector('button[aria-label="与老陈搭话"]')).toBeNull()
      buttons[1]!.click()
      expect(selected?.actorId).toBe('two')
      const explicit = new Map([[selected!.name, selected!.actorId]])
      expect(resolveWorldMentions('你好 @周叔 ', scene.people, explicit)).toEqual(['two'])
      expect(resolveWorldMentions('你好 @周叔 ', scene.people, new Map())).toEqual([])
    } finally {
      app.unmount()
    }
  })

  it('识别完整名字、中文标点和带空格名字，不会取前缀或误认邮件地址', () => {
    const people = [first, { ...second, name: '周叔 李' }, away]
    expect(resolveWorldMentions(' @周叔 李，买水', people, new Map())).toEqual(['two'])
    expect(resolveWorldMentions(' @周  邮箱x@周叔  @老陈', people, new Map())).toEqual([])
  })
})
