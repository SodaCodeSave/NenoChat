<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { API_PREFIX } from '@nenochat/shared'
import { http } from '@/api/http'
import Button from '@/components/ui/form/Button.vue'
import SettingsCard from '@/components/ui/form/SettingsCard.vue'
import TextInput from '@/components/ui/form/TextInput.vue'
import Textarea from '@/components/ui/form/Textarea.vue'

interface Connection {
  id: string
  label: string
  adapter: 'onebot11' | 'qq'
  enabled: boolean
  status: string
  botId: string
  boundId: string | null
  personaId: string | null
  conversationId: string | null
  selectedConversationId: string | null
  whiteList: string[]
  allowVisitors: boolean
}

interface Session { id: string; personaId: string; name: string | null; personaName: string }
interface Fact { id: string; content: string }
interface RoleSettings { mode: 'isolated' | 'shared'; publicPrompt: string; facts: Fact[]; proposals: Fact[] }
interface ReplyEvent { id: string; kind: 'private' | 'group'; status: string; reason: string | null; receivedAt: number }

const labels: Record<string, string> = {
  disabled: '已停用', waiting: '等待连接', verified: '回调已验证', connected: '已连接',
  disconnected: '连接中断', credential_error: '凭证无效', endpoint_blocked: '地址未获准',
  identity_error: '机器人不匹配', ingress_error: '入站失败',
  pending: '已入队', generating: '生成中', ready: '待发送', sending: '发送中',
  sent: '已确认发送', failed: '失败', expired: '回复已超期', unknown: '发送结果未知',
}
const reasons: Record<string, string> = {
  settings_changed: '接入或共享设置已变更', role_unavailable: '角色不可用', session_unavailable: '原会话不可用',
  role_mode_unavailable: '角色与账号的当前模式不匹配', model_unconfigured: '请配置服务器模型',
  client_only_model: '模型凭证只存于客户端', model_disabled: '模型已停用', model_failed: '模型调用失败',
  model_empty: '模型未返回文本', model_timeout: '模型响应超时', reply_window_expired: '已超过被动回复期限',
  napcat_disconnected: '等待 NapCat 重连', napcat_rejected: 'NapCat 拒绝发送', napcat_result_unknown: 'NapCat 回执丢失',
  qq_token_unavailable: '无法取得 QQ 访问凭证', qq_rate_limited: 'QQ 限频', qq_rejected: 'QQ 拒绝发送',
  qq_result_unknown: 'QQ 回执丢失', generation_interrupted: '服务在生成时中断', delivery_interrupted: '服务在发送时中断',
  input_unavailable: '入站消息已删除', invalid_target: '外部会话 ID 无效',
}
const enabled = ref(false)
const connections = ref<Connection[]>([])
const sessions = ref<Session[]>([])
const currentId = ref('')
const selected = computed(() => connections.value.find((row) => row.id === currentId.value))
const conversationId = ref('')
const groups = ref('')
const allowVisitors = ref(false)
const role = ref<RoleSettings | null>(null)
const qq = ref('')
const pairing = ref<{ command: string; expiresAt: number } | null>(null)
const review = ref<{ content: string; replaces?: string; proposalId?: string } | null>(null)
const events = ref<ReplyEvent[]>([])
const busy = ref(false)
const error = ref('')
const notice = ref('')
let timer: ReturnType<typeof setInterval> | undefined
let pairingTimer: ReturnType<typeof setTimeout> | undefined

async function act(action: () => Promise<void>) {
  if (busy.value) return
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

async function refreshStatus(id = currentId.value) {
  if (!id) return
  const data = await http.get<{ enabled: boolean; connections: Connection[]; sessions: Session[] }>(API_PREFIX + '/im/connections')
  if (id !== currentId.value) return
  enabled.value = data.enabled
  connections.value = data.connections
  sessions.value = data.sessions
  if (selected.value?.boundId) clearPairingDisplay()
  const result = await http.get<{ events: ReplyEvent[] }>(`${API_PREFIX}/im/connections/${id}/events`)
  if (id === currentId.value) events.value = result.events
}

async function select(id: string) {
  currentId.value = id
  const row = selected.value
  conversationId.value = row?.conversationId ?? ''
  groups.value = row?.whiteList.join('\n') ?? ''
  allowVisitors.value = row?.allowVisitors ?? false
  clearPairingDisplay()
  qq.value = ''
  events.value = []
  review.value = null
  await loadRole(row?.personaId)
  await refreshStatus(id)
}

async function load() {
  const data = await http.get<{ enabled: boolean; connections: Connection[]; sessions: Session[] }>(API_PREFIX + '/im/connections')
  enabled.value = data.enabled
  connections.value = data.connections
  sessions.value = data.sessions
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
    const result = await http.post<{ command: string; expiresAt: number }>(`${API_PREFIX}/im/connections/${currentId.value}/pairing`, {
      qq: selected.value?.adapter === 'onebot11' ? qq.value.trim() : undefined,
    })
    pairing.value = result
    pairingTimer = setTimeout(clearPairingDisplay, Math.max(0, result.expiresAt - Date.now()))
  })
}

function unpair() {
  void act(async () => {
    await http.delete(`${API_PREFIX}/im/connections/${currentId.value}/pairing`)
    clearPairingDisplay()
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
    if (!busy.value && currentId.value) void refreshStatus().catch(() => { error.value = '状态刷新失败，请重试' })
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
    <div v-if="!connections.length" class="space-y-2">
      <p class="text-sm text-muted">
        {{ busy ? '正在读取连接' : '还没有接入连接。请让服务器管理员在管理面板的「外部 IM」中分配机器人。' }}
      </p>
      <Button icon="refresh" :disabled="busy" @click="act(load)">刷新</Button>
    </div>

    <SettingsCard v-if="selected" title="接入与私聊">
      <div class="space-y-3">
        <label class="block space-y-1 text-sm">
          <span>机器人</span>
          <select :value="currentId" :disabled="busy" class="block w-full rounded-md border border-line bg-surface-2 p-2"
            @change="act(() => select(($event.target as HTMLSelectElement).value))">
            <option v-for="item in connections" :key="item.id" :value="item.id">{{ item.label }}</option>
          </select>
        </label>
        <p class="text-sm text-muted">
          {{ selected.adapter === 'onebot11' ? 'NapCat' : 'QQ 官方机器人' }} · {{ selected.botId }} ·
          {{ enabled ? (labels[selected.status] ?? selected.status) : '服务器 IM 桥已停用' }}
        </p>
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
        <div v-if="selected.boundId" class="space-y-2 border-t border-line pt-3">
          <p class="break-all text-sm">已绑定 {{ selected.boundId }}</p>
          <p class="text-xs text-muted">QQ 私聊发送「/角色 角色名」可切换到该角色的最近私聊，也可指定会话 ID。</p>
          <Button icon="logout" :disabled="busy" @click="unpair">解除绑定</Button>
        </div>
        <form v-else class="space-y-2 border-t border-line pt-3" @submit.prevent="pair">
          <label v-if="selected.adapter === 'onebot11'" class="block space-y-1 text-sm">
            <span>你的 QQ 数字账号</span>
            <TextInput v-model="qq" inputmode="numeric" required />
          </label>
          <Button icon="key" type="submit" :disabled="busy || !enabled || !selected.enabled || !selected.conversationId">生成私聊配对码</Button>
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
      <Button icon="refresh" :disabled="busy" @click="act(() => refreshStatus())">刷新状态</Button>
      <p v-if="!events.length" class="mt-2 text-sm text-muted">暂无回复记录</p>
      <ul v-else class="mt-2 divide-y divide-line text-sm">
        <li v-for="item in events" :key="item.id" class="flex flex-wrap gap-x-2 py-2">
          <time :datetime="new Date(item.receivedAt).toISOString()" class="text-muted">{{ new Date(item.receivedAt).toLocaleString() }}</time>
          <span>{{ item.kind === 'group' ? '群 @' : '私聊' }} · {{ labels[item.status] ?? item.status }}</span>
          <span v-if="item.reason" class="text-muted">{{ reasons[item.reason] ?? item.reason }}</span>
        </li>
      </ul>
    </SettingsCard>
  </div>
</template>
