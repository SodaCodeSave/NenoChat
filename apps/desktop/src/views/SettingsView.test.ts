import { describe, expect, it } from 'vitest'
import source from './SettingsView.vue?raw'
import layoutSource from '../layouts/MainLayout.vue?raw'

describe('手机端设置：分类列表 + 独立设置页', () => {
  it('未选分类时渲染列表页，选中分类后切到详情页', () => {
    expect(source).toContain('const mobileDetail = computed(')
    expect(source).toContain('v-if="ui.isMobile && !mobileDetail"')
  })

  it('列表按「通用 / 智能 / 系统」分组，每项带图标、标题与说明', () => {
    expect(source).toContain('v-for="group in visibleGroups"')
    expect(source).toContain('v-for="key in group.keys"')
    expect(source).toContain('{{ metaOf(key).label }}')
    expect(source).toContain('{{ metaOf(key).description }}')
  })

  it('点击分类把 section 写进路由，而不是原地换内容', () => {
    expect(source).toContain('async function openSection(key: SectionKey): Promise<void> {')
    expect(source).toContain('await router.push(`/settings/${key}`)')
    expect(source).toContain('@click="openSection(key)"')
    // 顶部账号卡直接进账号页
    expect(source).toContain('@click="openSection(\'account\')"')
  })

  it('详情页顶部用返回箭头回列表，深链进入时退化成替换', () => {
    expect(source).toContain('function backToList(): void {')
    expect(source).toContain("if (router.options.history.state.back) router.back()")
    expect(source).toContain("void router.replace('/settings')")
    expect(source).toContain('aria-label="返回设置"')
  })

  it('不再有下拉选择框与横向锚点胶囊', () => {
    expect(source).not.toContain('chevronDown')
    expect(source).not.toContain('mobileMenuOpen')
    expect(source).not.toContain('anchors.length > 1')
  })

  it('列表页保留搜索框，按分类名与设置项名过滤', () => {
    expect(source).toContain('placeholder="搜索设置项，如 主题、通知、备份"')
    expect(source).toContain('const mobileHits = computed(')
    expect(source).toContain('v-for="hit in mobileHits"')
  })

  it('二级页保留底栏，MainLayout 不排除设置路由', () => {
    expect(layoutSource).toContain("route.name !== 'conversation-settings'")
    expect(layoutSource).not.toContain("route.name !== 'settings'")
  })
})
