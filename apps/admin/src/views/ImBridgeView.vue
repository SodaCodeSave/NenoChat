<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { request } from '@/api/http'
import Alert from '@/components/ui/form/Alert.vue'
import Button from '@/components/ui/form/Button.vue'
import Field from '@/components/ui/form/Field.vue'
import TextInput from '@/components/ui/form/TextInput.vue'

interface Connection {
  id: string
  ownerId: string
  adapter: 'onebot11' | 'qq'
  label: string
  botId: string
  endpoint: string | null
  webhook: string | null
  enabled: boolean
  status: string
  sandbox: boolean
  lastEventAt: number | null
}

const statusLabels: Record<string, string> = {
  disabled: '已停用', waiting: '等待连接', verified: '回调已验证',
  connected: '已连接', disconnected: '连接中断', credential_error: '凭证无效',
  endpoint_blocked: '地址未获准', identity_error: '机器人账号不一致', ingress_error: '事件入库失败',
}
const connections = ref<Connection[]>([])
const enabled = ref(false)
const busy = ref(false)
const error = ref('')
const notice = ref('')
const draft = ref({
  label: '', ownerId: '', adapter: 'onebot11', botId: '', endpoint: '', secret: '', sandbox: true,
})
const rotating = ref<string | null>(null)
const rotatedSecret = ref('')
const changeLabel = ref('')
const changeEndpoint = ref('')

function edit(row: Connection) {
  rotating.value = row.id
  rotatedSecret.value = ''
  changeLabel.value = row.label
  changeEndpoint.value = row.endpoint ?? ''
}

async function act(action: () => Promise<void>): Promise<void> {
  busy.value = true
  notice.value = ''
  error.value = ''
  try {
    await action()
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '请求失败'
  } finally {
    busy.value = false
  }
}

async function load(): Promise<void> {
  const data = await request<{ enabled: boolean; connections: Connection[] }>('/admin/im/connections')
  enabled.value = data.enabled
  connections.value = data.connections
}

function create(): void {
  void act(async () => {
    const created = await request<Connection>('/admin/im/connections', { method: 'POST', body: {
      ...draft.value, endpoint: draft.value.adapter === 'onebot11' ? draft.value.endpoint.trim() : undefined,
    } })
    connections.value = [...connections.value, created]
    draft.value.secret = ''
    draft.value.botId = ''
    draft.value.label = ''
    draft.value.endpoint = ''
    notice.value = '已创建。请在接入账号的 NenoChat 设置里选择 AI 私聊。'
  })
}

function update(row: Connection, nextEnabled: boolean, editing = false): void {
  void act(async () => {
    const next = await request<Connection>('/admin/im/connections/' + row.id, {
      method: 'PATCH', body: { enabled: nextEnabled, ...(editing ? {
        label: changeLabel.value.trim(), secret: rotatedSecret.value || undefined,
        endpoint: row.adapter === 'onebot11' ? changeEndpoint.value.trim() : undefined,
      } : {}) },
    })
    connections.value = connections.value.map((item) => item.id === row.id ? next : item)
    if (editing) {
      rotatedSecret.value = ''
      rotating.value = null
      notice.value = '连接设置已保存'
    }
  })
}

onMounted(() => act(load))
</script>

<template>
  <section class="mx-auto max-w-5xl space-y-5 p-6">
    <header class="flex items-center justify-between gap-3">
      <h1 class="text-lg font-semibold">外部 IM 接入</h1>
      <Button :disabled="busy" @click="act(load)">刷新状态</Button>
    </header>
    <Alert v-if="error" tone="danger">{{ error }}</Alert>
    <Alert v-if="notice">{{ notice }}</Alert>
    <p v-if="!enabled" class="text-sm text-muted">服务器的 IM 桥未开启。设置 IM_BRIDGE_ENABLED 后可单独启用连接。</p>

    <div v-for="row in connections" :key="row.id" class="space-y-3 rounded-xl border border-line p-4">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 class="font-medium">{{ row.label }}</h2>
          <p class="text-sm text-muted">
            {{ row.adapter === 'onebot11' ? 'NapCat / OneBot 11' : row.sandbox ? 'QQ 官方沙箱' : 'QQ 官方正式' }}
            · {{ row.botId }} · {{ statusLabels[row.status] ?? row.status }}
          </p>
          <p class="text-xs text-muted">NenoChat 账号 {{ row.ownerId }}</p>
        </div>
        <div class="flex gap-2">
          <Button :disabled="busy || (!row.enabled && !enabled)" @click="update(row, !row.enabled)">
            {{ row.enabled ? '停用' : '启用' }}
          </Button>
          <Button :disabled="busy" @click="edit(row)">连接设置</Button>
        </div>
      </div>
      <p v-if="row.endpoint" class="break-all text-sm text-muted">{{ row.endpoint }}</p>
      <Field v-if="row.webhook" label="QQ HTTPS 回调地址">
        <TextInput :model-value="row.webhook" readonly />
      </Field>
      <p v-if="row.lastEventAt" class="text-xs text-muted">最近入站 {{ new Date(row.lastEventAt).toLocaleString() }}</p>
      <form v-if="rotating === row.id" class="flex flex-wrap items-end gap-2" @submit.prevent="update(row, row.enabled, true)">
        <Field label="连接名称" for-id="im-edit-name">
          <TextInput id="im-edit-name" v-model="changeLabel" required />
        </Field>
        <Field v-if="row.adapter === 'onebot11'" label="正向 WebSocket 地址" for-id="im-edit-address">
          <TextInput id="im-edit-address" v-model="changeEndpoint" required />
        </Field>
        <Field label="新凭证，留空沿用" for-id="im-edit-secret">
          <input id="im-edit-secret" v-model="rotatedSecret" type="password" autocomplete="new-password"
            class="w-full rounded-md border border-line bg-surface-2 p-2" />
        </Field>
        <Button type="submit" :disabled="busy || !changeLabel.trim()">保存连接</Button>
        <Button type="button" @click="rotating = null; rotatedSecret = ''">取消</Button>
      </form>
    </div>

    <form class="space-y-4 rounded-xl border border-line p-4" @submit.prevent="create">
      <h2 class="font-medium">新建连接</h2>
      <div class="grid gap-3 md:grid-cols-2">
        <Field label="连接名称" for-id="im-name"><TextInput id="im-name" v-model="draft.label" required /></Field>
        <Field label="接入账号的 NenoChat 用户 ID" for-id="im-owner"><TextInput id="im-owner" v-model="draft.ownerId" required /></Field>
        <label class="space-y-1.5 text-sm">
          <span class="block">适配器</span>
          <select v-model="draft.adapter" class="w-full rounded-md border border-line bg-surface-2 p-2">
            <option value="onebot11">NapCat / OneBot 11</option>
            <option value="qq">QQ 官方机器人</option>
          </select>
        </label>
        <Field for-id="im-bot-id" :label="draft.adapter === 'onebot11' ? '机器人 QQ 号' : '机器人 AppID'">
          <TextInput id="im-bot-id" v-model="draft.botId" inputmode="numeric" required />
        </Field>
        <Field v-if="draft.adapter === 'onebot11'" for-id="im-napcat-address" label="运维允许的正向 WebSocket 地址">
          <TextInput id="im-napcat-address" v-model="draft.endpoint" placeholder="ws://127.0.0.1:3001/" required />
        </Field>
        <label v-else class="flex items-center gap-2 text-sm">
          <input v-model="draft.sandbox" type="checkbox" />
          QQ 平台已配置沙箱成员
        </label>
        <Field for-id="im-secret" :label="draft.adapter === 'onebot11' ? 'NapCat Token' : 'QQ AppSecret'">
          <input id="im-secret" v-model="draft.secret" type="password" autocomplete="new-password" required
            class="w-full rounded-md border border-line bg-surface-2 p-2" />
        </Field>
      </div>
      <Button type="submit" :disabled="busy">创建连接</Button>
    </form>
  </section>
</template>
