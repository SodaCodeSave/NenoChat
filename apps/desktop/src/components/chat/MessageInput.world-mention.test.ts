// @vitest-environment happy-dom
import { createPinia } from 'pinia'
import { createApp, h, nextTick, ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import { useUiStore } from '@/stores/ui'
import MessageInput from './MessageInput.vue'
import WorldChatSceneStrip from '../world/WorldChatSceneStrip.vue'
import type { WorldChatScene, WorldChatScenePerson } from '@nenochat/shared'

vi.mock('@/stores/stickers', () => ({ useStickersStore: () => ({ packs: [], load: async () => {} }) }))
vi.mock('@/stores/voice', () => ({ useVoiceStore: () => ({ asrReady: false, load: async () => {} }) }))

describe('从聊天场景向 NPC 搭话', () => {
  it('点第二位重名 NPC 后聚焦输入框并提交这一个真实 actorId', async () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const first = { actorId: 'one', name: '周叔', role: '店员', locationName: '咖啡馆', present: true, canMention: true }
    const scene: WorldChatScene = { worldId: 'w', locationName: '咖啡馆', people: [first, { ...first, actorId: 'two', role: '居民' }] }
    const pinia = createPinia()
    useUiStore(pinia).setInputStyle('capsule')
    const composer = ref<InstanceType<typeof MessageInput> | null>(null)
    const send = vi.fn()
    const app = createApp({
      render: () => [
        h(WorldChatSceneStrip, {
          scene,
          canAddress: true,
          onAddress: (person: WorldChatScenePerson) => composer.value?.insertActorMention(person),
        }),
        h(MessageInput, { ref: composer, conversationId: 'chat', worldActors: scene.people, aiMode: true, onSend: send }),
      ],
    })
    app.use(pinia)
    app.mount(host)
    try {
      const field = host.querySelector('textarea')!
      field.value = '你好'
      field.dispatchEvent(new Event('input', { bubbles: true }))
      await nextTick()
      host.querySelector<HTMLButtonElement>('section button')!.click()
      await nextTick()
      host.querySelector<HTMLButtonElement>('button[aria-label="与周叔（居民）搭话"]')!.click()
      await nextTick()
      expect(document.activeElement).toBe(field)
      expect(field.value).toBe('你好 @周叔 ')
      expect(send).not.toHaveBeenCalled()
      host.querySelector<HTMLButtonElement>('button[aria-label="发送"]')!.click()
      expect(send).toHaveBeenCalledWith('你好 @周叔', undefined, [], ['two'])
    } finally {
      app.unmount()
      host.remove()
    }
  })
})
