<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { API_PREFIX } from '@nenochat/shared'
import { http } from '@/api/http'
import { copyToClipboard } from '@/api/error-display'
import Icon from '@/components/ui/Icon.vue'
import Alert from '@/components/ui/form/Alert.vue'
import Button from '@/components/ui/form/Button.vue'
import TypeToConfirmDialog from '@/components/ui/form/TypeToConfirmDialog.vue'
import Field from '@/components/ui/form/Field.vue'
import Select from '@/components/ui/form/Select.vue'
import SettingsCard from '@/components/ui/form/SettingsCard.vue'
import Switch from '@/components/ui/form/Switch.vue'
import TextInput from '@/components/ui/form/TextInput.vue'
import Textarea from '@/components/ui/form/Textarea.vue'
import QqScanSetup from './QqScanSetup.vue'
import WeixinScanSetup from './WeixinScanSetup.vue'

type QqMode = 'websocket' | 'webhook'
type GroupMode = 'whitelist' | 'blacklist'

interface Connection {
  id: string
  label: string
  adapter: 'onebot11' | 'qq' | 'weixin'
  enabled: boolean
  status: string
  botId: string
  endpoint: string | null
  hasSecret: boolean
  sandbox: boolean
  qqMode: QqMode | null
  webhook: string | null
  lastEventAt: number | null
  boundId: string | null
  personaId: string | null
  conversationId: string | null
  selectedConversationId: string | null
  whiteList: string[]
  groupMode: GroupMode
  allowVisitors: boolean
}

interface Session { id: string; personaId: string; name: string | null; personaName: string; avatarUrl: string | null }
interface Fact { id: string; content: string }
interface ConnectionsResponse { enabled: boolean; connections: Connection[]; sessions: Session[]; connectionLimit: number }
interface RoleSettings { mode: 'isolated' | 'shared'; publicPrompt: string; facts: Fact[]; proposals: Fact[] }
interface ReplyEvent { id: string; kind: 'private' | 'group'; status: string; reason: string | null; receivedAt: number }

const statusLabels: Record<string, string> = {
  disabled: '已停用', waiting: '等待连接', verified: '回调已验证', connected: '已连接',
  disconnected: '连接中断', credential_error: '凭证无效', endpoint_blocked: '地址未获准',
  qq_gateway_blocked: '网关地址未获准', qq_gateway_intents_denied: '腾讯网关未授权私聊或群消息',
  qq_gateway_rate_limited: '腾讯网关限频，稍后重连',
  weixin_session_expired: '微信登录已失效，请重新扫码添加',
  identity_error: '机器人不匹配', ingress_error: '入站失败',
  pending: '已入队', generating: '生成中', ready: '待发送', sending: '发送中',
  sent: '已确认发送', failed: '失败', expired: '回复已超期', unknown: '发送结果未知',
}
const replyReasons: Record<string, string> = {
  settings_changed: '接入或共享设置已变更', role_unavailable: '角色不可用', session_unavailable: '原会话不可用',
  role_mode_unavailable: '角色与账号的当前模式不匹配', model_unconfigured: '请配置服务器模型',
  client_only_model: '模型凭证只存于客户端', model_disabled: '模型已停用', model_failed: '模型调用失败',
  model_empty: '模型未返回文本', model_timeout: '模型响应超时', reply_window_expired: '已超过被动回复期限',
  napcat_disconnected: '等待 NapCat 重连', napcat_rejected: 'NapCat 拒绝发送', napcat_result_unknown: 'NapCat 回执丢失',
  qq_token_unavailable: '无法取得 QQ 访问凭证', qq_rate_limited: 'QQ 限频', qq_rejected: 'QQ 拒绝发送',
  qq_result_unknown: 'QQ 回执丢失', generation_interrupted: '服务在生成时中断', delivery_interrupted: '服务在发送时中断',
  input_unavailable: '入站消息已删除', invalid_target: '外部会话 ID 无效',
  weixin_context_missing: '缺少微信会话上下文，请先给机器人发一条消息',
  weixin_token_unavailable: '微信登录凭证失效', weixin_token_expired: '微信登录已失效',
  weixin_rejected: '微信拒绝发送', weixin_rate_limited: '微信限频，稍后重试',
  weixin_result_unknown: '微信回执丢失', invalid_endpoint: '连接地址无效',
}
function statusLabel(status: string) { return statusLabels[status] ?? status }
function reasonLabel(reason: string) { return replyReasons[reason] ?? reason }
function adapterLabel(adapter: Connection['adapter']) {
  return adapter === 'onebot11' ? 'NapCat' : adapter === 'qq' ? 'QQ 官方机器人' : '微信 ClawBot'
}

const ADAPTER_OPTIONS = [
  { value: 'onebot11', label: 'NapCat / OneBot 11' },
  { value: 'qq', label: 'QQ 官方机器人' },
]
const QQ_MODE_OPTIONS = [
  { value: 'websocket', label: '出站 WebSocket（无需公网 IP）' },
  { value: 'webhook', label: '签名 Webhook（需要公网 HTTPS）' },
]
const MEMORY_MODE_OPTIONS = [
  { value: 'isolated', label: '各自记忆' },
  { value: 'shared', label: '共享记忆' },
]
const GROUP_MODE_OPTIONS = [
  { value: 'whitelist', label: '白名单 · 只回应名单内的群' },
  { value: 'blacklist', label: '黑名单 · 回应名单外的群' },
]

const endpoint = API_PREFIX + '/im/connections'
const enabled = ref(false)
const connectionLimit = ref(0)
const editor = ref<'create' | 'edit' | null>(null)
const editingId = ref<string | null>(null)
const draft = ref({ label: '', adapter: 'onebot11' as Connection['adapter'], botId: '', endpoint: '', secret: '', sandbox: true, qqMode: 'websocket' as QqMode })
const connections = ref<Connection[]>([])
const sessions = ref<Session[]>([])
const currentId = ref('')
const selected = computed(() => connections.value.find((row) => row.id === currentId.value))

const sessionOptions = computed(() => sessions.value.map((item) => ({
  value: item.id,
  label: `${item.personaName} · ${item.name || '私聊'} · ${item.id.slice(-6)}`,
  avatar: { src: item.avatarUrl, name: item.personaName, seed: item.personaId },
})))
const conversationId = ref('')
const groups = ref('')
const groupMode = ref<GroupMode>('whitelist')
const allowVisitors = ref(false)
const role = ref<RoleSettings | null>(null)
const ownerIdentity = ref('')
const changingOwner = ref(false)
const pairing = ref<{ command: string; expiresAt: number } | null>(null)
const groupPairing = ref<{ command: string; expiresAt: number } | null>(null)
const copiedCommand = ref<'pairing' | 'group' | null>(null)
let copyResetTimer: ReturnType<typeof setTimeout> | undefined
const qqScan = ref<InstanceType<typeof QqScanSetup> | null>(null)
const weixinScan = ref<InstanceType<typeof WeixinScanSetup> | null>(null)
const pendingDelete = ref<Connection | null>(null)
const deleteOpen = computed({
  get: () => pendingDelete.value !== null,
  set: (open: boolean) => { if (!open) pendingDelete.value = null },
})
const review = ref<{ content: string; replaces?: string; proposalId?: string } | null>(null)
const events = ref<ReplyEvent[]>([])
const eventsError = ref(false)
let refreshInFlight: Promise<void> | null = null
const busy = ref(false)
const error = ref('')
const notice = ref('')
let timer: ReturnType<typeof setInterval> | undefined
let pairingTimer: ReturnType<typeof setTimeout> | undefined
let groupPairingTimer: ReturnType<typeof setTimeout> | undefined
let statusRequest = 0

async function act(action: () => Promise<void>) {
  if (busy.value) return
  statusRequest++
  busy.value = true
  error.value = ''
  notice.value = ''
  try { await action() }
  catch (reason) { error.value = reason instanceof Error ? reason.message : '请求失败' }
  finally { busy.value = false }
}

function clearPairingDisplay() {
  clearTimeout(pairingTimer)
  pairing.value = null
}

function clearGroupPairingDisplay() {
  clearTimeout(groupPairingTimer)
  groupPairing.value = null
}

/** 复制配对指令到剪贴板，短暂显示已复制反馈 */
async function copyCommand(text: string, key: 'pairing' | 'group'): Promise<void> {
  if (!(await copyToClipboard(text))) return
  copiedCommand.value = key
  clearTimeout(copyResetTimer)
  copyResetTimer = setTimeout(() => {
    copiedCommand.value = null
  }, 1500)
}

async function loadRole(personaId: string | null | undefined) {
  role.value = personaId ? await http.get<RoleSettings>(API_PREFIX + '/im/personas/' + personaId) : null
}

function applyConnections(data: ConnectionsResponse) {
  enabled.value = data.enabled
  connections.value = data.connections
  sessions.value = data.sessions
  connectionLimit.value = data.connectionLimit
}

async function refreshStatus() {
  while (refreshInFlight) {
    try { await refreshInFlight } catch { /* 后续刷新独立重试 */ }
  }
  const task = refreshStatusOnce()
  refreshInFlight = task
  try { await task } finally { if (refreshInFlight === task) refreshInFlight = null }
}

async function refreshStatusOnce() {
  const id = currentId.value
  const request = ++statusRequest
  const data = await http.get<ConnectionsResponse>(endpoint)
  if (request !== statusRequest || id !== currentId.value) return
  applyConnections(data)
  if (!data.enabled || !selected.value?.enabled || selected.value.boundId) clearPairingDisplay()
  if (!data.enabled || !selected.value?.enabled) clearGroupPairingDisplay()
  if (!id) return
  try {
    const result = await http.get<{ events: ReplyEvent[] }>(`${endpoint}/${id}/events`)
    if (request === statusRequest && id === currentId.value) {
      events.value = result.events
      eventsError.value = false
    }
  } catch {
    if (request === statusRequest && id === currentId.value) eventsError.value = true
  }
}

function closeEditor() {
  draft.value.secret = ''
  editor.value = null
  editingId.value = null
}

function editConnection(mode: 'create' | 'edit', id?: string) {
  const row = mode === 'edit' ? connections.value.find((item) => item.id === (id ?? currentId.value)) : undefined
  draft.value = {
    label: row?.label ?? '', adapter: row?.adapter ?? 'onebot11',
    botId: row?.botId ?? '', endpoint: row?.endpoint ?? '', secret: '', sandbox: row?.sandbox ?? true, qqMode: row?.qqMode ?? 'websocket',
  }
  editingId.value = row?.id ?? null
  editor.value = mode
}

function onAdapterChange(value: string | number | null) {
  draft.value.adapter = (value === 'qq' ? 'qq' : 'onebot11') as Connection['adapter']
  draft.value.secret = ''
  draft.value.botId = ''
}

function saveTransport() {
  void act(async () => {
    const body = {
      label: draft.value.label.trim(),
      endpoint: draft.value.adapter === 'onebot11' ? draft.value.endpoint.trim() : undefined,
      sandbox: draft.value.adapter === 'qq' ? draft.value.sandbox : undefined,
      qqMode: draft.value.adapter === 'qq' ? draft.value.qqMode : undefined,
      secret: draft.value.secret || undefined,
    }
    if (editor.value === 'create') {
      const row = await http.post<Connection>(endpoint, {
        ...body, adapter: draft.value.adapter, botId: draft.value.botId.trim(),
      })
      connections.value.push(row)
      await select(row.id)
      notice.value = '机器人已创建。选择私聊后，即可启用并配对。'
    } else if (editingId.value) {
      const row = await http.patch<Connection>(`${endpoint}/${editingId.value}/transport`, body)
      connections.value = connections.value.map((item) => item.id === row.id ? row : item)
      closeEditor()
      clearPairingDisplay()
      notice.value = '连接设置已保存'
    }
  })
}

function onQqAuthorized(id: string) {
  void act(async () => {
    applyConnections(await http.get<ConnectionsResponse>(endpoint))
    await select(id)
    notice.value = 'QQ 机器人已添加。请选择 AI 私聊，然后启用并配对。'
  })
}

function onWeixinAuthorized(id: string) {
  void act(async () => {
    applyConnections(await http.get<ConnectionsResponse>(endpoint))
    await select(id)
    notice.value = '微信 ClawBot 已添加。请选择 AI 私聊并启用连接，之后直接私聊即可，默认按主人处理。'
  })
}

function toggleConnection(row: Connection) {
  void act(async () => {
    const updated = await http.patch<Connection>(`${endpoint}/${row.id}/transport`, { enabled: !row.enabled })
    connections.value = connections.value.map((item) => item.id === row.id ? updated : item)
    clearPairingDisplay()
    notice.value = updated.enabled ? '机器人已启用' : '机器人已停用'
  })
}

async function select(id: string) {
  currentId.value = id
  closeEditor()
  const row = selected.value
  conversationId.value = row?.conversationId ?? ''
  groups.value = row?.whiteList.join('\n') ?? ''
  groupMode.value = row?.groupMode ?? 'whitelist'
  allowVisitors.value = row?.allowVisitors ?? false
  clearPairingDisplay()
  clearGroupPairingDisplay()
  ownerIdentity.value = ''
  changingOwner.value = false
  events.value = []
  eventsError.value = false
  review.value = null
  await loadRole(row?.personaId)
  if (id) await refreshStatus()
}

async function load() {
  statusRequest++
  const data = await http.get<ConnectionsResponse>(endpoint)
  applyConnections(data)
  await select(data.connections.find((row) => row.id === currentId.value)?.id ?? data.connections[0]?.id ?? '')
}

function saveConnection() {
  void act(async () => {
    const session = sessions.value.find((item) => item.id === conversationId.value)
    if (!session) throw new Error('请选择现有 AI 私聊')
    await http.patch(API_PREFIX + '/im/connections/' + currentId.value, {
      personaId: session.personaId, conversationId: session.id,
      whiteList: groups.value.split(/[\s,，、]+/).filter(Boolean),
      groupMode: groupMode.value, allowVisitors: allowVisitors.value,
    })
    clearGroupPairingDisplay()
    await refreshStatus()
    await loadRole(session.personaId)
    notice.value = '接入配置已保存'
  })
}

function pair() {
  void act(async () => {
    clearPairingDisplay()
    const row = selected.value
    if (!row) return
    const identity = ownerIdentity.value.trim()
    const result = await http.post<{ command: string; expiresAt: number }>(`${API_PREFIX}/im/connections/${currentId.value}/pairing`, {
      qq: row.adapter === 'onebot11' ? identity : undefined,
      openid: row.adapter !== 'onebot11' ? identity || undefined : undefined,
      replaceBoundId: changingOwner.value ? row.boundId : undefined,
    })
    if (changingOwner.value) {
      changingOwner.value = false
      await refreshStatus()
    }
    pairing.value = result
    pairingTimer = setTimeout(clearPairingDisplay, Math.max(0, result.expiresAt - Date.now()))
  })
}

function unpair() {
  void act(async () => {
    await http.delete(`${API_PREFIX}/im/connections/${currentId.value}/pairing`)
    clearPairingDisplay()
    changingOwner.value = false
    ownerIdentity.value = ''
    await refreshStatus()
  })
}

function pairGroup() {
  void act(async () => {
    clearGroupPairingDisplay()
    const result = await http.post<{ command: string; expiresAt: number }>(
      `${API_PREFIX}/im/connections/${currentId.value}/group-pairing`, {},
    )
    groupPairing.value = result
    groupPairingTimer = setTimeout(clearGroupPairingDisplay, Math.max(0, result.expiresAt - Date.now()))
  })
}

function unpairGroup() {
  void act(async () => {
    await http.delete(`${API_PREFIX}/im/connections/${currentId.value}/group-pairing`)
    clearGroupPairingDisplay()
    notice.value = '群配对码已作废'
  })
}

function confirmDelete() {
  const row = pendingDelete.value
  if (!row) return
  void act(async () => {
    await http.delete(`${API_PREFIX}/im/connections/${row.id}`)
    pendingDelete.value = null
    connections.value = connections.value.filter((item) => item.id !== row.id)
    if (currentId.value === row.id) {
      await select(connections.value[0]?.id ?? '')
    } else {
      await refreshStatus()
    }
    notice.value = '机器人已删除'
  })
}

function saveRole() {
  void act(async () => {
    const personaId = selected.value?.personaId
    if (!personaId || !role.value) return
    await http.patch(API_PREFIX + '/im/personas/' + personaId, { mode: role.value.mode, publicPrompt: role.value.publicPrompt })
    await loadRole(personaId)
    notice.value = '角色设置已保存'
  })
}

function changeFact(input: { content?: string; replaces?: string; proposalId?: string }) {
  void act(async () => {
    const personaId = selected.value?.personaId
    if (!personaId) return
    await http.post(API_PREFIX + '/im/personas/' + personaId + '/facts', input)
    if (role.value) {
      const saved = await http.get<RoleSettings>(API_PREFIX + '/im/personas/' + personaId)
      // Reviewing an item does not discard unsaved edits in the role settings form.
      role.value.facts = saved.facts
      role.value.proposals = saved.proposals
    }
    review.value = null
    notice.value = '共享资料已更新'
  })
}

onMounted(() => {
  void act(load)
  timer = setInterval(() => {
    if (!busy.value && !refreshInFlight && !document.hidden && currentId.value) void refreshStatus().catch(() => { error.value = '状态刷新失败，请重试' })
  }, 5000)
})
onBeforeUnmount(() => {
  clearInterval(timer)
  clearTimeout(copyResetTimer)
  clearPairingDisplay()
  clearGroupPairingDisplay()
})
</script>

<template>
  <div class="space-y-3">
    <Alert v-if="error" tone="danger">{{ error }}</Alert>
    <Alert v-else-if="notice" tone="success">{{ notice }}</Alert>

    <SettingsCard
      id="im-connections"
      title="机器人连接"
      description="先在这里添加机器人并填好平台凭证。NapCat 填正向 WebSocket 地址，QQ 官方可扫码授权；凭证加密保存在服务端。"
      icon="at"
    >
      <div class="space-y-3">
        <Alert v-if="!enabled">服务器的外部 IM 总开关已关闭。配置可以先填，但要等管理员在管理面板开启后才会真正连接。</Alert>

        <details class="rounded-lg border border-line bg-surface-2 px-3 py-2.5 text-[12px] leading-relaxed text-muted">
          <summary class="flex cursor-pointer items-center gap-1.5 font-medium text-text">
            <Icon name="info" :size="14" /> 第一次使用？按这四步来
          </summary>
          <ol class="mt-2 list-decimal space-y-1 pl-5">
            <li>让管理员开启外部 IM 总开关，并配置 NapCat 允许地址（用 NapCat 时才需要）。</li>
            <li>在本卡片添加一个机器人，扫码或手填凭证，然后点「启用」。</li>
            <li>到「接入与私聊」选一条你自己的 AI 私聊，决定群名单模式，保存。</li>
            <li>仍在该卡片，用「生成私聊配对码」确认主人身份；需要群则用「生成群配对码」。</li>
          </ol>
        </details>

        <div class="flex flex-wrap items-center gap-2">
          <Button icon="plus" size="sm" :disabled="busy || connections.length >= connectionLimit" @click="editConnection('create')">
            手动添加机器人
          </Button>
          <Button icon="plus" size="sm"
            :disabled="busy || !enabled || connections.length >= connectionLimit || qqScan?.pending || qqScan?.busy"
            @click="qqScan?.start()">
            手机 QQ 扫码添加
          </Button>
          <Button icon="plus" size="sm"
            :disabled="busy || !enabled || connections.length >= connectionLimit || weixinScan?.pending || weixinScan?.busy"
            @click="weixinScan?.start()">
            微信扫码添加
          </Button>
          <Button icon="refresh" size="sm" variant="ghost" :disabled="busy" @click="act(selected ? refreshStatus : load)">
            刷新状态
          </Button>
        </div>

        <QqScanSetup ref="qqScan" hide-trigger
          :disabled="busy || !enabled || connections.length >= connectionLimit" @authorized="onQqAuthorized" />
        <WeixinScanSetup ref="weixinScan" hide-trigger
          :disabled="busy || !enabled || connections.length >= connectionLimit" @authorized="onWeixinAuthorized" />

        <p v-if="connectionLimit && connections.length >= connectionLimit" class="text-[12px] leading-relaxed text-muted">
          已达到每个账号 {{ connectionLimit }} 个机器人的上限。
        </p>

        <p v-if="!connections.length" class="rounded-lg border border-dashed border-line px-3 py-4 text-center text-[12px] text-muted">
          还没有机器人。点上面的按钮手动添加，或用手机 QQ、微信扫码创建。
        </p>

        <div v-if="connections.length" class="space-y-2">
          <div
            v-for="(row, index) in connections"
            :key="row.id"
            class="stagger-rise rounded-lg border transition-colors"
            :style="{ '--i': index }"
            :class="row.id === currentId ? 'border-accent/50 bg-surface' : 'border-line bg-surface'"
          >
            <div class="flex items-center gap-2 px-3 py-2.5">
              <button
                type="button"
                class="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                :disabled="busy"
                @click="act(() => select(row.id))"
              >
                <span class="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-surface-2 text-accent">
                  <Icon name="at" :size="15" />
                </span>
                <span class="min-w-0 flex-1">
                  <span class="block truncate text-[13px] font-medium" :class="row.id === currentId ? 'text-accent' : 'text-text-strong'">
                    {{ row.label }}
                  </span>
                  <span class="block truncate text-[11px] text-muted">
                    {{ adapterLabel(row.adapter) }} · {{ row.botId }} ·
                    {{ enabled ? statusLabel(row.status) : '全局停用' }} · {{ row.hasSecret ? '凭证已保存' : '未配置凭证' }}
                  </span>
                </span>
              </button>
              <Button icon="edit" size="sm" variant="ghost" :disabled="busy" @click="editConnection('edit', row.id)">编辑</Button>
              <Button
                :icon="row.enabled ? 'close' : 'check'"
                size="sm"
                variant="ghost"
                :disabled="busy || (!row.enabled && !enabled)"
                @click="toggleConnection(row)"
              >{{ row.enabled ? '停用' : '启用' }}</Button>
              <Button icon="trash" size="sm" variant="danger-ghost" :disabled="busy" @click="pendingDelete = row">删除</Button>
            </div>

            <div v-if="row.id === currentId && editor !== 'edit'" class="space-y-2 border-t border-line px-3 py-2.5 text-[12px] leading-relaxed text-muted">
              <p v-if="row.lastEventAt">最近接收消息 {{ new Date(row.lastEventAt).toLocaleString() }}</p>
              <p v-if="row.webhook" class="break-all">QQ 官方 HTTPS 回调地址：{{ row.webhook }}</p>
              <Alert v-else-if="row.qqMode === 'webhook'">
                请让管理员将服务器的 PUBLIC_BASE_URL 设为公网 HTTPS 地址，系统会在这里生成回调地址。
              </Alert>
              <Alert v-else-if="row.qqMode === 'websocket'">
                由服务器主动连接腾讯网关，无需公网 IP 或回调地址。
              </Alert>
            </div>

            <form
              v-if="editor === 'edit' && editingId === row.id"
              class="space-y-3 border-t border-line px-3 py-3"
              @submit.prevent="saveTransport"
            >
              <div class="flex items-center justify-between gap-2">
                <p class="text-[13px] font-medium text-text-strong">编辑连接 · {{ row.label }}</p>
                <Button size="sm" variant="ghost" icon="close" @click="closeEditor">收起</Button>
              </div>

              <Field label="连接名称" :for-id="`im-label-${row.id}`">
                <TextInput :id="`im-label-${row.id}`" v-model="draft.label" :maxlength="80" required />
              </Field>

              <Field
                v-if="draft.adapter === 'onebot11'"
                label="NapCat 正向 WebSocket 地址"
                :for-id="`im-endpoint-${row.id}`"
                hint="填写管理员允许的完整内网地址，包括端口和路径。更换地址时请填写新地址的 Token。"
              >
                <TextInput :id="`im-endpoint-${row.id}`" v-model="draft.endpoint" placeholder="ws://127.0.0.1:3001/" :maxlength="300" required />
              </Field>

              <template v-if="draft.adapter === 'qq'">
                <Field label="QQ 接收方式" :for-id="`im-qq-mode-${row.id}`">
                  <Select :id="`im-qq-mode-${row.id}`" v-model="draft.qqMode" :options="QQ_MODE_OPTIONS" />
                </Field>
                <label class="flex items-center justify-between gap-3 rounded-lg border border-line bg-surface-2 px-3 py-2.5">
                  <span class="text-[12px] text-text">机器人已在 QQ 开放平台配置沙箱</span>
                  <Switch v-model="draft.sandbox" size="sm" aria-label="机器人已在 QQ 开放平台配置沙箱" />
                </label>
              </template>
              <Alert v-else-if="draft.adapter === 'weixin'">
                微信 ClawBot 凭证由扫码登录获取。如需更换微信账号，请重新扫码添加并删除旧连接。
              </Alert>

              <Field
                v-if="draft.adapter !== 'weixin'"
                :label="draft.adapter === 'onebot11' ? 'NapCat Token' : 'QQ AppSecret'"
                :for-id="`im-secret-${row.id}`"
                hint="留空保留现有凭证"
              >
                <TextInput
                  :id="`im-secret-${row.id}`"
                  v-model="draft.secret"
                  type="password"
                  autocomplete="new-password"
                  :minlength="8"
                  :maxlength="256"
                  :required="draft.adapter === 'onebot11' && draft.endpoint.trim() !== row.endpoint"
                />
              </Field>

              <div class="flex items-center justify-end gap-2 border-t border-line pt-3">
                <Button icon="close" size="sm" variant="ghost" :disabled="busy" @click="closeEditor">取消</Button>
                <Button icon="check" size="sm" variant="primary" type="submit" :disabled="busy">保存连接</Button>
              </div>
            </form>
          </div>
        </div>

        <form v-if="editor === 'create'" class="space-y-3 rounded-lg border border-accent/30 bg-surface p-3" @submit.prevent="saveTransport">
          <div class="flex items-center justify-between gap-2">
            <p class="text-[13px] font-medium text-text-strong">添加机器人</p>
            <Button size="sm" variant="ghost" icon="close" @click="closeEditor">收起</Button>
          </div>

          <Field label="连接名称" for-id="im-label">
            <TextInput id="im-label" v-model="draft.label" :maxlength="80" required />
          </Field>

          <Field label="机器人类型" for-id="im-adapter">
            <Select
              id="im-adapter"
              :model-value="draft.adapter"
              :options="ADAPTER_OPTIONS"
              @update:model-value="onAdapterChange"
            />
          </Field>

          <Field
            :label="draft.adapter === 'onebot11' ? '机器人 QQ 号' : '机器人 AppID'"
            for-id="im-bot-id"
            :hint="draft.adapter === 'onebot11' ? 'NapCat 已登录账号的 QQ 号，必须是数字。' : 'QQ 开放平台应用的 AppID，必须是数字。'"
          >
            <TextInput id="im-bot-id" v-model="draft.botId" inputmode="numeric" :maxlength="20" required />
          </Field>

          <Field
            v-if="draft.adapter === 'onebot11'"
            label="NapCat 正向 WebSocket 地址"
            for-id="im-endpoint"
            hint="填写管理员允许的完整内网地址，包括端口和路径。更换地址时请填写新地址的 Token。"
          >
            <TextInput id="im-endpoint" v-model="draft.endpoint" placeholder="ws://127.0.0.1:3001/" :maxlength="300" required />
          </Field>

          <template v-else>
            <Field label="QQ 接收方式" for-id="im-qq-mode">
              <Select id="im-qq-mode" v-model="draft.qqMode" :options="QQ_MODE_OPTIONS" />
            </Field>
            <label class="flex items-center justify-between gap-3 rounded-lg border border-line bg-surface px-3 py-2.5">
              <span class="text-[12px] text-text">机器人已在 QQ 开放平台配置沙箱</span>
              <Switch v-model="draft.sandbox" size="sm" aria-label="机器人已在 QQ 开放平台配置沙箱" />
            </label>
          </template>

          <Field
            :label="draft.adapter === 'onebot11' ? 'NapCat Token' : 'QQ AppSecret'"
            for-id="im-secret"
            hint="NapCat 填正向 WebSocket 的 Token，QQ 官方填应用的 AppSecret。凭证加密保存在服务端。"
          >
            <TextInput
              id="im-secret"
              v-model="draft.secret"
              type="password"
              autocomplete="new-password"
              :minlength="8"
              :maxlength="256"
              required
            />
          </Field>

          <div class="flex items-center justify-end gap-2 border-t border-line pt-3">
            <Button icon="close" size="sm" variant="ghost" :disabled="busy" @click="closeEditor">取消</Button>
            <Button icon="check" size="sm" variant="primary" type="submit" :disabled="busy">保存连接</Button>
          </div>
        </form>
      </div>
    </SettingsCard>

    <SettingsCard
      v-if="selected"
      id="im-access"
      title="接入与私聊"
      description="把机器人接到你的 AI 私聊，决定哪些群能说话、谁算主人，以及访客能用哪些人设。"
      icon="send"
    >
      <div class="space-y-3">
        <details class="rounded-lg border border-line bg-surface-2 px-3 py-2.5 text-[12px] leading-relaxed text-muted">
          <summary class="flex cursor-pointer items-center gap-1.5 font-medium text-text">
            <Icon name="info" :size="14" /> 名词解释：主人、访客、群
          </summary>
          <ul class="mt-2 list-disc space-y-1 pl-5">
            <li><span class="text-text">主人</span>：通过私聊配对码验证过的你本人。只有主人私聊会续接上面选定的 AI 会话，也能用 #status、/model 等管理指令。</li>
            <li><span class="text-text">访客</span>：其他私聊的人，以及群里 @ 机器人的人。他们只用下面「访客角色与记忆」里公开的人设和事实。</li>
            <li><span class="text-text">OpenID / group_openid</span>：QQ 官方机器人用的匿名 ID，不是 QQ 号，你在 QQ 里看不到，只能用本页的配对码让机器人自己记下来。</li>
          </ul>
        </details>

        <form class="space-y-3" @submit.prevent="saveConnection">
          <Field label="默认角色和已有 AI 私聊" for-id="im-session" hint="先在 NenoChat 里打开一条这个角色的私聊，它才会出现在下拉框。主人私聊会接着这条会话继续聊。">
            <Select
              id="im-session"
              v-model="conversationId"
              :options="sessionOptions"
              placeholder="选择一个已有会话"
            />
          </Field>
          <p v-if="selected.selectedConversationId && selected.selectedConversationId !== selected.conversationId" class="text-[12px] leading-relaxed text-muted">
            QQ 主人私聊当前使用
            {{ sessions.find(item => item.id === selected?.selectedConversationId)?.name || selected.selectedConversationId }}
          </p>
          <Field
            v-if="selected.adapter !== 'weixin'"
            label="群名单模式"
            for-id="im-group-mode"
            hint="白名单：只回应名单里的群，名单为空就忽略所有群。黑名单：回应名单外的所有群，名单为空就是不限群。"
          >
            <Select id="im-group-mode" v-model="groupMode" :options="GROUP_MODE_OPTIONS" />
          </Field>
          <Field
            v-if="selected.adapter !== 'weixin'"
            :label="`${groupMode === 'blacklist' ? '群黑名单' : '群白名单'}，每行一个${selected.adapter === 'onebot11' ? ' QQ 群号' : ' group_openid'}`"
            for-id="im-groups"
            :hint="selected.adapter === 'onebot11'
              ? '填 QQ 群号。也可以在下方生成群配对码，在目标群 @机器人发送，机器人会自己记下群号。'
              : 'group_openid 在 QQ 里查不到。请用下方「生成群配对码」，在目标群 @机器人发送，保存后这里会自动出现。'"
          >
            <Textarea id="im-groups" v-model="groups" :rows="3" />
          </Field>
          <label v-if="selected.adapter !== 'weixin'" class="flex items-center justify-between gap-3 rounded-lg border border-line bg-surface px-3 py-2.5">
            <span class="text-[12px] text-text">允许未绑身份私聊使用此角色</span>
            <Switch v-model="allowVisitors" size="sm" aria-label="允许未绑定身份在私聊中使用此角色" />
          </label>
          <div class="flex items-center justify-end gap-2 border-t border-line pt-3">
            <Button icon="check" size="sm" variant="primary" type="submit" :disabled="busy">保存接入</Button>
          </div>
        </form>

        <Alert v-if="selected.adapter === 'weixin'">微信 ClawBot 仅限你本人使用，开启连接后直接给它发私聊消息即可，默认按主人身份继续上面选定的 AI 私聊，无需配对或填写 ID。</Alert>
        <Alert v-else>验证后的 QQ 私聊身份代表当前登录的 NenoChat 用户，将继续上面选定的 AI 私聊。其他私聊按访客配置处理，群里的发言使用该群会话。</Alert>

        <div v-if="selected.adapter === 'weixin'" class="space-y-2 border-t border-line pt-3">
          <p v-if="selected.boundId" class="break-all text-[13px] text-text">当前主人微信：{{ selected.boundId }}</p>
          <p class="text-[12px] leading-relaxed text-muted">开启连接后与机器人的私聊默认都是主人，主动消息会发到最近私聊的微信账号；私聊发送「/角色 角色名」可切换会话，「#help」查看全部指令。</p>
        </div>

        <div v-else-if="selected.boundId && !changingOwner" class="space-y-2 border-t border-line pt-3">
          <p class="break-all text-[13px] text-text">已绑定 {{ selected.boundId }}</p>
          <p class="text-[12px] leading-relaxed text-muted">私聊发送「/角色 角色名」可切换到该角色的最近私聊，也可指定会话 ID。发送「#help」查看全部内置指令，主人还可用 #status、#model、/silent、/model 管理机器人。</p>
          <div class="flex flex-wrap items-center gap-2">
            <Button icon="edit" size="sm" :disabled="busy || !enabled || !selected.enabled" @click="ownerIdentity = ''; changingOwner = true">更换主人身份</Button>
            <Button icon="logout" size="sm" variant="ghost" :disabled="busy" @click="unpair">解除绑定</Button>
          </div>
        </div>

        <form v-else class="space-y-2 border-t border-line pt-3" @submit.prevent="pair">
          <Field
            :label="selected.adapter === 'onebot11' ? '主人 QQ 号（你本人的 QQ 数字账号）' : '主人 OpenID（此机器人的私聊用户 OpenID）'"
            for-id="im-owner"
          >
            <TextInput
              id="im-owner"
              v-model="ownerIdentity"
              :inputmode="selected.adapter === 'onebot11' ? 'numeric' : 'text'"
              :required="selected.adapter === 'onebot11'"
              :maxlength="selected.adapter === 'onebot11' ? 20 : 128"
              :placeholder="selected.adapter === 'qq' ? '不知道 OpenID 可留空，由配对识别' : undefined"
            />
          </Field>
          <div class="flex flex-wrap items-center gap-2">
            <Button icon="key" size="sm" variant="primary" type="submit" :disabled="busy || !enabled || !selected.enabled || !selected.conversationId">
              {{ changingOwner ? '解除当前绑定并生成配对码' : '生成私聊配对码' }}
            </Button>
            <Button v-if="changingOwner" icon="close" size="sm" variant="ghost" :disabled="busy" @click="changingOwner = false">取消</Button>
          </div>
          <div v-if="pairing" class="space-y-1">
            <p class="text-[12px] text-muted">在 {{ new Date(pairing.expiresAt).toLocaleTimeString() }} 前将以下指令私发给机器人。</p>
            <div class="flex items-start gap-1.5 rounded-lg bg-surface-2 p-2.5">
              <code class="min-w-0 flex-1 select-all break-all text-[12px] leading-relaxed text-text">{{ pairing.command }}</code>
              <button
                type="button"
                class="inline-flex shrink-0 items-center rounded p-0.5 text-muted opacity-60 transition-opacity hover:opacity-100"
                :class="copiedCommand === 'pairing' ? 'copy-pop' : ''"
                :title="copiedCommand === 'pairing' ? '已复制' : '复制配对指令'"
                :aria-label="copiedCommand === 'pairing' ? '已复制' : '复制配对指令'"
                @click.stop.prevent="copyCommand(pairing!.command, 'pairing')"
              >
                <Icon :name="copiedCommand === 'pairing' ? 'check' : 'copy'" :size="12" />
              </button>
            </div>
          </div>
        </form>

        <div v-if="selected.adapter !== 'weixin'" class="space-y-2 border-t border-line pt-3">
          <p class="text-[13px] font-medium text-text-strong">群配对</p>
          <p class="text-[12px] leading-relaxed text-muted">
            不用自己找 group_openid。生成配对码后，在想加入名单的群里 @机器人发送，机器人会把该群 ID 记进上面的名单，配对码立即失效。配对码五分钟内有效，最多试五次。
          </p>
          <div class="flex flex-wrap items-center gap-2">
            <Button icon="plus" size="sm" :disabled="busy || !enabled || !selected.enabled || !selected.conversationId" @click="pairGroup">生成群配对码</Button>
            <Button v-if="groupPairing" icon="close" size="sm" variant="ghost" :disabled="busy" @click="unpairGroup">作废旧码</Button>
          </div>
          <div v-if="groupPairing" class="space-y-1">
            <p class="text-[12px] text-muted">在 {{ new Date(groupPairing.expiresAt).toLocaleTimeString() }} 前，在目标群里 @机器人发送：</p>
            <div class="flex items-start gap-1.5 rounded-lg bg-surface-2 p-2.5">
              <code class="min-w-0 flex-1 select-all break-all text-[12px] leading-relaxed text-text">{{ groupPairing.command }}</code>
              <button
                type="button"
                class="inline-flex shrink-0 items-center rounded p-0.5 text-muted opacity-60 transition-opacity hover:opacity-100"
                :class="copiedCommand === 'group' ? 'copy-pop' : ''"
                :title="copiedCommand === 'group' ? '已复制' : '复制配对指令'"
                :aria-label="copiedCommand === 'group' ? '已复制' : '复制配对指令'"
                @click.stop.prevent="copyCommand(groupPairing!.command, 'group')"
              >
                <Icon :name="copiedCommand === 'group' ? 'check' : 'copy'" :size="12" />
              </button>
            </div>
          </div>
        </div>
      </div>
    </SettingsCard>

    <SettingsCard
      v-if="role"
      id="im-role"
      title="访客角色与记忆"
      description="控制访客和群成员看到的人设与事实，以及他们各自的记忆是否互通。"
      icon="pin"
    >
      <details class="mb-3 rounded-lg border border-line bg-surface-2 px-3 py-2.5 text-[12px] leading-relaxed text-muted">
        <summary class="flex cursor-pointer items-center gap-1.5 font-medium text-text">
          <Icon name="info" :size="14" /> 各自记忆和共享记忆有什么区别？
        </summary>
        <ul class="mt-2 list-disc space-y-1 pl-5">
          <li><span class="text-text">各自记忆</span>：每个访客私聊、每个群各记各的，互相看不到。访客发「/记住 内容」可以往自己的作用域里存一条事实。</li>
          <li><span class="text-text">共享记忆</span>：角色可以提到你在这里确认公开的共享事实。访客发「/共享 内容」只是提交提议，要你审核后才会公开。</li>
          <li>切换模式会开启新的上下文，不会把旧模式下撤下的资料带回来。</li>
        </ul>
      </details>
      <form class="space-y-3" @submit.prevent="saveRole">
        <Field label="记忆模式" for-id="im-memory-mode" hint="访客私聊和各群保留独立记录。共享模式下，访客可以读取你确认的事实，或用「/共享 内容」提出待审经历。">
          <Select id="im-memory-mode" v-model="role.mode" :options="MEMORY_MODE_OPTIONS" />
        </Field>
        <Field label="对访客公开的人设" for-id="im-public-prompt">
          <Textarea id="im-public-prompt" v-model="role.publicPrompt" :rows="3" :maxlength="3000" />
        </Field>
        <div class="flex items-center justify-end gap-2 border-t border-line pt-3">
          <Button icon="check" size="sm" variant="primary" type="submit" :disabled="busy">保存角色设置</Button>
        </div>
      </form>

      <div class="mt-4 space-y-3 border-t border-line pt-3">
        <div class="flex items-center justify-between gap-2">
          <p class="text-[13px] font-medium text-text-strong">主人确认的共享事实</p>
          <Button v-if="!review" icon="plus" size="sm" variant="ghost" :disabled="busy" @click="review = { content: '' }">添加共享事实</Button>
        </div>
        <p v-if="!role.facts.length" class="text-[12px] leading-relaxed text-muted">还没有确认公开的共享事实。</p>
        <div v-for="item in role.facts" :key="item.id" class="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface p-2.5">
          <p class="min-w-32 flex-1 break-words text-[12px] leading-relaxed text-text">{{ item.content }}</p>
          <Button icon="edit" size="sm" variant="ghost" :disabled="busy" @click="review = { content: item.content, replaces: item.id }">编辑</Button>
          <Button icon="minus" size="sm" variant="ghost" :disabled="busy" @click="changeFact({ replaces: item.id })">撤下</Button>
        </div>

        <div v-if="role.proposals.length" class="space-y-2">
          <p class="text-[13px] font-medium text-text-strong">待审核的共享提议</p>
          <div v-for="item in role.proposals" :key="item.id" class="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface p-2.5">
            <p class="min-w-32 flex-1 break-words text-[12px] leading-relaxed text-text">{{ item.content }}</p>
            <Button icon="edit" size="sm" variant="ghost" :disabled="busy" @click="review = { content: item.content, proposalId: item.id }">审核</Button>
            <Button icon="close" size="sm" variant="ghost" :disabled="busy" @click="changeFact({ proposalId: item.id })">拒绝</Button>
          </div>
        </div>

        <form v-if="review" class="space-y-2 rounded-lg border border-line bg-surface p-3" @submit.prevent="changeFact(review)">
          <Field label="确认公开的正文" for-id="im-review">
            <Textarea id="im-review" v-model="review.content" :rows="3" :maxlength="500" required />
          </Field>
          <div class="flex items-center justify-end gap-2 border-t border-line pt-2.5">
            <Button icon="close" size="sm" variant="ghost" @click="review = null">取消</Button>
            <Button icon="check" size="sm" variant="primary" type="submit" :disabled="busy || !review.content.trim()">确认公开</Button>
          </div>
        </form>
      </div>
    </SettingsCard>

    <SettingsCard
      v-if="selected"
      id="im-events"
      title="最近回复"
      description="按时间倒序查看机器人最近处理的私聊和群 @，以及每条是成功、失败还是被跳过的理由。"
      icon="reply"
    >
      <div v-if="eventsError" class="flex items-center gap-2 py-2 text-[12px] text-muted" role="status">
        回复记录暂时无法读取，连接状态不受影响。
        <Button icon="refresh" size="sm" variant="ghost" :disabled="busy" @click="act(refreshStatus)">重试</Button>
      </div>
      <p v-else-if="!events.length" class="py-2 text-[12px] text-muted">暂无回复记录</p>
      <ul v-if="events.length" class="mt-1 divide-y divide-line text-[12px]">
        <li v-for="item in events" :key="item.id" class="flex flex-wrap gap-x-2 py-2 leading-relaxed">
          <time :datetime="new Date(item.receivedAt).toISOString()" class="text-muted">{{ new Date(item.receivedAt).toLocaleString() }}</time>
          <span class="text-text">{{ item.kind === 'group' ? '群 @' : '私聊' }} · {{ statusLabel(item.status) }}</span>
          <span v-if="item.reason" class="text-muted">{{ reasonLabel(item.reason) }}</span>
        </li>
      </ul>
    </SettingsCard>

    <TypeToConfirmDialog
      v-model:open="deleteOpen"
      title="删除机器人连接"
      :description="`该连接的消息记录与访客记忆会一并清除，无法恢复。`"
      :confirm-text="pendingDelete?.label ?? ''"
      subject-label="连接名称"
      confirm-label="删除连接"
      :loading="busy"
      @confirm="confirmDelete"
    />
  </div>
</template>
