import type { Message } from '@nenochat/shared'

/**
 * 图片预览的图集：会话里全部图片附件，按消息顺序去重。
 *
 * 去重是必须的——同一条消息重发、或同图被引用两次时，翻页会看到两张一样的图。
 * resolve 由调用方提供（客户端要把服务端相对路径补成可访问地址），
 * 这样这段顺序逻辑可以脱离 DOM 与网络单独测试。
 */
export function collectGalleryUrls(
  messages: readonly Message[],
  resolve: (url: string) => string | null,
): string[] {
  const seen = new Set<string>()
  const urls: string[] = []
  for (const message of messages) {
    for (const attachment of message.meta?.attachments ?? []) {
      if (attachment.kind !== 'image') continue
      const url = resolve(attachment.url) ?? attachment.url
      if (!url || seen.has(url)) continue
      seen.add(url)
      urls.push(url)
    }
  }
  return urls
}
