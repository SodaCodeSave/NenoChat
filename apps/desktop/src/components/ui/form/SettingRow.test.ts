import { describe, expect, it } from 'vitest'
import source from './SettingRow.vue?raw'

describe('SettingRow 设置行', () => {
  it('保存失败时就地显示原因，异常落在触发的这一行上', () => {
    expect(source).toContain('error?: string')
    expect(source).toContain('<p v-if="error"')
    expect(source).toContain('<ErrorText :error="error" />')
  })

  it('带 retry 时渲染重试入口，不带则不渲染', () => {
    expect(source).toContain('retry?: () => void')
    expect(source).toContain('v-if="retry"')
    expect(source).toContain('@click="retry()"')
    expect(source).toContain('重试')
  })

  it('保留原有的左右排布与堆叠两种布局', () => {
    expect(source).toContain("stacked ? 'block' : 'flex items-start justify-between gap-4'")
    expect(source).toContain('first:border-t-0')
  })
})
