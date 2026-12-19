<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { useRouter } from 'vue-router'
import { aiApi } from '@/api/ai'
import { errorText } from '@/api/error-display'
import BrandLogo from '@/components/layout/BrandLogo.vue'
import { AI_PROVIDER_PRESETS } from '@/config/ai-providers'
import { dismissFirstRun, firstRunKey } from '@/app/first-run-guide'
import { useAiStore } from '@/stores/ai'
import { useAuthStore } from '@/stores/auth'
import { useConversationsStore } from '@/stores/conversations'
import { useServersStore } from '@/stores/servers'
import { useUiStore } from '@/stores/ui'

const router = useRouter()
const ai = useAiStore()
const auth = useAuthStore()
const servers = useServersStore()
const conversations = useConversationsStore()
const ui = useUiStore()
const serverId = servers.currentId ?? ''
const userId = auth.user?.id ?? ''
const key = firstRunKey(serverId, userId)
let mounted = true
const isCurrent = () => mounted && auth.isAuthenticated &&
  servers.currentId === serverId && auth.user?.id === userId

const presets = AI_PROVIDER_PRESETS.filter(({ id }) =>
  ['openai', 'deepseek', 'siliconcloud', 'openrouter', 'zhipu', 'qwen', 'ollama'].includes(id),
)
const presetId = ref('')
const custom = ref({ name: '', baseUrl: '', model: '' })
const secret = ref('')
const step = ref<1 | 2 | 3>(1)
const busy = ref(false)
const error = ref('')
// Retry only the failed operation. This state, including the credential, lives
// only as long as this view and is invalidated when any input changes.
let checkpoint: { fingerprint: string; tested: boolean; providerId?: string } | undefined
const target = computed(() => {
  const preset = presets.find(({ id }) => id === presetId.value)
  if (preset) return { name: preset.name, baseUrl: preset.baseUrl, model: preset.model, keyless: !!preset.keyless }
  if (presetId.value !== 'custom' || !custom.value.baseUrl.trim() || !custom.value.model.trim()) {
    return null
  }
  return {
    name: custom.value.name.trim() || '自定义服务商',
    baseUrl: custom.value.baseUrl.trim(),
    model: custom.value.model.trim(),
    keyless: false,
  }
})

function selectProvider(id: string): void {
  checkpoint = undefined
  secret.value = ''
  error.value = ''
  presetId.value = id
  step.value = id && id !== 'custom' ? 2 : 1
}

async function connect(): Promise<void> {
  const provider = target.value
  if (!provider || busy.value || !isCurrent() || step.value !== 2) return
  const apiKey = provider.keyless ? '' : secret.value.trim()
  if (!provider.keyless && !apiKey) return
  const fingerprint = JSON.stringify([provider.name, provider.baseUrl, provider.model, apiKey])
  if (checkpoint?.fingerprint !== fingerprint) checkpoint = { fingerprint, tested: false }
  const progress = checkpoint
  busy.value = true
  error.value = ''
  try {
    if (!progress.tested) {
      const probe = await aiApi.testProvider({ baseUrl: provider.baseUrl, apiKey, model: provider.model })
      if (!isCurrent()) return
      if (!probe.ok) throw new Error('连接测试未通过')
      progress.tested = true
    }
    if (!progress.providerId) {
      const { provider: saved } = await aiApi.createProvider({
        baseUrl: provider.baseUrl, name: provider.name, model: provider.model, apiKey,
      })
      if (!isCurrent()) return
      progress.providerId = saved.id
    }
    await ai.saveSettings({ defaultModelProviderId: progress.providerId, defaultModel: provider.model })
    if (!isCurrent()) return
    secret.value = ''
    checkpoint = undefined
    step.value = 3
    void ai.load(true).catch(() => undefined)
  } catch (e) {
    if (!isCurrent()) return
    const message = errorText(e, '连接失败，请检查服务商地址、模型名和 API Key 后重试。')
    error.value = apiKey ? message.split(apiKey).join('••••') : message
  } finally {
    busy.value = false
  }
}

async function leave(path = '/'): Promise<void> {
  if (!isCurrent() || busy.value) return
  secret.value = ''
  dismissFirstRun(key)
  await router.replace(path)
}

async function startChat(): Promise<void> {
  if (ui.roleplayEnabled) {
    await leave(ai.userPersonas.length ? '/contacts' : '/persona/new')
    return
  }
  if (busy.value || !isCurrent()) return
  busy.value = true
  error.value = ''
  try {
    const { conversation } = await aiApi.openConversation({ fresh: true })
    if (!isCurrent()) return
    await conversations.refresh().catch(() => undefined)
    if (!isCurrent()) return
    dismissFirstRun(key)
    await router.replace(`/c/${conversation.id}`)
  } catch (e) {
    if (isCurrent()) error.value = errorText(e, '暂时无法打开对话')
  } finally {
    busy.value = false
  }
}

onBeforeUnmount(() => {
  mounted = false
  secret.value = ''
  checkpoint = undefined
})
</script>

<template>
  <main class="mx-auto flex w-full max-w-md max-h-[75dvh] flex-col gap-4 overflow-y-auto px-3 py-4" aria-labelledby="first-run-title">
    <BrandLogo class="h-7 self-start text-text-strong" />
    <header>
      <p class="text-[12px] text-muted">开始使用 · {{ step }} / 3</p>
      <h1 id="first-run-title" class="mt-1 text-xl font-semibold text-text-strong">
        {{ step === 1 ? '选择 AI 服务商' : step === 2 ? '测试模型连接' : '开始第一段对话' }}
      </h1>
      <p class="mt-2 text-sm text-muted">
        {{ step === 1 ? '可以使用已有的服务商账号，也可以连接本地模型。' :
          step === 2 ? '通过一次简短的连接测试后，再保存为默认模型。' : '模型已连接。现在可以开始聊天。' }}
      </p>
    </header>

    <section v-if="step === 1" class="animate-rise-in space-y-3 rounded-xl bg-surface-2 p-4">
      <div class="grid grid-cols-2 gap-2">
        <button v-for="preset in presets" :key="preset.id" type="button"
          class="press rounded-lg bg-raised px-3 py-2 text-left text-sm text-text hover:text-accent"
          @click="selectProvider(preset.id)">
          {{ preset.label }}
        </button>
        <button type="button" class="press rounded-lg bg-raised px-3 py-2 text-left text-sm text-text hover:text-accent"
          @click="selectProvider('custom')">自定义</button>
      </div>
      <form v-if="presetId === 'custom'" class="flex flex-col gap-2" @submit.prevent="target && (step = 2)">
        <label class="text-sm text-text">名称（可选）
          <input v-model="custom.name" class="field-shell mt-1 block w-full rounded-lg px-3 py-2" />
        </label>
        <label class="text-sm text-text">Base URL
          <input v-model="custom.baseUrl" type="url" required placeholder="https://api.example.com/v1"
            class="field-shell mt-1 block w-full rounded-lg px-3 py-2" />
        </label>
        <label class="text-sm text-text">模型 ID
          <input v-model="custom.model" required class="field-shell mt-1 block w-full rounded-lg px-3 py-2" />
        </label>
        <button type="submit" :disabled="!target"
          class="press rounded-lg bg-accent px-3 py-2 text-sm text-accent-text disabled:opacity-50">继续</button>
      </form>
    </section>

    <form v-else-if="step === 2" class="animate-rise-in flex flex-col gap-3 rounded-xl bg-surface-2 p-4" @submit.prevent="connect">
      <p class="break-words text-sm text-text" role="status">{{ target?.name }} · {{ target?.model }}</p>
      <label v-if="target && !target.keyless" class="text-sm text-text">
        API Key
        <input v-model="secret" type="password" autocomplete="off" autocapitalize="off" :spellcheck="false"
          :disabled="busy" class="field-shell mt-1 block w-full rounded-lg px-3 py-2" />
      </label>
      <p v-else-if="target?.keyless" class="text-sm text-muted">本地模型不需要 API Key。</p>
      <button type="submit" :disabled="busy || !target || (!target.keyless && !secret.trim())"
        class="press rounded-lg bg-accent px-3 py-2 text-sm text-accent-text disabled:opacity-50">
        {{ busy ? '正在测试…' : '测试并连接' }}
      </button>
      <button type="button" :disabled="busy" class="text-sm text-muted hover:text-accent"
        @click="selectProvider('')">换服务商</button>
    </form>

    <section v-else class="animate-rise-in rounded-xl bg-surface-2 p-4">
      <button type="button" :disabled="busy"
        class="press rounded-lg bg-accent px-3 py-2 text-sm text-accent-text disabled:opacity-50" @click="startChat">
        {{ ui.roleplayEnabled ? (ai.userPersonas.length ? '选择现有角色' : '创建 AI 角色') : '开始聊天' }}
      </button>
    </section>

    <p v-if="error" class="animate-shake text-sm text-danger" role="alert">{{ error }}</p>

    <footer class="flex flex-wrap gap-4 text-sm text-muted">
      <button type="button" :disabled="busy" class="hover:text-accent disabled:opacity-50" @click="leave()">
        {{ step === 3 ? '返回首页' : '先跳过' }}
      </button>
      <button v-if="step !== 3" type="button" :disabled="busy" class="hover:text-accent disabled:opacity-50"
        @click="leave('/settings/ai')">去设置手动配置</button>
    </footer>
  </main>
</template>
