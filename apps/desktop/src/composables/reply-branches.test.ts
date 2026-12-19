// @vitest-environment happy-dom
import { createApp, h, nextTick, ref } from 'vue'
import { expect, it, vi } from 'vitest'
import { useReplyBranches } from './reply-branches'

it('切换会话或回复后，迟到的旧版本响应不能写入当前切换器', async () => {
  const conversation = ref('one')
  const reply = ref<string | null>('old')
  let resolveOld!: (value: { branches: { id: string }[]; activeId: string }) => void
  const fetch = vi.fn().mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve }))
    .mockResolvedValue({ branches: [{ id: 'new' }, { id: 'new2' }], activeId: 'new' })
  let result!: ReturnType<typeof useReplyBranches>
  const app = createApp({ setup() { result = useReplyBranches(conversation, reply, fetch); return () => h('div') } })
  const host = document.createElement('div'); app.mount(host)
  conversation.value = 'two'; reply.value = 'new'
  await Promise.resolve(); await nextTick()
  resolveOld({ branches: [{ id: 'old' }, { id: 'old2' }], activeId: 'old' })
  await Promise.resolve(); await nextTick()
  expect(result.value?.ids).toEqual(['new', 'new2'])
  app.unmount()
})
