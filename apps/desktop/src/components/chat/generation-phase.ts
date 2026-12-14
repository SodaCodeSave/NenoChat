/** AI 生成中的阶段，决定头部输入中动画与文案 */
export type GenerationPhase = 'waiting' | 'thinking' | 'tool' | 'voice' | 'image'

export interface PhaseInput {
  /** 会话是否正在生成 */
  generating: boolean
  /** 首字是否已到达（流式缓冲里有文字） */
  hasText: boolean
  /** 当前工具类别 */
  toolCategory: 'voice' | 'image' | 'tool' | null
  /** 当前是否有工具或连接器动作在执行 */
  hasAction: boolean
}

/**
 * 按优先级推导当前阶段：语音 / 图像工具 > 普通工具动作 > 首字已出 > 等待首字。
 * 不在生成中时返回 null。
 */
export function resolveGenerationPhase(input: PhaseInput): GenerationPhase | null {
  if (!input.generating) return null
  if (input.toolCategory === 'voice') return 'voice'
  if (input.toolCategory === 'image') return 'image'
  if (input.hasAction) return 'tool'
  if (input.hasText) return 'thinking'
  return 'waiting'
}

/** 阶段对应的状态文案 */
export const PHASE_LABEL: Record<GenerationPhase, string> = {
  waiting: '正在等待响应',
  thinking: '正在思考',
  tool: '正在调用工具',
  voice: '正在生成语音',
  image: '正在生成图像',
}
