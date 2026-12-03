import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { AiGlobalSettings } from '@nenochat/shared'

const api = vi.hoisted(() => ({
  replySuggestions: vi.fn(),
}))

const serverState = vi.hoisted(() => ({ currentId: 'srv-a' as string | null }))

vi.mock('@/api/ai', () => ({ aiApi: api }))
vi.mock('@/db/dao/ai', () => ({
  listPersonas: vi.fn(),
  upsertPersona: vi.fn(),
  prunePersonas: vi.fn(),
}))
vi.mock('@/platform/db', () => ({ hasLocalDb: () => false }))
vi.mock('@/stores/servers', () => ({ useServersStore: () => serverState }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({}) }))
vi.mock('@/stores/messages', () => ({ useMessagesStore: () => ({}) }))
vi.mock('@/stores/conversations', () => ({ useConversationsStore: () => ({ byId: new Map() }) }))

import { useAiStore } from '@/stores/ai'

const CONVERSATION = 'conv-1'

function settingsWith(galgameEnabled: boolean): AiGlobalSettings {
  return { galgameEnabled } as unknown as AiGlobalSettings
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

beforeEach(() => {
  setActivePinia(createPinia())
  serverState.currentId = 'srv-a'
  api.replySuggestions.mockReset()
})

describe('GalGame 快捷回复', () => {
  it('关闭模式时不请求、不产出候选', async () => {
    const ai = useAiStore()
    ai.globalSettings = settingsWith(false)

    await expect(ai.generateSuggestions(CONVERSATION)).resolves.toEqual([])
    expect(api.replySuggestions).not.toHaveBeenCalled()
    expect(ai.suggestions[CONVERSATION]).toBeUndefined()
  })

  it('开启模式时按会话保存候选，并过滤空字符串', async () => {
    const ai = useAiStore()
    ai.globalSettings = settingsWith(true)
    api.replySuggestions.mockResolvedValue({ suggestions: ['真的吗', '  ', '那你呢'] })

    const list = await ai.generateSuggestions(CONVERSATION)
    expect(list).toEqual(['真的吗', '那你呢'])
    expect(ai.suggestions[CONVERSATION]).toEqual(['真的吗', '那你呢'])
  })

  it('生成失败时静默返回空数组，不抛错', async () => {
    const ai = useAiStore()
    ai.globalSettings = settingsWith(true)
    api.replySuggestions.mockRejectedValue(new Error('上游挂了'))

    await expect(ai.generateSuggestions(CONVERSATION)).resolves.toEqual([])
    expect(ai.suggestions[CONVERSATION]).toBeUndefined()
    expect(ai.suggestionLoading[CONVERSATION]).toBeUndefined()
  })

  it('候选被清掉后，迟到的响应不再塞回界面', async () => {
    const ai = useAiStore()
    ai.globalSettings = settingsWith(true)
    const pending = deferred<{ suggestions: string[] }>()
    api.replySuggestions.mockReturnValue(pending.promise)

    const task = ai.generateSuggestions(CONVERSATION)
    ai.clearSuggestions(CONVERSATION)
    pending.resolve({ suggestions: ['迟到的候选'] })

    await expect(task).resolves.toEqual([])
    expect(ai.suggestions[CONVERSATION]).toBeUndefined()
  })

  it('回复完成才自动生成，出错收尾不生成', async () => {
    const ai = useAiStore()
    ai.globalSettings = settingsWith(true)
    api.replySuggestions.mockResolvedValue({ suggestions: ['好啊', '那算了'] })

    ai.streaming[CONVERSATION] = { generationId: 'g1', text: '在的' }
    ai.applyServerError({ generationId: 'g1', conversationId: CONVERSATION, message: '上游报错' })
    await Promise.resolve()
    expect(api.replySuggestions).not.toHaveBeenCalled()

    ai.streaming[CONVERSATION] = { generationId: 'g2', text: '今天下雨了' }
    ai.applyServerDone({ generationId: 'g2', conversationId: CONVERSATION })
    await vi.waitFor(() => {
      expect(api.replySuggestions).toHaveBeenCalledWith({ conversationId: CONVERSATION })
    })
    await vi.waitFor(() => {
      expect(ai.suggestions[CONVERSATION]).toEqual(['好啊', '那算了'])
    })
  })
})
