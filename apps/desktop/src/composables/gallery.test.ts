import { describe, expect, it } from 'vitest'
import type { AttachmentRef, Message } from '@nenochat/shared'
import { collectGalleryUrls } from './gallery'

/** 只构造图集关心的字段，其余按消息必需字段补齐 */
function message(id: string, attachments: AttachmentRef[]): Message {
  return {
    id,
    conversationId: 'c1',
    senderType: 'user',
    type: 'image',
    content: '',
    meta: { attachments },
    seq: 1,
    createdAt: 0,
    updatedAt: 0,
  } as unknown as Message
}

function image(url: string): AttachmentRef {
  return { id: url, kind: 'image', url, filename: 'a.png', size: 1 } as unknown as AttachmentRef
}

const resolve = (url: string): string | null => `/files${url}`

describe('图片预览图集', () => {
  it('按消息顺序收集，并把相对地址补绝对', () => {
    const urls = collectGalleryUrls([message('m1', [image('/a.png')]), message('m2', [image('/b.png')])], resolve)
    expect(urls).toEqual(['/files/a.png', '/files/b.png'])
  })

  it('跳过非图片附件', () => {
    const file = { id: 'f1', kind: 'file', url: '/doc.pdf', filename: 'd.pdf', size: 2 } as unknown as AttachmentRef
    const urls = collectGalleryUrls([message('m1', [file, image('/a.png')])], resolve)
    expect(urls).toEqual(['/files/a.png'])
  })

  it('同一张图只留一次，翻页不会重复', () => {
    const urls = collectGalleryUrls(
      [message('m1', [image('/a.png'), image('/a.png')]), message('m2', [image('/a.png')])],
      resolve,
    )
    expect(urls).toEqual(['/files/a.png'])
  })

  it('解析失败时退回原始地址，不丢图', () => {
    const urls = collectGalleryUrls([message('m1', [image('https://cdn.test/x.png')])], () => null)
    expect(urls).toEqual(['https://cdn.test/x.png'])
  })

  it('没有附件时不产出空串', () => {
    expect(collectGalleryUrls([message('m1', [])], resolve)).toEqual([])
  })
})
