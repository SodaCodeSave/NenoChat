import { describe, expect, it } from 'vitest'
import { PHASE_LABEL, resolveGenerationPhase } from './generation-phase'

describe('生成阶段推导', () => {
  const base = { generating: true, hasText: false, toolCategory: null, hasAction: false }

  it('不在生成中时返回 null', () => {
    expect(resolveGenerationPhase({ ...base, generating: false })).toBeNull()
  })

  it('无首字无动作时为等待首字', () => {
    expect(resolveGenerationPhase(base)).toBe('waiting')
  })

  it('首字已出时为正在思考', () => {
    expect(resolveGenerationPhase({ ...base, hasText: true })).toBe('thinking')
  })

  it('普通工具动作优先于首字', () => {
    expect(
      resolveGenerationPhase({ ...base, hasText: true, hasAction: true, toolCategory: 'tool' }),
    ).toBe('tool')
  })

  it('语音工具优先于普通动作', () => {
    expect(
      resolveGenerationPhase({ ...base, hasText: true, hasAction: true, toolCategory: 'voice' }),
    ).toBe('voice')
  })

  it('图像工具优先于普通动作', () => {
    expect(
      resolveGenerationPhase({ ...base, hasAction: true, toolCategory: 'image' }),
    ).toBe('image')
  })

  it('五个阶段都有对应文案', () => {
    expect(PHASE_LABEL.waiting).toBe('正在等待响应')
    expect(PHASE_LABEL.thinking).toBe('正在思考')
    expect(PHASE_LABEL.tool).toBe('正在调用工具')
    expect(PHASE_LABEL.voice).toBe('正在生成语音')
    expect(PHASE_LABEL.image).toBe('正在生成图像')
  })
})
