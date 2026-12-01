import { describe, expect, it } from 'vitest'
import source from './PersonaSettings.vue?raw'
import conversationSettings from '../../views/ConversationSettingsView.vue?raw'
import editorSource from './PersonaEditor.vue?raw'

describe('角色列表只做入口，不再内联表单', () => {
  it('设置页不渲染角色编辑器', () => {
    expect(source).not.toContain('PersonaEditor')
    expect(source).not.toContain('showPersonaForm')
  })

  it('新建与编辑都跳到独立页面，并带上返回地址', () => {
    expect(source).toContain("name: 'persona-new'")
    expect(source).toContain("name: 'persona-editor'")
    expect(source).toContain('params: { personaId: persona.id }')
    expect(source).toContain('query: { from: EDITOR_FROM }')
    expect(source).toContain("const EDITOR_FROM = '/settings/persona'")
  })

  it('列表行本身可点进编辑，右侧保留聊天/编辑/删除', () => {
    expect(source).toContain('@click="startEdit(persona)"')
    expect(source).toContain('@click="openChat(persona)"')
    expect(source).toContain('@click="pendingRemovePersona = persona"')
  })
})

describe('AI 会话设置跳转到角色设置页', () => {
  it('会话设置页不再内联角色编辑器', () => {
    expect(conversationSettings).not.toContain('PersonaEditor')
    expect(conversationSettings).not.toContain('personaProviders')
  })

  it('给出角色摘要与进入独立页的入口', () => {
    expect(conversationSettings).toContain('function openPersonaSettings(): void {')
    expect(conversationSettings).toContain("name: 'persona-editor'")
    expect(conversationSettings).toContain('from: `/settings/conversation/${conversationId.value}`')
    expect(conversationSettings).toContain('角色设置')
  })
})

describe('PersonaEditor 分组表单', () => {
  it('七个分组都用 PersonaSection 渲染，锚点 id 来自共享定义', () => {
    expect(editorSource).toContain("import PersonaSection from './PersonaSection.vue'")
    expect(editorSource).toContain("import { PERSONA_SECTIONS } from './persona-sections'")
    for (const key of ['basic', 'prompt', 'voice', 'greeting', 'card', 'model', 'interaction']) {
      expect(editorSource).toContain(`:meta="PERSONA_SECTIONS.${key}"`)
    }
  })

  it('不再用折叠面板藏高级设定，长表单靠分组与目录承载', () => {
    expect(editorSource).not.toContain('showAdvanced')
    expect(editorSource).not.toContain('高级设定')
  })

  it('保存能力与未保存状态暴露给页面操作栏', () => {
    expect(editorSource).toContain('defineExpose({ save, saving, dirty, canSave, editing, openPreview })')
    expect(editorSource).toContain('const dirty = computed(() => snapshot() !== initialSnapshot.value)')
    // 保存成功后重置基线，未保存标记随之消失
    expect(editorSource).toContain('initialSnapshot.value = snapshot()')
  })
})
