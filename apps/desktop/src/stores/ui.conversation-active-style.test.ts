import { describe, expect, it } from 'vitest'
import source from './ui.ts?raw'
import appearanceSource from '@/components/settings/sections/AppearanceSettings.vue?raw'
import previewSource from '@/components/ui/form/SettingOptionPreview.vue?raw'
import itemSource from '@/components/layout/ConversationItem.vue?raw'
import conversationListSource from '@/components/layout/ConversationList.vue?raw'

describe('会话列表选中样式', () => {
  it('ui store 提供两种选中样式并对非法值兜底为遮罩', () => {
    expect(source).toContain("export type ConversationActiveStyle = 'mask' | 'accent'")
    expect(source).toContain(
      "const CONVERSATION_ACTIVE_STYLES: readonly ConversationActiveStyle[] = ['mask', 'accent']",
    )
    expect(source).toContain('localStorage.getItem(CONVERSATION_ACTIVE_STYLE_KEY)')
    expect(source).toContain('function setConversationActiveStyle(next: ConversationActiveStyle): void {')
  })

  it('外观设置提供遮罩与主题色两档，默认跟随 store', () => {
    expect(appearanceSource).toContain(":model-value=\"ui.conversationActiveStyle\"")
    expect(appearanceSource).toContain("{ value: 'mask', label: '灰底遮罩' }")
    expect(appearanceSource).toContain("{ value: 'accent', label: '主题色' }")
    expect(appearanceSource).toContain(
      "@update:model-value=\"ui.setConversationActiveStyle($event as ConversationActiveStyle)\"",
    )
  })

  it('两档各有会话列表缩略预览', () => {
    expect(previewSource).toContain("| 'conversationActive'")
    expect(previewSource).toContain("kind === 'conversationActive'")
    expect(appearanceSource).toContain('kind="conversationActive"')
  })

  it('选中态按样式切换灰底或实心主题色', () => {
    expect(itemSource).toContain(
      "const activeAccent = computed(() => props.active && ui.conversationActiveStyle === 'accent')",
    )
    expect(itemSource).toContain("props.active ? 'conv-row-active' : 'hover:bg-surface-2'")
    expect(conversationListSource).toContain(
      "ui.conversationActiveStyle === 'accent' ? 'bg-accent' : 'bg-selected'",
    )
    expect(conversationListSource).toContain('class="conv-indicator"')
  })

  it('实心主题色底时文字与角标反色，徽章改灰底保持可读', () => {
    expect(itemSource).toContain("activeAccent ? 'text-accent-text' : 'text-text-strong'")
    expect(itemSource).toContain("activeAccent ? 'text-accent-text' : 'text-mention'")
    expect(itemSource).toContain("activeAccent ? 'muted' : 'mention'")
    expect(itemSource).toContain("activeAccent ? 'muted' : 'accent'")
  })

  it('手机端会话列表不显示选中遮罩，返回主页不留上次的选中态', () => {
    expect(conversationListSource).toContain(':active="!props.mobile && item.id === conversations.activeId"')
    expect(conversationListSource).toContain('if (props.mobile) {\n    activeIndicator.visible = false')
  })
})
