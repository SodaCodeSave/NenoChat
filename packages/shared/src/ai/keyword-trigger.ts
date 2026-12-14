/**
 * 关键词触发判定。关键词列表留空表示「每次都触发」，
 * 非空时命中任意一个才算触发；keywordAlways 打开时无视关键词一律触发。
 * 图像伪工具与连接器关键词模式共用这套语义。
 */
export function matchesTriggerKeywords(
  text: string,
  keywords: readonly string[],
  always = false,
): boolean {
  if (always) return true
  const list = keywords.map((item) => item.trim().toLowerCase()).filter(Boolean)
  if (list.length === 0) return true
  const haystack = text.trim().toLowerCase()
  if (haystack.length === 0) return false
  return list.some((keyword) => haystack.includes(keyword))
}

/** 触发关键词的展示文案：留空时明确告诉用户「每次都会触发」 */
export function describeTriggerKeywords(keywords: readonly string[], always = false): string {
  if (always) return '每次对话都会触发'
  const list = keywords.map((item) => item.trim()).filter(Boolean)
  if (list.length === 0) return '未设置关键词，每次对话都会触发'
  return `命中任一关键词时触发：${list.join('、')}`
}
