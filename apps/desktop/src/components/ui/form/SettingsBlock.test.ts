import { describe, expect, it } from 'vitest'
import source from './SettingsBlock.vue?raw'

describe('SettingsBlock 页内区块标', () => {
  it('只做章节标记，不带卡片外壳，避免与下方卡片标题重复', () => {
    expect(source).toContain('<h3')
    expect(source).toContain('{{ title }}')
    expect(source).not.toContain('bg-surface-2')
    expect(source).not.toContain('rounded-xl')
  })

  it('靠间距而非描边区分区块，符合不画边框的视觉规则', () => {
    expect(source).toContain('pt-2 first:pt-0')
    expect(source).not.toContain('border-t')
    expect(source).not.toContain('border-b')
  })

  it('字号与侧栏分组标一致，不引入新档位', () => {
    expect(source).toContain('text-[11px] font-medium uppercase tracking-wide text-muted')
  })
})
