<script setup lang="ts">
import ErrorText from '@/components/ui/ErrorText.vue'
import { computed } from 'vue'
import Icon from '@/components/ui/Icon.vue'
import SvgIcon from '@/components/ui/SvgIcon.vue'
import { AI_PROVIDER_PRESETS } from '@/config/ai-providers'
import { useAgentStore } from '@/stores/agent'

const agent = useAgentStore()

/** 预设里挑常用的几个先露出来，其余折叠 */
const presets = computed(() =>
  AI_PROVIDER_PRESETS.filter((preset) =>
    ['openai', 'deepseek', 'siliconcloud', 'openrouter', 'zhipu', 'qwen', 'ollama'].includes(preset.id),
  ),
)

const summary = computed(() => {
  const target = agent.target
  if (!target) return ''
  return `${target.name} · ${target.model}`
})
</script>

<template>
  <div class="px-4 pb-2">
    <div class="rounded-xl bg-surface-2 p-3">
      <div class="mb-2 flex items-center justify-between">
        <p class="text-[12px] font-medium text-text-strong">
          {{ agent.step === 'key' || agent.step === 'testing' ? '粘贴 API Key' : '选择 AI 服务商' }}
        </p>
        <button
          v-if="agent.step === 'custom'"
          type="button"
          class="text-[11px] text-muted hover:text-accent"
          @click="agent.back()"
        >
          返回
        </button>
      </div>

      <!-- 选服务商 -->
      <div v-if="agent.step === 'pick'" class="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
        <button
          v-for="(preset, index) in presets"
          :key="preset.id"
          type="button"
          class="press stagger-rise flex items-center gap-2 rounded-lg bg-surface px-2.5 py-2 text-left transition-colors hover:bg-surface-3"
          :style="{ '--i': index }"
          @click="agent.pickPreset(preset.id)"
        >
          <SvgIcon :source="preset.icon" :label="preset.name" class="h-4 w-4" />
          <span class="min-w-0 truncate text-[13px] text-text">{{ preset.label }}</span>
        </button>
        <button
          type="button"
          class="press flex items-center gap-2 rounded-lg bg-surface px-2.5 py-2 text-left transition-colors hover:bg-surface-3"
          @click="agent.startCustom()"
        >
          <Icon name="plus" :size="15" class="text-muted" />
          <span class="text-[13px] text-text">自定义</span>
        </button>
      </div>

      <!-- 自定义表单：地址与模型名进不了聊天正文，只能在这里填 -->
      <div v-else-if="agent.step === 'custom'" class="animate-rise-in space-y-1.5">
        <input
          v-model="agent.custom.name"
          type="text"
          placeholder="名称，可留空"
          class="h-9 w-full rounded-lg bg-surface px-2.5 text-[13px] outline-none placeholder:text-muted"
        />
        <input
          v-model="agent.custom.baseUrl"
          type="text"
          placeholder="Base URL，例如 https://api.openai.com/v1"
          class="h-9 w-full rounded-lg bg-surface px-2.5 text-[13px] outline-none placeholder:text-muted"
        />
        <input
          v-model="agent.custom.model"
          type="text"
          placeholder="模型名，例如 gpt-6-luna"
          class="h-9 w-full rounded-lg bg-surface px-2.5 text-[13px] outline-none placeholder:text-muted"
          @keydown.enter="agent.confirmCustom()"
        />
        <button
          type="button"
          class="press h-9 w-full rounded-lg bg-accent text-[13px] font-medium text-accent-text disabled:opacity-50"
          :disabled="!agent.target"
          @click="agent.confirmCustom()"
        >
          继续
        </button>
      </div>

      <!-- 等 Key -->
      <div v-else class="animate-rise-in flex items-center gap-2">
        <Icon
          :name="agent.step === 'testing' ? 'refresh' : 'at'"
          :size="14"
          :class="agent.step === 'testing' ? 'animate-spin text-accent' : 'text-muted'"
        />
        <p class="min-w-0 flex-1 truncate text-[12px] text-muted">
          <template v-if="agent.step === 'testing'">正在验证 {{ summary }}…</template>
          <template v-else-if="agent.target?.keyless">
            {{ summary }} · 本地模型直接点发送即可
          </template>
          <template v-else>{{ summary }} · 去服务商后台拿一个 Key，粘到下方输入框</template>
        </p>
        <button
          v-if="agent.step !== 'testing'"
          type="button"
          class="shrink-0 text-[11px] text-muted hover:text-accent"
          @click="agent.back()"
        >
          换一个
        </button>
      </div>

      <p v-if="agent.error" class="animate-rise-in mt-2 rounded-lg bg-danger/10 px-2.5 py-1.5 text-[12px] text-danger">
        <ErrorText :error="agent.error" />
      </p>

      <button
        type="button"
        class="mt-2 text-[11px] text-muted hover:text-text"
        @click="agent.dismiss()"
      >
        以后再说
      </button>
    </div>
  </div>
</template>
