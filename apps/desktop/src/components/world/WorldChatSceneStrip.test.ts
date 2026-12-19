// @vitest-environment happy-dom
import { createApp, h, nextTick } from 'vue'
import { describe, expect, it } from 'vitest'
import WorldChatSceneStrip from './WorldChatSceneStrip.vue'
import { resolveWorldMentions } from '../chat/world-mentions'
import type { WorldChatScene, WorldChatScenePerson } from '@nenochat/shared'

const first = { actorId: 'one', name: '周叔', role: '店员', locationName: '咖啡馆', present: true, canMention: true }
const second = { ...first, actorId: 'two', role: '居民' }
const companion = { ...first, actorId: 'ai', name: '小满', canMention: false }
const away = { ...first, actorId: 'away', name: '老陈', locationName: '街道', present: false }

describe('聊天里的在场名单和 @ 选择', () => {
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
