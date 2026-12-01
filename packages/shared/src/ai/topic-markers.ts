/**
 * 主动消息的候选话题标记。
 *
 * 模型在回复末尾单独一行写 [[topic:2]] 表示自己用了第 2 条素材，服务端据此把
 * 那条素材标记为已用，避免下次重复拿到同一件事。标记只用于内部记账，落库前必须剥掉，
 * 否则会出现在聊天正文里——这正是「不要向用户展示订阅源」的直接要求。
 */
export const TOPIC_MARKER_PATTERN = /\[\[\s*topic\s*[:：]\s*(\d+)\s*\]\]/gi

export interface TopicMarkerResult {
  /** 命中的候选序号，从 1 开始；没有标记时为 null */
  index: number | null
  /** 剥掉标记后的正文 */
  text: string
}

/** 取标记里的序号并返回干净正文；同一条回复出现多个标记时以第一个为准 */
export function extractTopicMarker(text: string): TopicMarkerResult {
  const match = new RegExp(TOPIC_MARKER_PATTERN.source, 'i').exec(text)
  const index = match ? Number.parseInt(match[1]!, 10) : null
  return {
    index: index !== null && Number.isFinite(index) && index > 0 ? index : null,
    text: stripTopicMarkers(text),
  }
}

export function stripTopicMarkers(text: string): string {
  return text
    .replace(new RegExp(TOPIC_MARKER_PATTERN.source, 'gi'), '')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** 提示词里交代记账协议的说明，编号从 1 开始 */
export function topicMarkerInstruction(): string {
  return '回复的最后单独起一行写 [[topic:编号]]，表明你用的是第几条素材；这一行会由系统剥离，对方看不到。'
}
