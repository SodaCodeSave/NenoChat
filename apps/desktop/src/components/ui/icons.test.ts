import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import settingsSource from '@/views/SettingsView.vue?raw'
import iconSource from './Icon.vue?raw'
import { directionalIcons, iconComponents, type IconName } from './icons'

/** 递归收集 desktop 源码下所有 vue 文件 */
function collectVue(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) out.push(...collectVue(full))
    else if (entry.endsWith('.vue')) out.push(full)
  }
  return out
}

describe('图标映射', () => {
  it('每个语义名都对应一个图标组件', () => {
    const names = Object.keys(iconComponents) as IconName[]
    expect(names.length).toBeGreaterThan(0)
    for (const name of names) {
      expect(iconComponents[name], name).toBeTruthy()
    }
  })

  it('左侧设置分区的图标互不重复', () => {
    const sections = settingsSource.split('const allSections')[1]?.split('const groups')[0] ?? ''
    const sectionIcons = [...sections.matchAll(/^    icon: '([A-Za-z]+)',$/gm)].map((match) => match[1])
    expect(sectionIcons.length).toBeGreaterThan(0)
    expect(new Set(sectionIcons).size).toBe(sectionIcons.length)
  })

  it('右侧目录的小分区图标互不重复', () => {
    const sections = settingsSource.split('const allSections')[1]?.split('const groups')[0] ?? ''
    const anchorIcons = [...sections.matchAll(/, icon: '([A-Za-z]+)' \}/g)].map((match) => match[1])
    expect(anchorIcons.length).toBeGreaterThan(0)
    expect(new Set(anchorIcons).size).toBe(anchorIcons.length)
  })
})

describe('设置卡片与目录图标一致', () => {
  it('正文小分区卡片的图标与右侧目录对应项一致', () => {
    const sections = settingsSource.split('const allSections')[1]?.split('const groups')[0] ?? ''
    const components = settingsSource.split('const sectionComponents = {')[1]?.split('}')[0] ?? ''
    const componentOf = new Map(
      [...components.matchAll(/^  (?:'([^']+)'|(\w+)): (\w+),$/gm)].map((m) => [m[1] ?? m[2], m[3]]),
    )
    const srcDir = new URL('../../', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')
    const files = collectVue(join(srcDir, 'components', 'settings'))
    const checked: string[] = []

    // 按分区逐一比对：id 会跨分区重名（background 等），必须限定在对应组件文件内
    const blocks = sections.split(/\r?\n  \{\r?\n    key: '/).slice(1)
    for (const block of blocks) {
      const sectionKey = block.slice(0, block.indexOf("',"))
      const component = componentOf.get(sectionKey)
      if (!component) continue
      const file = files.find((path) => path.endsWith(`\\${component}.vue`) || path.endsWith(`/${component}.vue`))
      if (!file) continue
      const anchorIcons = new Map(
        [...block.matchAll(/id: '([^']+)'[^}]*icon: '([A-Za-z]+)' \}/g)].map((m) => [m[1], m[2]]),
      )
      const source = readFileSync(file, 'utf8')
      for (const card of source.match(/<SettingsCard\b[\s\S]*?>/g) ?? []) {
        const id = card.match(/\bid="([^"]+)"/)?.[1]
        const icon = card.match(/\bicon="([^"]+)"/)?.[1]
        if (!id || !icon || !anchorIcons.has(id)) continue
        expect(icon, `${file} ${id}`).toBe(anchorIcons.get(id))
        checked.push(id)
      }
    }
    expect(checked.length).toBeGreaterThan(20)
  })
})

describe('按钮图标覆盖', () => {
  it('每个 Button 都带 icon，纯文字按钮不再出现', () => {
    const srcDir = new URL('../..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')
    const bare: string[] = []
    for (const file of collectVue(srcDir)) {
      const source = readFileSync(file, 'utf8')
      const buttons = source.match(/<Button\b[\s\S]*?(?:\/>|<\/Button>)/g) ?? []
      for (const button of buttons) {
        if (!/\bicon=/.test(button)) bare.push(`${file}: ${button.slice(0, 60).replace(/\s+/g, ' ')}`)
      }
    }
    expect(bare, bare.join('\n')).toEqual([])
  })
})

describe('图标渲染', () => {
  it('填充态交给 Phosphor 的 weight，不再维护实心路径表', () => {
    expect(iconSource).toContain("props.filled ? 'fill' : 'regular'")
    expect(iconSource).toContain(':weight="weight"')
  })

  it('方向图标走旋转回弹，其余走放大回弹', () => {
    expect(iconSource).toContain('directionalIcons.has(props.name)')
    expect(iconSource).toContain("'icon-motion-rotate' : 'icon-motion-scale'")
    expect(iconSource).toContain(':class="motionClass"')
  })
})

describe('悬浮动效分类', () => {
  it('有指向的图标都归到旋转组', () => {
    for (const name of ['arrowUp', 'arrowLeft', 'chevronDown', 'chevronRight', 'send', 'reply', 'forward'] as IconName[]) {
      expect(directionalIcons.has(name), name).toBe(true)
    }
  })

  it('齿轮与倾斜图标也走旋转', () => {
    for (const name of ['settings', 'search', 'paperclip', 'edit', 'pin', 'check', 'close', 'copy'] as IconName[]) {
      expect(directionalIcons.has(name), name).toBe(true)
    }
  })

  it('月亮与装饰类造型也走旋转', () => {
    for (const name of ['moon', 'compass', 'sparkles', 'megaphone', 'volume', 'plug'] as IconName[]) {
      expect(directionalIcons.has(name), name).toBe(true)
    }
  })

  it('无明确指向的图标归到放大组', () => {
    for (const name of ['bell', 'heart', 'folder', 'users', 'image'] as IconName[]) {
      expect(directionalIcons.has(name), name).toBe(false)
    }
  })

  it('分类里的名字都是已定义的语义名', () => {
    for (const name of directionalIcons) {
      expect(iconComponents[name], name).toBeTruthy()
    }
  })
})
