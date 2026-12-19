import { readFileSync, readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const worldDir = new URL('./', import.meta.url)
const viewsDir = new URL('../../views/', import.meta.url)

function collectVue(dir: URL, predicate: (name: string) => boolean = () => true): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.vue') && predicate(entry.name))
    .map((entry) => readFileSync(new URL(entry.name, dir), 'utf8'))
}

const worldSources = [
  ...collectVue(worldDir),
  ...collectVue(viewsDir, (name) => name.startsWith('World')),
  readFileSync(new URL('../settings/sections/NenoWorldSettings.vue', import.meta.url), 'utf8'),
]

describe('NenoWorld 界面与设计规范一致', () => {
  it('字号只用规范档位', () => {
    const banned = ['text-[9.5px]', 'text-[10.5px]', 'text-[11.5px]', 'text-[12.5px]', 'text-[26px]']
    for (const source of worldSources) {
      for (const token of banned) expect(source).not.toContain(token)
      expect(source).not.toMatch(/\btext-sm\b/)
    }
  })

  it('四个世界页面标题统一 16px', () => {
    for (const name of ['WorldHubView.vue', 'WorldMapView.vue', 'WorldCreateView.vue', 'WorldEditView.vue']) {
      const source = readFileSync(new URL(name, viewsDir), 'utf8')
      expect(source, name).toMatch(/<h1[^>]*text-\[16px\] font-semibold/)
    }
  })

  it('不残留旧描边、毛玻璃与无效色类', () => {
    const banned = ['hover:border-accent', 'text-primary', 'border-border', 'backdrop-blur', 'border-[0.5px]']
    for (const source of worldSources) {
      for (const token of banned) expect(source).not.toContain(token)
    }
  })

  it('卡片内子块用 raised 前景面，不用 surface 当提亮色', () => {
    for (const source of worldSources) expect(source).not.toMatch(/rounded-lg bg-surface(?!-)/)
  })

  it('观察层说明不重复堆在页面里', () => {
    const sidePanel = readFileSync(new URL('WorldSidePanel.vue', worldDir), 'utf8')
    expect(sidePanel).not.toContain('这是观察视图')
    const create = readFileSync(new URL('WorldCreateView.vue', viewsDir), 'utf8')
    expect(create).not.toContain('建好以后可以在城市页右上角进编辑')
  })

  it('地图页信息栏走连续信息流，不再逐块套卡片', () => {
    const map = readFileSync(new URL('WorldMapView.vue', viewsDir), 'utf8')
    expect(map).toContain('basis-[45vh]')
    expect(map).toContain('aria-controls="world-details"')
    expect(map.indexOf('<WorldContextActions :map="map"')).toBeLessThan(map.indexOf('<div id="world-details"'))
    expect(map).toContain('columns-1 xl:columns-2')
    expect(map).not.toContain('basis-[42vh]')
    for (const name of [
      'WorldSidePanel.vue',
      'WorldRecap.vue',
      'WorldInventory.vue',
      'WorldHousing.vue',
      'WorldAppointments.vue',
    ]) {
      const source = readFileSync(new URL(name, worldDir), 'utf8')
      expect(source, name).toContain('world-info-block')
      expect(source, name).not.toMatch(/rounded-xl bg-surface-2 px-3 py-2\.5/)
    }
    const css = readFileSync(new URL('../../styles/index.css', import.meta.url), 'utf8')
    expect(css).toContain('.world-info-block')
  })

  it('四个世界页面顶栏统一 48px', () => {
    for (const name of ['WorldHubView.vue', 'WorldMapView.vue', 'WorldCreateView.vue', 'WorldEditView.vue']) {
      const source = readFileSync(new URL(name, viewsDir), 'utf8')
      expect(source, name).toMatch(/<header class="flex h-12 shrink-0/)
      expect(source, name).not.toContain('h-14 shrink-0')
    }
  })

  it('自研 Select 不嵌在 label 里', () => {
    for (const source of worldSources) {
      const labels = source.match(/<label\b[\s\S]*?<\/label>/g) ?? []
      for (const label of labels) expect(label).not.toContain('<Select')
    }
    const select = readFileSync(new URL('../ui/form/Select.vue', import.meta.url), 'utf8')
    expect(select).toContain(":aria-label=\"attrs['aria-label']\"")
  })
})
