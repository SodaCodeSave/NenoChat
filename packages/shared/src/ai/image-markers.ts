/**
 * 伪工具生图标记协议。
 * 不支持 function calling 的模型在回复正文里写 [[image:画面描述]]，
 * 服务端落库前解析成真正的图片消息，并把标记从正文剥离。
 * 与 [[voice]] / [[sticker:id]] 同一套思路：只认清单协议，无效标记当没发过。
 */

const IMAGE_MARKER_PATTERN = /\[\[image:\s*([\s\S]*?)\s*\]\]/gi

/** 一条回复里最多生成几张图，防止模型刷屏把额度花光 */
export const MAX_IMAGE_MARKERS = 3

export interface ImageMarkerResult {
  /** 解析出的画面描述，最多 MAX_IMAGE_MARKERS 条 */
  prompts: string[]
  /** 去掉全部标记后的正文 */
  text: string
}

/**
 * 从一段文字里解析生图标记。
 * 标记出现在任意位置都算命中；每条分条最多取 MAX_IMAGE_MARKERS 个有效描述。
 */
export function extractImageMarkers(text: string): ImageMarkerResult {
  const prompts: string[] = []
  for (const match of text.matchAll(IMAGE_MARKER_PATTERN)) {
    const prompt = match[1]?.trim()
    if (!prompt) continue
    if (prompts.length >= MAX_IMAGE_MARKERS) continue
    prompts.push(prompt)
  }
  const cleaned = text
    .replace(IMAGE_MARKER_PATTERN, ' ')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
  return { prompts, text: cleaned }
}

/** 只把标记从文字里剔除；流式气泡等展示场景用 */
export function stripImageMarkers(text: string): string {
  return text
    .replace(IMAGE_MARKER_PATTERN, ' ')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
}

/** 提示词里的伪工具生图说明；仅关键词模式注入 */
export function renderImageBlock(keywords: readonly string[], always = false): string {
  const list = keywords.map((item) => item.trim()).filter(Boolean)
  const trigger = always
    ? '对方要求画图时'
    : list.length === 0
      ? '对方要求画图时'
      : `当对方的话里出现这些词：${list.join('、')}`
  return [
    '【生成图片】',
    `${trigger}，你可以直接生成图片发给对方：把清晰的画面描述写进 [[image:画面描述]] 标记，系统会自动画出图片并作为图片消息发出，标记本身不会显示给对方。`,
    '使用规则：',
    '- 画面描述写具体：主体、风格、构图、色彩、光影，不要用「一张图」这种空话。',
    `- 一条回复最多写 ${MAX_IMAGE_MARKERS} 个标记，多余的会被忽略；其余文字照常回复。`,
    '- 只有真的要画图时才写标记；对方只是提到这些词但没有作画意图时，正常聊天即可。',
    '- 不要解释你在生成图片，也不要把画面描述复述给对方。',
  ].join('\n')
}
