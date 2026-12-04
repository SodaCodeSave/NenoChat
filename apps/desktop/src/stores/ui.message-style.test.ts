import { describe, expect, it } from 'vitest'
import source from './ui.ts?raw'
import appearanceSource from '@/components/settings/sections/AppearanceSettings.vue?raw'
import messageItemSource from '@/components/chat/MessageItem.vue?raw'
import messageListSource from '@/components/chat/MessageList.vue?raw'
import conversationViewSource from '@/views/ConversationView.vue?raw'

describe('简洁对话消息样式', () => {
  it('ui store 提供 simple 消息样式并对非法值兜底', () => {
    expect(source).toContain("export type MessageStyle = 'discord' | 'qq' | 'simple'")
    expect(source).toContain("const MESSAGE_STYLES: readonly MessageStyle[] = ['discord', 'qq', 'simple']")
    expect(source).toContain('readEnum(localStorage.getItem(MESSAGE_STYLE_KEY), MESSAGE_STYLES, ')
    expect(source).toContain('function setMessageStyle(next: MessageStyle): void {')
  })

  it('外观设置提供简洁对话选项', () => {
    expect(appearanceSource).toContain("{ value: 'simple', label: '简洁对话' }")
    expect(appearanceSource).toContain(":model-value=\"ui.messageStyle\"")
    expect(appearanceSource).toContain("@update:model-value=\"ui.setMessageStyle($event as MessageStyle)\"")
  })

  it('简洁样式不渲染头像列与默认头部', () => {
    expect(messageItemSource).toContain("const isSimple = computed(() => ui.messageStyle === 'simple')")
    expect(messageItemSource).toContain('<div v-if="!isSimple" class="w-9 shrink-0">')
    expect(messageItemSource).toContain('v-if="showHeader && (!isSimple || simpleHeader)"')
  })

  it('简洁样式下自己的消息包主题色气泡，对方消息保持平铺', () => {
    // 气泡条件里简洁样式只允许自己的消息进气泡
    expect(messageItemSource).toContain('(isQq.value || (isSimple.value && props.isOwn))')
    // 自己的消息靠右排布与 QQ 共用同一套镜像
    expect(messageItemSource).toContain('const ownSide = computed(() => (isQq.value || isSimple.value) && props.isOwn)')
    // 简洁样式参与内容列对齐计算
    expect(messageItemSource).toContain('if (!isQq.value && !isSimple.value) return ')
  })

  it('群聊信息从会话视图一路传到消息行', () => {
    expect(messageItemSource).toContain('isGroup?: boolean')
    expect(messageItemSource).toContain(
      'const simpleHeader = computed(() => isSimple.value && props.isGroup === true && !props.isOwn)',
    )
    expect(messageListSource).toContain('isGroup?: boolean')
    expect(messageListSource).toContain(':is-group="isGroup"')
    expect(conversationViewSource).toContain(':is-group="isGroup"')
  })

  it('简洁样式的头部不显示时间、「我」标与已编辑标记', () => {
    expect(messageItemSource).toContain('<span v-if="!isSimple" class="text-[11px] text-muted">')
    expect(messageItemSource).toContain('<span v-if="isOwn && !isSimple"')
    expect(messageItemSource).toContain("v-if=\"message.editedAt && !deleted && !isSimple\"")
  })
})
