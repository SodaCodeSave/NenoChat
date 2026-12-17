import { describe, expect, it } from 'vitest'
import personaSource from '../../settings/PersonaSettings.vue?raw'
import storageSource from '../../settings/StorageSettings.vue?raw'
import providerSource from '../../settings/AiSettings.vue?raw'
import imSource from '../../settings/ImBridgeSettings.vue?raw'

describe('重要删除操作用手输确认', () => {
  it('删除角色必须输入角色全名', () => {
    expect(personaSource).toContain("import TypeToConfirmDialog from '@/components/ui/form/TypeToConfirmDialog.vue'")
    expect(personaSource).toContain(':confirm-text="pendingRemovePersona?.name ?? \'\'"')
    expect(personaSource).toContain('subject-label="角色名"')
    expect(personaSource).toContain('confirm-label="删除角色"')
    expect(personaSource).toContain('@confirm="removePersona"')
    expect(personaSource).not.toContain("import ConfirmDialog from")
  })

  it('删除全部聊天记录必须输入固定短语，且保留本机记录勾选', () => {
    expect(storageSource).toContain('confirm-text="删除全部聊天记录"')
    expect(storageSource).toContain('@confirm="deleteServerHistory"')
    expect(storageSource).toContain('type="checkbox"')
    expect(storageSource).toContain('同时删除本机聊天记录')
  })

  it('删除全部 AI 记忆必须输入固定短语', () => {
    expect(storageSource).toContain('confirm-text="删除全部 AI 记忆"')
    expect(storageSource).toContain('@confirm="deleteAiMemories"')
  })

  it('删除服务商必须输入服务商名称', () => {
    expect(providerSource).toContain("import TypeToConfirmDialog from '@/components/ui/form/TypeToConfirmDialog.vue'")
    expect(providerSource).toContain(':confirm-text="pendingRemoveProvider?.name ?? \'\'"')
    expect(providerSource).toContain('subject-label="服务商名称"')
    expect(providerSource).toContain('confirm-label="删除服务商"')
    expect(providerSource).toContain('@confirm="removeProvider"')
  })

  it('删除机器人连接必须输入连接名称', () => {
    expect(imSource).toContain("import TypeToConfirmDialog from '@/components/ui/form/TypeToConfirmDialog.vue'")
    expect(imSource).toContain(':confirm-text="pendingDelete?.label ?? \'\'"')
    expect(imSource).toContain('subject-label="连接名称"')
    expect(imSource).toContain('confirm-label="删除连接"')
    expect(imSource).toContain('@confirm="confirmDelete"')
    expect(imSource).not.toContain("import ConfirmDialog from")
  })
})
