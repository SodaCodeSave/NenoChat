import { describe, expect, it } from 'vitest'
import source from './ImBridgeSettings.vue?raw'
import qqScanSource from './QqScanSetup.vue?raw'

describe('外部 IM 设置：UI 与组件库对齐', () => {
  it('错误与通知统一用 Alert，不再有裸红色 p', () => {
    expect(source).toContain("import Alert from '@/components/ui/form/Alert.vue'")
    expect(source).toContain('<Alert v-if="error" tone="danger">{{ error }}</Alert>')
    expect(source).toContain('<Alert v-else-if="notice" tone="success">{{ notice }}</Alert>')
    expect(source).not.toContain('text-red-500')
  })

  it('下拉框换成 Select，开关换成 Switch，不再有原生 select 与 checkbox', () => {
    expect(source).toContain("import Select from '@/components/ui/form/Select.vue'")
    expect(source).toContain("import Switch from '@/components/ui/form/Switch.vue'")
    expect(source).toContain('id="im-session"')
    expect(source).toContain('<Switch v-model="draft.sandbox"')
    expect(source).toContain('<Switch v-model="allowVisitors"')
    expect(source).not.toMatch(/<select[\s>]/)
    expect(source).not.toMatch(/<input[^>]*type="checkbox"/)
  })

  it('机器人以列表展示，每行可编辑并在行内展开表单', () => {
    expect(source).toContain('v-for="row in connections"')
    expect(source).toContain("editConnection('edit', row.id)")
    expect(source).toContain("editor === 'edit' && editingId === row.id")
    expect(source).toContain(':id="`im-label-${row.id}`"')
    expect(source).not.toContain('id="im-bot"')
  })

  it('表单项用 Field 包裹，配统一的标签与提示', () => {
    expect(source).toContain("import Field from '@/components/ui/form/Field.vue'")
    expect(source).toContain('<Field label="连接名称" for-id="im-label">')
    expect(source).toContain('<Field label="记忆模式" for-id="im-memory-mode"')
    expect(source).toContain('<Field label="对访客公开的人设" for-id="im-public-prompt">')
  })

  it('四张卡片都有锚点 id、标题与图标，id 与右侧目录一致', () => {
    for (const id of ['im-connections', 'im-access', 'im-role', 'im-events']) {
      expect(source).toContain(`id="${id}"`)
    }
    expect(source).toContain('title="机器人连接"')
    expect(source).toContain('title="接入与私聊"')
    expect(source).toContain('title="访客角色与记忆"')
    expect(source).toContain('title="最近回复"')
    // 每张卡片都带 description 与 icon，和连接器/语音页的卡片规格一致
    const cardIds = [...source.matchAll(/<SettingsCard[\s\S]*?>/g)].map((match) => match[0])
    for (const card of cardIds.filter((item) => item.includes('id="im-'))) {
      expect(card).toContain('description=')
      expect(card).toContain('icon=')
    }
  })

  it('按钮统一尺寸与变体，主操作用 primary', () => {
    expect(source).toContain('<Button icon="check" size="sm" variant="primary" type="submit" :disabled="busy">保存连接</Button>')
    expect(source).toContain('<Button icon="check" size="sm" variant="primary" type="submit" :disabled="busy">保存接入</Button>')
    expect(source).toContain('<Button icon="check" size="sm" variant="primary" type="submit" :disabled="busy">保存角色设置</Button>')
  })

  it('角色会话下拉项带头像，头像数据由服务端会话查询提供', () => {
    expect(source).toContain('avatarUrl: string | null')
    expect(source).toContain('avatar: { src: item.avatarUrl, name: item.personaName, seed: item.personaId }')
  })

  it('每个机器人可删除，删除走确认弹窗', () => {
    expect(source).toContain("import ConfirmDialog from '@/components/ui/form/ConfirmDialog.vue'")
    expect(source).toContain('icon="trash" size="sm" variant="danger-ghost"')
    expect(source).toContain('@click="pendingDelete = row"')
    expect(source).toContain('<ConfirmDialog')
    expect(source).toContain('v-model:open="deleteOpen"')
    expect(source).toContain("http.delete(`${API_PREFIX}/im/connections/${row.id}`)")
    expect(source).toContain('await select(connections.value[0]?.id ?? \'\')')
  })

  it('保留配对与扫码的关键文案，改造只动 UI 不动功能', () => {
    expect(source).toContain('主人 QQ 号（你本人的 QQ 数字账号）')
    expect(source).toContain('出站 WebSocket（无需公网 IP）')
    expect(source).toContain('签名 Webhook（需要公网 HTTPS）')
    expect(source).toContain('<QqScanSetup')
    expect(source).toContain('act(load)')
    expect(source).toContain('refreshStatus()')
  })
})

describe('QQ 扫码组件：UI 与组件库对齐', () => {
  it('错误与状态提示统一用 Alert，不再有裸红色 p', () => {
    expect(qqScanSource).toContain("import Alert from '@/components/ui/form/Alert.vue'")
    expect(qqScanSource).toContain('<Alert v-if="error" tone="danger">')
    expect(qqScanSource).not.toContain('text-red-500')
  })

  it('按钮统一尺寸与变体', () => {
    expect(qqScanSource).toContain('icon="plus" size="sm"')
    expect(qqScanSource).toContain('icon="close" size="sm" variant="ghost"')
  })

  it('保留扫码流程的关键文案', () => {
    expect(qqScanSource).toContain('手机 QQ 扫码添加')
    expect(qqScanSource).toContain('在此设备打开腾讯授权页')
    expect(qqScanSource).toContain('取消扫码')
  })
})
