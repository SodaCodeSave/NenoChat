import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import source from './ui.ts?raw'
import appearanceSource from '@/components/settings/sections/AppearanceSettings.vue?raw'
import inputSource from '@/components/chat/MessageInput.vue?raw'
import iconsSource from '@/components/ui/icons.ts?raw'

const cssSource = readFileSync(
  fileURLToPath(new URL('../styles/index.css', import.meta.url)),
  'utf8',
)

describe('输入框样式切换', () => {
  it('ui store 提供本地持久化的 inputStyle，默认经典并对非法值兜底', () => {
    expect(source).toContain("const INPUT_STYLE_KEY = 'nenochat.inputStyle'")
    expect(source).toContain("export type InputStyle = 'classic' | 'capsule'")
    expect(source).toContain("return INPUT_STYLES.includes(raw as InputStyle) ? (raw as InputStyle) : 'classic'")
    expect(source).toContain('const inputStyle = ref<InputStyle>(')
    expect(source).toContain('function setInputStyle(next: InputStyle): void {')
  })

  it('外观设置提供经典/胶囊切换', () => {
    expect(appearanceSource).toContain('label="输入样式"')
    expect(appearanceSource).toContain(":model-value=\"ui.inputStyle\"")
    expect(appearanceSource).toContain("@update:model-value=\"ui.setInputStyle($event as InputStyle)\"")
    expect(appearanceSource).toContain("{ value: 'classic', label: '经典' }")
    expect(appearanceSource).toContain("{ value: 'capsule', label: '胶囊' }")
  })

  it('输入框不再画顶部分隔线，两种样式都靠投影悬浮', () => {
    expect(inputSource).not.toContain('class="border-t border-line bg-surface px-3 pt-2"')
    expect(inputSource).toContain('field-shell-capsule')
    expect(inputSource).toContain("capsule ? 'field-shell-capsule rounded-[22px]' : 'rounded-xl'")
    expect(cssSource).toContain('.field-shell-capsule {')
    expect(cssSource).toContain('box-shadow: var(--field-shadow-focus);')
  })

  it('胶囊样式用加号收起附件与表情入口', () => {
    expect(inputSource).toContain('v-if="capsule"')
    expect(inputSource).toContain('@click="togglePlusMenu"')
    expect(inputSource).toContain('@click="openAttachmentFromPlus"')
    expect(inputSource).toContain('@click="openEmojiFromPlus"')
    expect(inputSource).toContain('<Icon name="plus" :size="14" />')
    expect(inputSource).toContain('<Icon name="paperclip" :size="15" class="text-muted" />')
    expect(inputSource).toContain('<Icon name="smile" :size="15" class="text-muted" />')
    expect(inputSource).not.toContain('<Icon v-else name="mic" :size="16" />')
  })

  it('空输入显示语音按钮，转写结果写回输入框', () => {
    expect(inputSource).toContain('v-else-if="canSend"')
    expect(inputSource).toContain('v-else-if="asrReady"')
    expect(inputSource).toContain('aria-label="语音转文字"')
    expect(inputSource).toContain('@click="toggleAsr"')
    expect(inputSource).toContain('connectorApi.transcribe(')
    expect(inputSource).toContain('text.value = current ? `${current}${needsSpace ? \' \' : \'\'}${transcript}` : transcript')
    // 模拟识别文案已经下线，不再硬编码假文本
    expect(inputSource).not.toContain('VOICE_TRANSCRIPT_MOCK')
    expect(inputSource).not.toContain('voiceListening')
  })

  it('胶囊发送按钮用向上箭头图标', () => {
    expect(iconsSource).toContain("arrowUp: 'M12 19V5M6 11l6-6 6 6'")
    expect(inputSource).toContain('<Icon name="arrowUp" :size="14" />')
  })
})
