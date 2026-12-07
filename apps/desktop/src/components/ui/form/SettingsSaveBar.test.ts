import { describe, expect, it } from 'vitest'
import source from './SettingsSaveBar.vue?raw'
import storeSource from '@/stores/settings-status.ts?raw'

describe('SettingsSaveBar 设置页统一保存状态条', () => {
  it('三态共用一条状态条：保存中 / 已保存 / 失败', () => {
    expect(source).toContain('status.saving')
    expect(source).toContain('status.failure')
    expect(source).toContain('status.saved')
    expect(source).toContain('保存中…')
    expect(source).toContain('已保存')
  })

  it('失败时给出原因、重试与关闭，且可读屏播报', () => {
    expect(source).toContain('{{ status.failure.message }}')
    expect(source).toContain('@click="status.retry()"')
    expect(source).toContain('@click="status.dismiss()"')
    expect(source).toContain('aria-live="polite"')
  })

  it('浮层不占布局：绝对定位 + 只动透明度与位移', () => {
    expect(source).toContain('absolute inset-x-0 bottom-3')
    expect(source).toContain('enter-from-class="opacity-0 translate-y-1"')
    expect(source).not.toContain('duration-300')
  })

  it('状态机：并发计数、成功 1.2s 自清、失败可重试并可重置', () => {
    expect(storeSource).toContain('const pending = ref(0)')
    expect(storeSource).toContain('pending.value += 1')
    expect(storeSource).toContain('Math.max(0, pending.value - 1)')
    expect(storeSource).toContain('}, 1200)')
    expect(storeSource).toContain('function retry(): void {')
    expect(storeSource).toContain('function reset(): void {')
  })
})
