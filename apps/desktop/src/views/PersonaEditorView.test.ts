import { describe, expect, it } from 'vitest'
import source from './PersonaEditorView.vue?raw'
import routerSource from '../app/router.ts?raw'
import navRailSource from '../components/layout/NavRail.vue?raw'
import mobileTabSource from '../components/layout/MobileTabBar.vue?raw'
import layoutSource from '../layouts/MainLayout.vue?raw'
import { PERSONA_SECTION_LIST, PERSONA_SECTIONS } from '../components/settings/persona-sections'

describe('角色设置独立页面路由', () => {
  it('新建与编辑各有独立路由，不再挂在设置页的 section 里', () => {
    expect(routerSource).toContain("path: '/persona/new'")
    expect(routerSource).toContain("name: 'persona-new'")
    expect(routerSource).toContain("path: '/persona/:personaId'")
    expect(routerSource).toContain("name: 'persona-editor'")
    expect(routerSource).toContain("component: () => import('@/views/PersonaEditorView.vue')")
    // 设置页的路由保持原样，角色设置只是独立成页而非替换掉整块设置
    expect(routerSource).toContain("path: '/settings/:section?'")
  })

  it('角色设置属于设置区：导航与手机底栏仍点亮设置，子页面隐藏底栏', () => {
    expect(navRailSource).toContain("route.path.startsWith('/persona')")
    expect(mobileTabSource).toContain("route.path.startsWith('/persona')")
    expect(layoutSource).toContain("route.name !== 'persona-editor'")
    expect(layoutSource).toContain("route.name !== 'persona-new'")
  })
})

describe('PersonaEditorView 桌面两栏布局', () => {
  it('左侧是分组目录，右侧是滚动表单', () => {
    expect(source).toContain('PERSONA_SECTION_LIST')
    expect(source).toContain('@click="goToSection(section.id)"')
    expect(source).toContain('ref="scrollEl"')
    // 目录只在宽屏出现，窄屏用横向胶囊
    expect(source).toContain('hidden w-[188px]')
    expect(source).toContain('lg:hidden')
  })

  it('目录图标在选中分组上切到实心', () => {
    expect(source).toContain(':filled="activeSection === section.id"')
  })

  it('滚动位置点亮目录，点击目录平滑滚到对应分组', () => {
    expect(source).toContain('function onScroll(): void {')
    expect(source).toContain('scrollIntoView({ block: \'start\', behavior: smoothScrollBehavior() })')
    expect(source).toContain("addEventListener('scroll', onScroll, { passive: true })")
  })

  it('分组定义与表单共用同一份，避免目录跳到空位置', () => {
    for (const section of PERSONA_SECTION_LIST) {
      expect(section.id.startsWith('persona-')).toBe(true)
    }
    expect(PERSONA_SECTIONS.basic.id).toBe('persona-basic')
    expect(PERSONA_SECTIONS.interaction.id).toBe('persona-interaction')
  })
})

describe('PersonaEditorView 保存与离开', () => {
  it('顶部操作栏直接调用表单暴露的保存能力', () => {
    expect(source).toContain('const editor = ref<InstanceType<typeof PersonaEditor> | null>(null)')
    expect(source).toContain('editor?.save()')
    expect(source).toContain(':disabled="!editor?.canSave"')
    expect(source).toContain(':loading="Boolean(editor?.saving)"')
  })

  it('新建保存成功后把地址换成真实角色 id，再保存就是更新', () => {
    expect(source).toContain('if (isCreate.value) {')
    expect(source).toContain("name: 'persona-editor'")
    expect(source).toContain('params: { personaId: next.id }')
  })

  it('有未保存改动时先确认再离开', () => {
    expect(source).toContain('function requestLeave(): void {')
    expect(source).toContain('if (dirty.value) {')
    expect(source).toContain('放弃未保存的改动？')
    expect(source).toContain('@confirm=')
  })

  it('从哪来回哪去，只接受站内路径', () => {
    expect(source).toContain('route.query.from')
    expect(source).toContain("from.startsWith('/') && !from.startsWith('//')")
    expect(source).toContain("'/settings/persona'")
  })

  it('Ctrl/Cmd+S 直接保存，长表单不用回顶部点按钮', () => {
    expect(source).toContain("event.key.toLowerCase() === 's'")
    expect(source).toContain('if (editor.value?.canSave) void editor.value.save()')
  })
})
