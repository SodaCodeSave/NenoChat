import { describe, expect, it } from 'vitest'
import source from './Segmented.vue?raw'

describe('Segmented 预览插槽', () => {
  it('提供预览时改为纵向布局并容纳缩略图', () => {
    expect(source).toContain("$slots.preview")
    expect(source).toContain("'h-auto min-h-[60px] flex-col gap-1 px-0.5 py-1.5 text-[11px]'")
  })

  it('没有预览时维持原有横向按钮尺寸', () => {
    expect(source).toContain("'h-6 flex-row gap-1.5 px-2 text-[11.5px]'")
    expect(source).toContain("'h-7 flex-row gap-1.5 px-2.5 text-[12.5px]'")
  })

  it('预览插槽拿到当前选项，可按选项值渲染不同缩略图', () => {
    expect(source).toContain('<slot name="preview" :option="option" />')
  })
})
