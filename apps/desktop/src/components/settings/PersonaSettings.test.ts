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

describe('角色列表窄屏布局', () => {
  it('名字独占一行，tag 排在下一行，不被 shrink-0 的标签挤没', () => {
    const rowStart = source.indexOf('v-for="persona in personas"')
    const rowEnd = source.indexOf('</button>', rowStart)
    const row = source.slice(rowStart, rowEnd)

    const name = row.indexOf('{{ persona.name }}')
    const firstTag = row.indexOf('v-if="persona.relationship"')
    const summary = row.indexOf('persona.interests.length > 0')

    expect(name).toBeGreaterThan(-1)
    expect(firstTag).toBeGreaterThan(name)
    expect(summary).toBeGreaterThan(firstTag)

    const nameLine = row.slice(0, firstTag)
    expect(nameLine).toContain('truncate')
    expect(nameLine).not.toContain('shrink-0')

    expect(row).toContain('flex flex-wrap items-center gap-1 text-[11px] text-muted')
    expect(row).toContain('min-w-0 flex-1 truncate')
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
    for (const key of ['prompt', 'voice', 'greeting', 'model', 'interaction']) {
      expect(editorSource).toContain(`:meta="PERSONA_SECTIONS.${key}"`)
    }
    // 基础设定与角色卡的标题提示随格式变化，用继承共享定义后的 meta
    expect(editorSource).toContain(':meta="basicSectionMeta"')
    expect(editorSource).toContain(':meta="cardSectionMeta"')
    expect(editorSource).toContain('...PERSONA_SECTIONS.basic')
    expect(editorSource).toContain('...PERSONA_SECTIONS.card')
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
describe('角色设定格式：旧版与新版互不干扰', () => {
  it('新版字段只在结构化格式下渲染', () => {
    const start = editorSource.indexOf(`<template v-if="promptFormat === 'structured'">`)
    const end = editorSource.indexOf('</template>', start)
    const block = editorSource.slice(start, end)
    expect(block).toContain('persona-description')
    expect(block).toContain('persona-personality')
    expect(block).toContain('persona-scenario')
  })

  it('外貌字段放在新版设定区，并写明只供生图使用', () => {
    const block = editorSource.slice(
      editorSource.indexOf(`<template v-if="promptFormat === 'structured'">`),
      editorSource.indexOf('</template>', editorSource.indexOf(`<template v-if="promptFormat === 'structured'">`)),
    )
    expect(block).toContain('persona-appearance')
    expect(block).toContain('只供生图工具按需使用，不会进入日常聊天提示词')
    expect(editorSource).toContain('appearance: persona.appearance ?? null')
  })

  it('参考图字段跟外貌摆在一起，地址随人设一起存取', () => {
    const block = editorSource.slice(
      editorSource.indexOf(`<template v-if="promptFormat === 'structured'">`),
      editorSource.indexOf('</template>', editorSource.indexOf(`<template v-if="promptFormat === 'structured'">`)),
    )
    expect(block).toContain('persona-reference-image')
    expect(block).toContain('<ReferenceImageField')
    expect(block).toContain('@change="form.referenceImageUrl = $event"')
    expect(editorSource).toContain('referenceImageUrl: persona.referenceImageUrl ?? null')
    expect(editorSource).toContain('referenceImageUrl: null')
  })

  it('旧版正文只在旧版格式下渲染，新版格式只留一行状态提示', () => {
    const comment = editorSource.indexOf('旧版正文只在旧版格式下出现')
    const legacyBranch = editorSource.indexOf(`v-if="promptFormat === 'legacy'"`, comment)
    const textarea = editorSource.indexOf('旧版长文本设定', comment)
    const hiddenNote = editorSource.indexOf(`v-else-if="cardChars > 0"`, comment)

    expect(comment).toBeGreaterThan(-1)
    expect(legacyBranch).toBeGreaterThan(comment)
    expect(textarea).toBeGreaterThan(legacyBranch)
    expect(hiddenNote).toBeGreaterThan(textarea)
    // 收起时明说还有多少字，并提供切回旧版的入口，避免以为内容丢了
    expect(editorSource).toContain('旧版正文里还有')
    expect(editorSource).toContain(`@click="setPromptFormat('legacy')"`)
  })

  it('AI 迁移入口只在旧版格式下出现', () => {
    const wrapper = editorSource.indexOf(
      'class="animate-rise-in mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2"',
    )
    const button = editorSource.indexOf('用 AI 迁移到新版')
    const close = editorSource.indexOf('</div>', wrapper)

    expect(wrapper).toBeGreaterThan(-1)
    expect(button).toBeGreaterThan(wrapper)
    expect(button).toBeLessThan(close)
    expect(editorSource.slice(wrapper - 200, wrapper)).toContain(`v-if="promptFormat === 'legacy'"`)
  })

  it('切格式只改编辑视图，不会清掉另一份内容', () => {
    const setter = editorSource.indexOf('function setPromptFormat')
    const block = editorSource.slice(setter, setter + 400)
    expect(block).toContain('form.value.promptFormat = next')
    expect(block).not.toContain('form.value.card = null')
    expect(block).not.toContain('form.value.description = null')
  })
})

describe('新建角色与角色卡入口', () => {
  it('新建角色默认就是新版格式', () => {
    const empty = editorSource.slice(
      editorSource.indexOf('function emptyForm'),
      editorSource.indexOf('function fromPersona'),
    )
    expect(empty).toContain("promptFormat: 'structured'")
  })

  it('导入与导出放在表单最上面，角色卡分组不再重复放按钮', () => {
    const top = editorSource.indexOf('粘贴长文拆分')
    const firstSection = editorSource.indexOf('<PersonaSection')
    expect(top).toBeGreaterThan(-1)
    expect(top).toBeLessThan(firstSection)

    const cardSection = editorSource.indexOf(':meta="cardSectionMeta"')
    expect(editorSource.indexOf('导入角色卡', cardSection)).toBe(-1)
    expect(editorSource.indexOf('导出角色卡', cardSection)).toBe(-1)
  })

  it('粘贴长文弹窗交给 AI 拆成新版字段，原文留档进旧版正文', () => {
    expect(editorSource).toContain('粘贴角色设定，交给 AI 拆分')
    expect(editorSource).toContain('function openSplit')
    expect(editorSource).toContain('async function splitWithAi')
    expect(editorSource).toContain('applyUpgradeDraft(result.draft)')
    expect(editorSource).toContain('form.value.card = text')
    // 拆分只带原文，不把表单里已有的内容当输入
    expect(editorSource).toContain("systemPrompt: '',")
    expect(editorSource).toContain('v-model:open="splitOpen"')
  })
})
