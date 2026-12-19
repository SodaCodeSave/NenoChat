import { describe, expect, it } from 'vitest'
import inputSource from './MessageInput.vue?raw'

describe('会话草稿', () => {
  it('切会话或账号时按原归属落盘，再回填当前会话', () => {
    expect(inputSource).toMatch(/watch\(\s*\[\(\) => props\.conversationId, draftKey\],[\s\S]*?flushDraft\(activeDraftKey\)[\s\S]*?activeDraftKey = nextKey/)
    expect(inputSource).toContain('text.value = lastDraft')
  })

  it('输入停顿后才写库，不是每个按键都序列化一次', () => {
    expect(inputSource).toMatch(/draftTimer = window\.setTimeout\(\(\) => writeDraft\(/)
    expect(inputSource).toContain('window.clearTimeout(draftTimer)')
  })

  it('编辑、回填和失败发送都不写草稿；纯输入模式无草稿键', () => {
    expect(inputSource).toContain('props.plain ? \'\' : makeDraftKey')
    expect(inputSource).toMatch(/if \(suppressDraft \|\| props\.editing \|\| !activeDraftKey\) return/)
    expect(inputSource).toContain('if (sendError.value && next === failedText.value) return')
    expect(inputSource).toContain("if (next.length > 0 && !suppressDraft) emit('typing')")
  })

  it('首次挂载补一次草稿回填', () => {
    expect(inputSource).toMatch(/onMounted\(\(\) => \{[\s\S]*?readDraft\(activeDraftKey\)/)
  })

  it('卸载前把当前草稿补写一次', () => {
    expect(inputSource).toMatch(/onBeforeUnmount\(\(\) => \{[\s\S]*?flushDraft\(activeDraftKey\)/)
  })
})
