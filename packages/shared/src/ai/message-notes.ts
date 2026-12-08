/**
 * 模型输出里的占位符同形文案。
 * 这些文案只由提示词和历史注记产生，落库前剥掉，避免模型当成合法输出格式自我复制。
 */

const PLACEHOLDER_NOTE_PATTERNS: RegExp[] = [
  /（发了一个表情包）/g,
  /（发了表情包：[^）]*）/g,
  /（发送了一张图片）/g,
  /（发了 \d+ 张图片）/g,
  /（这条消息带了图片：[^）]*）/g,
  /（随消息发来了图片：[^）]*）/g,
  /（引用了一条消息：[^）]*）/g,
]

/** 剥掉与上下文注记同形的括号文案，其余正文原样保留 */
export function stripPlaceholderNotes(text: string): string {
  let cleaned = text
  for (const pattern of PLACEHOLDER_NOTE_PATTERNS) cleaned = cleaned.replace(pattern, '')
  return cleaned.replace(/[ \t]{2,}/g, ' ').trim()
}
