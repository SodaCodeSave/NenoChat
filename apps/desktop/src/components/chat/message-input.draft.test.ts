import { describe, expect, it } from 'vitest'
import inputSource from './MessageInput.vue?raw'

describe('会话草稿', () => {
  it('切会话时先落盘旧会话、再回填新会话', () => {
    expect(inputSource).toContain("import { readDraft, writeDraft } from '@/composables/drafts'")
    expect(inputSource).toMatch(/watch\(\s*\(\) => props\.conversationId,[\s\S]*?flushDraft\(prev\)/)
    expect(inputSource).toContain('text.value = lastDraft')
  })

  it('输入停顿后才写库，不是每个按键都序列化一次', () => {
    expect(inputSource).toMatch(/draftTimer = window\.setTimeout\(\(\) => writeDraft\(/)
    expect(inputSource).toContain('window.clearTimeout(draftTimer)')
  })

  it('编辑态与草稿回填都不写草稿、也不触发输入中', () => {
    expect(inputSource).toMatch(/if \(suppressDraft \|\| props\.editing\) return/)
    expect(inputSource).toContain("if (next.length > 0 && !suppressDraft) emit('typing')")
    expect(inputSource).toMatch(/suppressDraft = true[\s\S]*?text\.value = ''/)
  })

  it('首次挂载补一次草稿回填', () => {
    expect(inputSource).toMatch(/onMounted\(\(\) => \{[\s\S]*?readDraft\(props\.conversationId\)/)
  })

  it('卸载前把当前草稿补写一次', () => {
    expect(inputSource).toMatch(/onBeforeUnmount\(\(\) => \{[\s\S]*?flushDraft\(props\.conversationId\)/)
  })
})
