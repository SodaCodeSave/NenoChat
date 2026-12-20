import { describe, expect, it } from 'vitest'
import revealSource from './GridReveal.vue?raw'
import listSource from './MessageList.vue?raw'
import itemSource from './MessageItem.vue?raw'

/**
 * 图像生成动画的三处修复：
 * 1. 等待动画贴左基线，与 AI 消息正文对齐（对方头像关闭时无头像占位）
 * 2. 手机长按图片只出菜单，不再被抬手的合成 click 打开预览
 * 3. 已揭示完成的图片再次挂载直接显示终态，不重播动画
 */
describe('生图等待动画贴左对齐', () => {
  it('等待行用头像占位 + gap，与消息正文共用左基线', () => {
    const waitRow = listSource.slice(
      listSource.indexOf("row.kind === 'image-reveal-wait'"),
      listSource.indexOf('<ThinkingAnimation'),
    )
    expect(waitRow).toContain('gap-2.5 px-4')
    expect(waitRow).toContain('class="w-9 shrink-0"')
    // 不再用写死的缩进离开消息左基线
    expect(waitRow).not.toContain('pl-[3.25rem]')
  })

  it('对方头像关闭时不显示头像占位，等待动画贴到 px-4', () => {
    const waitRow = listSource.slice(
      listSource.indexOf("row.kind === 'image-reveal-wait'"),
      listSource.indexOf('<ThinkingAnimation'),
    )
    expect(waitRow).toContain('v-if="waitAvatarVisible"')
    expect(listSource).toContain("ui.messageStyle !== 'qq' || ui.messageDisplay.otherAvatar")
  })
})

describe('手机长按图片与 PC 菜单一致', () => {
  it('图片预览点击先消费长按标志，长按不打开预览', () => {
    expect(itemSource).toContain('function previewImage(url: string, event?: MouseEvent): void')
    const fn = itemSource.slice(itemSource.indexOf('function previewImage'), itemSource.indexOf('function previewImage') + 320)
    expect(fn).toContain('press.consumeLongPressed()')
    expect(fn).toContain("emit('preview', url, origin ? origin.getBoundingClientRect() : null)")
  })

  it('图片按钮走 previewImage，并把缩略图位置交给预览做生长动画', () => {
    // Keep the full image off the initial timeline request; the image button opens it from the thumbnail bounds.
    expect(itemSource).toContain('@click="previewImage(attachment.url, $event)"')
    expect(itemSource).toContain(':src="attachment.displayUrl"')
    expect(itemSource).not.toContain('@click="emit(\'preview\', attachment.displayUrl)"')
  })
})

describe('已完成的图片不重播揭示动画', () => {
  it('按 src 缓存已揭示图片，并在会话内持久化', () => {
    expect(revealSource).toContain('settledSources')
    expect(revealSource).toContain("'nenochat.grid-reveal-settled'")
    expect(revealSource).toContain('sessionStorage.getItem(SETTLED_KEY)')
    expect(revealSource).toContain('sessionStorage.setItem(SETTLED_KEY')
  })

  it('命中缓存的图片以终态挂载，不启动动画循环', () => {
    expect(revealSource).toContain('const instant = Boolean(source) && settledSources.has(source)')
    expect(revealSource).toContain('finished.value = instant')
    expect(revealSource).toContain('if (reduce.value || instant) {')
  })

  it('动画播完即落账，之后再次挂载直接显示终态', () => {
    expect(revealSource).toContain('markSettled(source)')
    // 两个落账点：减少动效/命中缓存的 onload，与正常动画完成
    expect(revealSource.match(/markSettled\(source\)/g)?.length).toBeGreaterThanOrEqual(2)
  })
})
