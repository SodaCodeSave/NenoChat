import { describe, expect, it } from 'vitest'
import source from './ui.ts?raw'
import appearanceSource from '@/components/settings/sections/AppearanceSettings.vue?raw'
import messageItemSource from '@/components/chat/MessageItem.vue?raw'
import messageListSource from '@/components/chat/MessageList.vue?raw'

describe('消息样式：扁平流式 + QQ 气泡', () => {
  it('ui store 只保留两档样式，旧简洁对话读数按气泡样式处理', () => {
    expect(source).toContain("export type MessageStyle = 'discord' | 'qq'")
    expect(source).toContain("if (raw === 'qq' || raw === 'simple') return 'qq'")
    expect(source).toContain('function setMessageStyle(next: MessageStyle): void {')
  })

  it('ui store 提供六项显示开关并默认全部开启', () => {
    expect(source).toContain('export interface MessageDisplayFlags')
    for (const key of ['otherBubble', 'ownBubble', 'otherAvatar', 'ownAvatar', 'otherId', 'ownId']) {
      expect(source).toContain(`${key}: true`)
    }
    expect(source).toContain('function setMessageDisplay(key: MessageDisplayKey, next: boolean): void {')
    expect(source).toContain(
      'localStorage.setItem(MESSAGE_DISPLAY_KEY, JSON.stringify(messageDisplay.value))',
    )
  })

  it('外观设置只提供两档样式，并在气泡样式下展示六个开关', () => {
    expect(appearanceSource).not.toContain('简洁对话')
    expect(appearanceSource).toContain("{ value: 'qq', label: 'QQ 气泡' }")
    expect(appearanceSource).toContain("v-if=\"ui.messageStyle === 'qq'\"")
    for (const key of ['otherBubble', 'ownBubble', 'otherAvatar', 'ownAvatar', 'otherId', 'ownId']) {
      expect(appearanceSource).toContain(`key: '${key}'`)
    }
    expect(appearanceSource).toContain(
      '@update:model-value="ui.setMessageDisplay(item.key, $event)"',
    )
  })

  it('消息项按发送方读取气泡、头像与 ID 开关', () => {
    expect(messageItemSource).not.toContain('isSimple')
    expect(messageItemSource).toContain('const ownSide = computed(() => isQq.value && props.isOwn)')
    expect(messageItemSource).toContain(
      'props.isOwn ? ui.messageDisplay.ownBubble : ui.messageDisplay.otherBubble',
    )
    expect(messageItemSource).toContain(
      'props.isOwn ? ui.messageDisplay.ownAvatar : ui.messageDisplay.otherAvatar',
    )
    expect(messageItemSource).toContain(
      'props.isOwn ? ui.messageDisplay.ownId : ui.messageDisplay.otherId',
    )
    expect(messageItemSource).toContain(
      'const bubbleEnabled = computed(() => isQq.value && showBubbleSide.value)',
    )
    expect(messageItemSource).toContain('<div v-if="showAvatar" class="w-9 shrink-0">')
    expect(messageItemSource).toContain('v-if="showIdentityHeader"')
  })

  it('生图等待动画在对方头像关闭时不保留头像列占位', () => {
    expect(messageListSource).toContain(
      "() => ui.messageStyle !== 'qq' || ui.messageDisplay.otherAvatar",
    )
    expect(messageListSource).toContain(
      '<div v-if="waitAvatarVisible" class="w-9 shrink-0" aria-hidden="true" />',
    )
  })
})
