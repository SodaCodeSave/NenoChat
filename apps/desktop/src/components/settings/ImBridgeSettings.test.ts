import { describe, expect, it } from 'vitest'
import source from './ImBridgeSettings.vue?raw'
import qqScanSource from './QqScanSetup.vue?raw'
import weixinScanSource from './WeixinScanSetup.vue?raw'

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
    expect(source).toContain('v-for="(row, index) in connections"')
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

  it('每个机器人可删除，删除走手输确认弹窗', () => {
    expect(source).toContain("import TypeToConfirmDialog from '@/components/ui/form/TypeToConfirmDialog.vue'")
    expect(source).toContain('icon="trash" size="sm" variant="danger-ghost"')
    expect(source).toContain('@click="pendingDelete = row"')
    expect(source).toContain('<TypeToConfirmDialog')
    expect(source).toContain(':confirm-text="pendingDelete?.label ?? \'\'"')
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

describe('微信 ClawBot 设置与扫码组件：UI 与组件库对齐', () => {
  it('机器人列表支持微信 ClawBot，接入页提供扫码入口并隐藏群白名单', () => {
    expect(source).toContain("import WeixinScanSetup from './WeixinScanSetup.vue'")
    expect(source).toContain('<WeixinScanSetup')
    expect(source).toContain('微信 ClawBot')
    expect(weixinScanSource).toContain('微信扫码添加')
    expect(source).toContain("selected.adapter !== 'weixin'")
    expect(source).toContain('默认按主人身份继续上面选定的 AI 私聊，无需配对或填写 ID')
    expect(source).not.toContain('主人微信用户 ID')
    expect(source).toContain('weixin_context_missing')
    expect(source).toContain('weixin_session_expired')
  })

  it('微信扫码组件用 Alert、Button 与 TextInput，覆盖扫码、确认与验证码流程', () => {
    expect(weixinScanSource).toContain("import Alert from '@/components/ui/form/Alert.vue'")
    expect(weixinScanSource).toContain("import Button from '@/components/ui/form/Button.vue'")
    expect(weixinScanSource).toContain("import TextInput from '@/components/ui/form/TextInput.vue'")
    expect(weixinScanSource).toContain('<Alert v-if="error" tone="danger">')
    expect(weixinScanSource).toContain('微信扫码添加')
    expect(weixinScanSource).toContain('need_verifycode')
    expect(weixinScanSource).toContain('提交验证码')
    expect(weixinScanSource).toContain('取消扫码')
    expect(weixinScanSource).not.toContain('text-red-500')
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

describe('外部 IM 设置：添加机器人按钮排版', () => {
  it('三个添加入口共用一行，扫码组件只保留二维码与状态', () => {
    expect(source).toContain('手动添加机器人')
    expect(source).toContain('@click="qqScan?.start()"')
    expect(source).toContain('@click="weixinScan?.start()"')
    expect(source).toContain('<QqScanSetup ref="qqScan" hide-trigger')
    expect(source).toContain('<WeixinScanSetup ref="weixinScan" hide-trigger')
    expect(qqScanSource).toContain('v-if="!hideTrigger"')
    expect(weixinScanSource).toContain('v-if="!hideTrigger"')
    expect(qqScanSource).toContain('defineExpose({ start, pending, busy })')
    expect(weixinScanSource).toContain('defineExpose({ start, pending, busy })')
  })
})

describe('外部 IM 设置：配对指令复制按钮', () => {
  it('私聊和群配对码都带复制按钮，复用错误提示的剪贴板工具', () => {
    expect(source).toContain("import { copyToClipboard } from '@/api/error-display'")
    expect(source).toContain("const copiedCommand = ref<'pairing' | 'group' | null>(null)")
    expect(source).toContain('async function copyCommand(text: string, key:')
    expect(source).toContain('if (!(await copyToClipboard(text))) return')
    expect(source).toContain("copiedCommand.value = key")
    expect(source).toContain("copiedCommand.value = null")
    expect(source).toContain('clearTimeout(copyResetTimer)')
  })

  it('两处按钮各自显示复制/已复制状态，且卸载时清理定时器', () => {
    expect(source).toContain("@click.stop.prevent=\"copyCommand(pairing!.command, 'pairing')\"")
    expect(source).toContain("@click.stop.prevent=\"copyCommand(groupPairing!.command, 'group')\"")
    expect(source.match(/copiedCommand === 'pairing' \? 'copy-pop' : ''/g)?.length).toBeGreaterThanOrEqual(1)
    expect(source.match(/copiedCommand === 'group' \? 'copy-pop' : ''/g)?.length).toBeGreaterThanOrEqual(1)
    expect(source.match(/:name="copiedCommand === 'pairing' \? 'check' : 'copy'"/g)?.length).toBeGreaterThanOrEqual(1)
    expect(source.match(/:name="copiedCommand === 'group' \? 'check' : 'copy'"/g)?.length).toBeGreaterThanOrEqual(1)
  })
})

describe('外部 IM 设置：群配对与名单模式', () => {
  it('提供白名单与黑名单切换，标签随模式变化', () => {
    expect(source).toContain("const GROUP_MODE_OPTIONS = [")
    expect(source).toContain("{ value: 'whitelist', label: '白名单 · 只回应名单内的群' }")
    expect(source).toContain("{ value: 'blacklist', label: '黑名单 · 回应名单外的群' }")
    expect(source).toContain('id="im-group-mode"')
    expect(source).toContain("groupMode === 'blacklist' ? '群黑名单' : '群白名单'")
    expect(source).toContain('groupMode: groupMode.value, allowVisitors: allowVisitors.value')
  })

  it('群 ID 通过一次性配对码获取，配对码可作废', () => {
    expect(source).toContain('/im/connections/${currentId.value}/group-pairing')
    expect(source).toContain('生成群配对码')
    expect(source).toContain('作废旧码')
    expect(source).toContain('在目标群里 @机器人发送')
    expect(source).toContain('配对码五分钟内有效，最多试五次')
    expect(source).toContain('clearGroupPairingDisplay()')
  })

  it('关键概念有可展开说明，字段带可操作的提示', () => {
    expect(source).toContain('第一次使用？按这四步来')
    expect(source).toContain('名词解释：主人、访客、群')
    expect(source).toContain('各自记忆和共享记忆有什么区别？')
    expect(source).toContain('group_openid 在 QQ 里查不到')
    expect(source).toContain('在目标群 @机器人发送')
    expect(source).toContain('白名单：只回应名单里的群，名单为空就忽略所有群')
  })
})
