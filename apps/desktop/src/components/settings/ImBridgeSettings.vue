<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { API_PREFIX } from '@nenochat/shared'
import { http } from '@/api/http'
import Button from '@/components/ui/form/Button.vue'
import SettingsCard from '@/components/ui/form/SettingsCard.vue'
import TextInput from '@/components/ui/form/TextInput.vue'
import Textarea from '@/components/ui/form/Textarea.vue'
import QqScanSetup from './QqScanSetup.vue'

type QqMode = 'websocket' | 'webhook'

interface Connection {
  id: string
  label: string
  adapter: 'onebot11' | 'qq'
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
  allowVisitors: boolean
}

interface Session { id: string; personaId: string; name: string | null; personaName: string }
interface Fact { id: string; content: string }
interface ConnectionsResponse { enabled: boolean; connections: Connection[]; sessions: Session[]; connectionLimit: number }
interface RoleSettings { mode: 'isolated' | 'shared'; publicPrompt: string; facts: Fact[]; proposals: Fact[] }
interface ReplyEvent { id: string; kind: 'private' | 'group'; status: string; reason: string | null; receivedAt: number }

const statusLabels: Record<string, string> = {
  disabled: '已停用', waiting: '等待连接', verified: '回调已验证', connected: '已连接',
  disconnected: '连接中断', credential_error: '凭证无效', endpoint_blocked: '地址未获准',
  qq_gateway_blocked: '网关地址未获准', qq_gateway_intents_denied: '腾讯网关未授权私聊或群消息',
  qq_gateway_rate_limited: '腾讯网关限频，稍后重连',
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
}
function statusLabel(status: string) { return statusLabels[status] ?? status }
function reasonLabel(reason: string) { return replyReasons[reason] ?? reason }

const endpoint = API_PREFIX + '/im/connections'
const enabled = ref(false)
const connectionLimit = ref(0)
const editor = ref<'create' | 'edit' | null>(null)
const draft = ref({ label: '', adapter: 'onebot11' as Connection['adapter'], botId: '', endpoint: '', secret: '', sandbox: true, qqMode: 'websocket' as QqMode })
const connections = ref<Connection[]>([])
const sessions = ref<Session[]>([])
const currentId = ref('')
const selected = computed(() => connections.value.find((row) => row.id === currentId.value))
const conversationId = ref('')
const groups = ref('')
const allowVisitors = ref(false)
const role = ref<RoleSettings | null>(null)
const ownerIdentity = ref('')
const changingOwner = ref(false)
const pairing = ref<{ command: string; expiresAt: number } | null>(null)
const review = ref<{ content: string; replaces?: string; proposalId?: string } | null>(null)
const events = ref<ReplyEvent[]>([])
const busy = ref(false)
const error = ref('')
const notice = ref('')
let timer: ReturnType<typeof setInterval> | undefined
let pairingTimer: ReturnType<typeof setTimeout> | undefined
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
  const id = currentId.value
  const request = ++statusRequest
  const data = await http.get<ConnectionsResponse>(endpoint)
  if (request !== statusRequest || id !== currentId.value) return
  applyConnections(data)
  if (!data.enabled || !selected.value?.enabled || selected.value.boundId) clearPairingDisplay()
  if (!id) return
  const result = await http.get<{ events: ReplyEvent[] }>(`${endpoint}/${id}/events`)
  if (request === statusRequest && id === currentId.value) events.value = result.events
}

function closeEditor() {
  draft.value.secret = ''
  editor.value = null
}

function editConnection(mode: 'create' | 'edit') {
  const row = mode === 'edit' ? selected.value : undefined
  draft.value = {
    label: row?.label ?? '', adapter: row?.adapter ?? 'onebot11',
    botId: row?.botId ?? '', endpoint: row?.endpoint ?? '', secret: '', sandbox: row?.sandbox ?? true, qqMode: row?.qqMode ?? 'websocket',
  }
  editor.value = mode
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
    } else if (selected.value) {
      const row = await http.patch<Connection>(`${endpoint}/${selected.value.id}/transport`, body)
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
  allowVisitors.value = row?.allowVisitors ?? false
  clearPairingDisplay()
  ownerIdentity.value = ''
  changingOwner.value = false
  events.value = []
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
      whiteList: groups.value.split(/[\s,，、]+/).filter(Boolean), allowVisitors: allowVisitors.value,
    })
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
      openid: row.adapter === 'qq' ? identity || undefined : undefined,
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
    if (!busy.value) void refreshStatus().catch(() => { error.value = '状态刷新失败，请重试' })
  }, 5000)
})
onBeforeUnmount(() => {
  clearInterval(timer)
  clearPairingDisplay()
})
</script>

<template>
  <div class="space-y-4">
    <p v-if="error" role="alert" class="text-sm text-red-500">{{ error }}</p>
    <p v-if="notice" role="status" class="text-sm text-muted">{{ notice }}</p>
    <SettingsCard title="机器人连接">
      <div class="space-y-3">
        <p v-if="!enabled" class="text-sm text-muted">服务器的外部 IM 已关闭。可先保存配置，由服务器管理员开启后运行。</p>
        <div class="flex flex-wrap gap-2">
          <Button icon="plus" :disabled="busy || connections.length >= connectionLimit" @click="editConnection('create')">手动添加机器人</Button>
          <Button icon="refresh" :disabled="busy" @click="act(selected ? refreshStatus : load)">刷新状态</Button>
        </div>
        <QqScanSetup :disabled="busy || !enabled || connections.length >= connectionLimit" @authorized="onQqAuthorized" />
        <p v-if="connectionLimit && connections.length >= connectionLimit" class="text-xs text-muted">
          已达到每个账号 {{ connectionLimit }} 个机器人的上限。
        </p>
        <label v-if="connections.length" class="block space-y-1 text-sm">
          <span>机器人</span>
          <select :value="currentId" :disabled="busy" class="block w-full rounded-md border border-line bg-surface-2 p-2"
            @change="act(() => select(($event.target as HTMLSelectElement).value))">
            <option v-for="item in connections" :key="item.id" :value="item.id">{{ item.label }}</option>
          </select>
        </label>
        <template v-if="selected">
          <p class="text-sm text-muted">
            {{ selected.adapter === 'onebot11' ? 'NapCat' : 'QQ 官方机器人' }} · {{ selected.botId }} ·
            {{ enabled ? statusLabel(selected.status) : '全局停用' }} ·
            {{ selected.hasSecret ? '凭证已保存' : '未配置凭证' }}
          </p>
          <p v-if="selected.lastEventAt" class="text-xs text-muted">最近接收消息 {{ new Date(selected.lastEventAt).toLocaleString() }}</p>
          <label v-if="selected.webhook" class="block space-y-1 text-sm">
            <span>QQ 官方 HTTPS 回调地址</span>
            <TextInput :model-value="selected.webhook" readonly />
          </label>
          <p v-else-if="selected.qqMode === 'webhook'" class="text-xs text-muted">
            请让管理员将服务器的 PUBLIC_BASE_URL 设为公网 HTTPS 地址，系统会在这里生成回调地址。
          </p>
          <p v-else-if="selected.qqMode === 'websocket'" class="text-xs text-muted">
            由服务器主动连接腾讯网关，无需公网 IP 或回调地址。
          </p>
          <div class="flex flex-wrap gap-2">
            <Button icon="edit" :disabled="busy" @click="editConnection('edit')">编辑连接</Button>
            <Button :icon="selected.enabled ? 'close' : 'check'" :disabled="busy || (!selected.enabled && !enabled)"
              @click="toggleConnection(selected)">{{ selected.enabled ? '停用机器人' : '启用机器人' }}</Button>
          </div>
        </template>
        <form v-if="editor" class="space-y-3 border-t border-line pt-3" @submit.prevent="saveTransport">
          <h3 class="text-sm font-medium">{{ editor === 'create' ? '添加机器人' : '编辑连接' }}</h3>
          <label class="block space-y-1 text-sm">
            <span>连接名称</span>
            <TextInput v-model="draft.label" :maxlength="80" required />
          </label>
          <label v-if="editor === 'create'" class="block space-y-1 text-sm">
            <span>机器人类型</span>
            <select v-model="draft.adapter" class="block w-full rounded-md border border-line bg-surface-2 p-2"
              @change="draft.secret = ''; draft.botId = ''">
              <option value="onebot11">NapCat / OneBot 11</option>
              <option value="qq">QQ 官方机器人</option>
            </select>
          </label>
          <label v-if="editor === 'create'" class="block space-y-1 text-sm">
            <span>{{ draft.adapter === 'onebot11' ? '机器人 QQ 号' : '机器人 AppID' }}</span>
            <TextInput v-model="draft.botId" inputmode="numeric" :maxlength="20" required />
          </label>
          <label v-if="draft.adapter === 'onebot11'" class="block space-y-1 text-sm">
            <span>NapCat 正向 WebSocket 地址</span>
            <TextInput v-model="draft.endpoint" placeholder="ws://127.0.0.1:3001/" :maxlength="300" required />
            <span class="block text-xs text-muted">填写管理员允许的完整内网地址，包括端口和路径。更换地址时请填写新地址的 Token。</span>
          </label>
          <template v-else>
            <label class="block space-y-1 text-sm">
              <span>QQ 接收方式</span>
              <select v-model="draft.qqMode" class="block w-full rounded-md border border-line bg-surface-2 p-2">
                <option value="websocket">出站 WebSocket（无需公网 IP）</option>
                <option value="webhook">签名 Webhook（需要公网 HTTPS）</option>
              </select>
            </label>
            <label class="flex gap-2 text-sm">
              <input v-model="draft.sandbox" type="checkbox" />
              机器人已在 QQ 开放平台配置沙箱
            </label>
          </template>
          <label class="block space-y-1 text-sm">
            <span>{{ draft.adapter === 'onebot11' ? 'NapCat Token' : 'QQ AppSecret' }}</span>
            <input v-model="draft.secret" type="password" autocomplete="new-password" :minlength="8" :maxlength="256"
              :required="editor === 'create' || (draft.adapter === 'onebot11' && draft.endpoint.trim() !== selected?.endpoint)"
              :placeholder="editor === 'edit' ? '留空保留现有凭证' : undefined"
              class="block w-full rounded-md border border-line bg-surface-2 p-2" />
          </label>
          <div class="flex flex-wrap gap-2">
            <Button icon="check" type="submit" :disabled="busy">保存连接</Button>
            <Button icon="close" type="button" :disabled="busy" @click="closeEditor">取消</Button>
          </div>
        </form>
      </div>
    </SettingsCard>

    <SettingsCard v-if="selected" title="接入与私聊">
      <div class="space-y-3">
        <form class="space-y-3" @submit.prevent="saveConnection">
          <label class="block space-y-1 text-sm">
            <span>默认角色和已有 AI 私聊</span>
            <select v-model="conversationId" class="block w-full rounded-md border border-line bg-surface-2 p-2" required>
              <option value="" disabled>选择一个已有会话</option>
              <option v-for="item in sessions" :key="item.id" :value="item.id">
                {{ item.personaName }} · {{ item.name || '私聊' }} · {{ item.id.slice(-6) }}
              </option>
            </select>
          </label>
          <p v-if="selected.selectedConversationId && selected.selectedConversationId !== selected.conversationId"
            class="text-xs text-muted">
            QQ 主人私聊当前使用
            {{ sessions.find(item => item.id === selected?.selectedConversationId)?.name || selected.selectedConversationId }}
          </p>
          <label class="block space-y-1 text-sm">
            <span>群白名单，每行一个{{ selected.adapter === 'onebot11' ? ' QQ 群号' : ' group_openid' }}</span>
            <Textarea v-model="groups" :rows="3" />
          </label>
          <label class="flex gap-2 text-sm">
            <input v-model="allowVisitors" type="checkbox" />
            允许未绑定身份在私聊中使用此角色
          </label>
          <Button icon="check" type="submit" :disabled="busy">保存接入</Button>
        </form>
        <p class="text-xs text-muted">验证后的 QQ 私聊身份代表当前登录的 NenoChat 用户，将继续上面选定的 AI 私聊。其他私聊按访客配置处理，群里的发言使用该群会话。</p>
        <div v-if="selected.boundId && !changingOwner" class="space-y-2 border-t border-line pt-3">
          <p class="break-all text-sm">已绑定 {{ selected.boundId }}</p>
          <p class="text-xs text-muted">QQ 私聊发送「/角色 角色名」可切换到该角色的最近私聊，也可指定会话 ID。</p>
          <div class="flex flex-wrap gap-2">
            <Button icon="edit" :disabled="busy || !enabled || !selected.enabled" @click="ownerIdentity = ''; changingOwner = true">更换主人身份</Button>
            <Button icon="logout" :disabled="busy" @click="unpair">解除绑定</Button>
          </div>
        </div>
        <form v-else class="space-y-2 border-t border-line pt-3" @submit.prevent="pair">
          <label class="block space-y-1 text-sm">
            <span>{{ selected.adapter === 'onebot11' ? '主人 QQ 号（你本人的 QQ 数字账号）' : '主人 OpenID（此机器人的私聊用户 OpenID）' }}</span>
            <TextInput v-model="ownerIdentity" :inputmode="selected.adapter === 'onebot11' ? 'numeric' : 'text'"
              :required="selected.adapter === 'onebot11'" :maxlength="selected.adapter === 'onebot11' ? 20 : 128"
              :placeholder="selected.adapter === 'qq' ? '不知道 OpenID 可留空，由配对识别' : undefined" />
          </label>
          <div class="flex flex-wrap gap-2">
            <Button icon="key" type="submit" :disabled="busy || !enabled || !selected.enabled || !selected.conversationId">
              {{ changingOwner ? '解除当前绑定并生成配对码' : '生成私聊配对码' }}
            </Button>
            <Button v-if="changingOwner" icon="close" :disabled="busy" @click="changingOwner = false">取消</Button>
          </div>
          <div v-if="pairing" class="space-y-1">
            <p class="text-sm">在 {{ new Date(pairing.expiresAt).toLocaleTimeString() }} 前将以下指令私发给机器人。</p>
            <code class="block select-all break-all rounded bg-surface-2 p-2 text-sm">{{ pairing.command }}</code>
          </div>
        </form>
      </div>
    </SettingsCard>

    <SettingsCard v-if="role" title="访客角色与记忆">
      <form class="space-y-3" @submit.prevent="saveRole">
        <label class="block space-y-1 text-sm">
          <span>记忆模式</span>
          <select v-model="role.mode" class="block w-full rounded-md border border-line bg-surface-2 p-2">
            <option value="isolated">各自记忆</option>
            <option value="shared">共享记忆</option>
          </select>
        </label>
        <p class="text-xs text-muted">访客私聊和各群保留独立记录。共享模式下，访客可以读取你确认的事实，或用「/共享 内容」提出待审经历。</p>
        <label class="block space-y-1 text-sm">
          <span>对访客公开的人设</span>
          <Textarea v-model="role.publicPrompt" :rows="3" :maxlength="3000" />
        </label>
        <Button icon="check" type="submit" :disabled="busy">保存角色设置</Button>
      </form>
      <div class="mt-4 space-y-3 border-t border-line pt-3">
        <h3 class="text-sm font-medium">主人确认的共享事实</h3>
        <div v-for="item in role.facts" :key="item.id" class="flex flex-wrap items-center gap-2">
          <p class="min-w-32 flex-1 break-words text-sm">{{ item.content }}</p>
          <Button icon="edit" :disabled="busy" @click="review = { content: item.content, replaces: item.id }">编辑</Button>
          <Button icon="minus" :disabled="busy" @click="changeFact({ replaces: item.id })">撤下</Button>
        </div>
        <Button icon="plus" v-if="!review" :disabled="busy" @click="review = { content: '' }">添加共享事实</Button>
        <div v-if="role.proposals.length" class="space-y-2">
          <h3 class="text-sm font-medium">待审核的共享提议</h3>
          <div v-for="item in role.proposals" :key="item.id" class="flex flex-wrap items-center gap-2">
            <p class="min-w-32 flex-1 break-words text-sm">{{ item.content }}</p>
            <Button icon="edit" :disabled="busy" @click="review = { content: item.content, proposalId: item.id }">审核</Button>
            <Button icon="close" :disabled="busy" @click="changeFact({ proposalId: item.id })">拒绝</Button>
          </div>
        </div>
        <form v-if="review" class="space-y-2" @submit.prevent="changeFact(review)">
          <label class="block space-y-1 text-sm">
            <span>确认公开的正文</span>
            <Textarea v-model="review.content" :rows="3" :maxlength="500" required />
          </label>
          <div class="flex gap-2">
            <Button icon="check" type="submit" :disabled="busy || !review.content.trim()">确认公开</Button>
            <Button icon="close" type="button" @click="review = null">取消</Button>
          </div>
        </form>
      </div>
    </SettingsCard>

    <SettingsCard v-if="selected" title="最近回复">
      <p v-if="!events.length" class="mt-2 text-sm text-muted">暂无回复记录</p>
      <ul v-else class="mt-2 divide-y divide-line text-sm">
        <li v-for="item in events" :key="item.id" class="flex flex-wrap gap-x-2 py-2">
          <time :datetime="new Date(item.receivedAt).toISOString()" class="text-muted">{{ new Date(item.receivedAt).toLocaleString() }}</time>
          <span>{{ item.kind === 'group' ? '群 @' : '私聊' }} · {{ statusLabel(item.status) }}</span>
          <span v-if="item.reason" class="text-muted">{{ reasonLabel(item.reason) }}</span>
        </li>
      </ul>
    </SettingsCard>
  </div>
</template>
