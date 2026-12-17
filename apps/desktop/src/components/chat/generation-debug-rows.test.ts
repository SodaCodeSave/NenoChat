import { describe, expect, it } from 'vitest'
import listSource from './MessageList.vue?raw'
import generationRowSource from './GenerationDebugRow.vue?raw'
import imagePromptSource from './ImagePromptDebug.vue?raw'

/**
 * 调试模式下：一轮 AI 回复（一个 generationId）只渲染一条汇总行，
 * 挂在该轮最后一条消息之后；不再给每个分条各挂一行 usage。
 */
describe('调试行按轮聚合', () => {
  it('每轮只在最后一条消息后插一条 generation-debug', () => {
    expect(listSource).toContain("kind: 'generation-debug'")
    expect(listSource).toContain('generationDebugByLastId')
    expect(listSource).toContain('lastIdByGeneration.set(gid, message.id)')
  })

  it('不再给每条消息传 debugLine', () => {
    expect(listSource).not.toContain('debugLine:')
    expect(listSource).not.toContain(':debug-line=')
  })

  it('图片调试行按 imagePrompts 顺序对应每张图', () => {
    expect(listSource).toContain("kind: 'image-prompt'")
    expect(listSource).toContain('imagePromptById')
    expect(listSource).toContain('counters.set(gid, index + 1)')
  })

  it('批量加载整轮调试信息', () => {
    expect(listSource).toContain('void debug.loadGenerations([...refIds])')
  })
})

describe('调试行组件能力', () => {
  it('整轮汇总行支持展开与复制', () => {
    expect(generationRowSource).toContain('generationDebugText')
    expect(generationRowSource).toContain('navigator.clipboard.writeText')
    expect(generationRowSource).toContain("name=\"chevronRight\"")
    expect(generationRowSource).toContain("expanded ? 'rotate-90' : ''")
  })

  it('汇总行展示模型/服务商/耗时/首字延迟', () => {
    expect(generationRowSource).toContain('debug.providerName')
    expect(generationRowSource).toContain('debug.model')
    expect(generationRowSource).toContain('formatDuration(debug.elapsedMs)')
    expect(generationRowSource).toContain('formatDuration(debug.firstTokenMs)')
  })

  it('图片提示词可展开可复制', () => {
    expect(imagePromptSource).toContain('navigator.clipboard.writeText(props.prompt)')
    expect(imagePromptSource).toContain('expanded ? \'break-all\' : \'truncate\'')
  })

  it('折叠时显示错误摘要，展开后保留错误全文换行', () => {
    expect(generationRowSource).toContain('errorSummary')
    expect(generationRowSource).toContain('oneLineError(failed?.detail ?? props.debug.error, 60)')
    expect(generationRowSource).toContain('whitespace-pre-wrap')
    expect(generationRowSource).toContain('{{ call.detail }}')
  })

  it('失败的工具仍显示参数，错误另起一行不挤掉参数', () => {
    expect(generationRowSource).toContain('<span v-if="call.args" class="min-w-0 text-muted/60">')
    expect(generationRowSource).not.toContain('v-else-if="call.args"')
    expect(generationRowSource).not.toContain('v-if="call.status === \'error\' && call.detail"')
  })
})
