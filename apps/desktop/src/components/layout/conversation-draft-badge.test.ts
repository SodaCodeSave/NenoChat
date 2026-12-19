// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, reactive, ref, type App } from 'vue'
import MessageInput from '../chat/MessageInput.vue'
import ConversationItem from './ConversationItem.vue'
import { hasDraft, makeDraftKey, readDraft, writeDraft } from '@/composables/drafts'
import type { ConversationSummary } from '@/api/endpoints'

const auth = reactive<{ draftOwner: readonly [string, string] | null }>({ draftOwner: null })
const ui = reactive({ inputStyle: 'capsule', roleplayEnabled: true, isMobile: false, sendKey: 'ctrlEnter' })

vi.mock('@/stores/auth', () => ({ useAuthStore: () => auth }))
vi.mock('@/stores/ui', () => ({ useUiStore: () => ui }))
vi.mock('@/stores/stickers', () => ({ useStickersStore: () => ({ packs: [], load: () => undefined }) }))
vi.mock('@/stores/members', () => ({ useMembersStore: () => ({ of: () => [], displayName: () => '' }) }))
vi.mock('@/stores/voice', () => ({ useVoiceStore: () => ({ asrReady: false, load: () => undefined }) }))
vi.mock('@/stores/messages', () => ({ useMessagesStore: () => ({ lastMessageOf: () => null }) }))
vi.mock('@/stores/conversations', () => ({ useConversationsStore: () => ({}) }))
vi.mock('@/components/ui/Avatar.vue', () => ({ default: { template: '<span />' } }))
vi.mock('@/composables/conversation', () => ({
  conversationAvatar: () => null,
  conversationSeed: () => '',
  formatListTime: () => '',
  useConversationTitle: () => () => '测试会话',
  messagePreview: () => '',
  messagePreviewFromSummary: () => '上一条消息',
}))
vi.mock('@/composables/use-voice-recorder', () => ({
  useVoiceRecorder: () => ({
    state: { value: 'idle' },
    seconds: { value: 0 },
    error: { value: null },
    start: vi.fn(),
    stop: vi.fn(),
    cancel: vi.fn(),
  }),
}))

const conversation = { id: 'test-chat', type: 'ai', updatedAt: 0 } as ConversationSummary
const owner = ['fake-server', 'main-user'] as const
const other = ['fake-server', 'other-user'] as const
const draftKey = makeDraftKey(owner, conversation.id)
const unrelated = makeDraftKey(other, conversation.id)
const plain = ref(false)

let app: App
let host: HTMLElement
const send = vi.fn()
let input: { failSend: (content: string, message: string) => void } | null

beforeEach(async () => {
  vi.useFakeTimers()
  auth.draftOwner = owner
  plain.value = false
  writeDraft(draftKey, '')
  writeDraft(unrelated, '')
  send.mockClear()
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp({
    render: () => [
      h(ConversationItem, { conversation }),
      h(MessageInput, { conversationId: conversation.id, plain: plain.value, onSend: send, ref: (value) => {
        input = value as typeof input
      } }),
    ],
  })
  app.mount(host)
  await nextTick()
})

afterEach(() => {
  app.unmount()
  host.remove()
  vi.useRealTimers()
})

async function type(text: string): Promise<void> {
  const textarea = host.querySelector('textarea')!
  textarea.value = text
  textarea.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
}

async function flush(): Promise<void> {
  await vi.advanceTimersByTimeAsync(450)
  await nextTick()
}

function rowLabel(): string {
  return host.querySelector('[role=button][aria-current], [role=button][tabindex]')?.getAttribute('aria-label') ?? ''
}

describe('输入框与会话列表的草稿角标', () => {
  it('对真实输入和发送联动，但不在会话列表暴露正文', async () => {
    expect(rowLabel()).not.toContain('草稿')
    await type('还没写完的私信')
    await flush()
    expect(rowLabel()).toContain('有草稿')
    expect(rowLabel()).not.toContain('还没写完的私信')
    expect(host.querySelector('[aria-label="有草稿"]')).toBeNull()
    host.querySelector<HTMLButtonElement>('button[aria-label="发送"]')!.click()
    await nextTick()
    expect(send).toHaveBeenCalledTimes(1)
    expect(rowLabel()).not.toContain('草稿')
    expect(hasDraft(draftKey)).toBe(false)
  })

  it('账户切换清空旧输入，回来仍能恢复自己的稿件', async () => {
    await type('主人的草稿')
    auth.draftOwner = other
    await nextTick()
    expect(host.querySelector('textarea')!.value).toBe('')
    expect(rowLabel()).not.toContain('草稿')
    expect(readDraft(draftKey)).toBe('主人的草稿')
    expect(readDraft(unrelated)).toBe('')
    auth.draftOwner = owner
    await nextTick()
    expect(host.querySelector('textarea')!.value).toBe('主人的草稿')
    expect(rowLabel()).toContain('有草稿')
  })

  it('不把发送失败的回填正文或仅用于引导的输入保存为草稿', async () => {
    input!.failSend('已经尝试发送过的内容', '失败')
    await nextTick()
    await flush()
    expect(hasDraft(draftKey)).toBe(false)
    plain.value = true
    await nextTick()
    await nextTick()
    await type('setup-only-input')
    await flush()
    expect(hasDraft(draftKey)).toBe(false)
  })
})
