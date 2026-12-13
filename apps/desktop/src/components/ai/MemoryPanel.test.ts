import { describe, expect, it } from 'vitest'
import source from './MemoryPanel.vue?raw'

describe('AI 记忆面板', () => {
  it('手机与桌面都常驻显示编辑和删除入口', () => {
    expect(source).not.toContain('group-hover:flex')
    expect(source).toContain('class="mt-0.5 flex justify-end gap-3 text-[11px]"')
    expect(source).toContain('@click="startEdit(item)"')
    expect(source).toContain('@click="askRemove(item.id)"')
  })

  it('删除记忆必须经过确认弹窗', () => {
    expect(source).toContain('import ConfirmDialog from')
    expect(source).toContain('title="忘记这条记忆？"')
    expect(source).toContain('@confirm="confirmRemove"')
    expect(source).toContain('v-model:open="deleteDialogOpen"')
    expect(source).toContain('await aiApi.deleteMemoryItem(props.conversationId, id)')
  })
})
