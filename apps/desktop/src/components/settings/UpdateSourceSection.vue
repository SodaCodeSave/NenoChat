<script setup lang="ts">
import ErrorText from '@/components/ui/ErrorText.vue'
import { computed, onMounted, ref } from 'vue'
import SettingsCard from '@/components/ui/form/SettingsCard.vue'
import SettingRow from '@/components/ui/form/SettingRow.vue'
import Button from '@/components/ui/form/Button.vue'
import TextInput from '@/components/ui/form/TextInput.vue'
import Segmented from '@/components/ui/form/Segmented.vue'
import {
  applySourcePatch,
  ensureMirrorProbes,
  mirrorLabel,
  refreshMirrorProbes,
  updateSource,
  updaterState,
} from '@/composables/use-updater'
import {
  allPrefixes,
  isUsablePrefix,
  normalizePrefix,
  type MirrorMode,
} from '@/platform/update/mirrors'

const source = updateSource()
const state = updaterState()

const mode = computed<MirrorMode>({
  get: () => source.mode,
  set: (value) => {
    if (value !== source.mode) void applySourcePatch({ mode: value })
  },
})

const modeOptions = [
  { value: 'auto', label: '自动测速' },
  { value: 'fixed', label: '指定镜像' },
  { value: 'direct', label: 'GitHub 直连' },
]

/** 可展示的镜像项：自定义在前，内置在后，最后是直连 */
const mirrorRows = computed(() => [...allPrefixes(source), ''])

const draft = ref('')
const draftError = ref('')

function latencyOf(prefix: string): number | null | undefined {
  const hit = state.probes.find((item) => item.prefix === prefix)
  // undefined 表示还没测过，null 表示探测失败
  return hit ? hit.ms : undefined
}

function latencyText(prefix: string): string {
  const ms = latencyOf(prefix)
  if (ms === undefined) return '未测速'
  if (ms === null) return '不可用'
  return `${ms} ms`
}

function latencyTone(prefix: string): string {
  const ms = latencyOf(prefix)
  if (ms === undefined) return 'text-muted'
  if (ms === null) return 'text-danger'
  if (ms <= 400) return 'text-success'
  if (ms <= 1200) return 'text-text'
  return 'text-muted'
}

/** 点某一行即把它固定为首选源，自动模式下也能一键切过去 */
function pick(prefix: string): void {
  if (source.mode === 'fixed' && source.selected === prefix) return
  void applySourcePatch({ mode: 'fixed', selected: prefix })
}

function isPicked(prefix: string): boolean {
  return source.mode === 'fixed' && source.selected === prefix
}

function addCustom(): void {
  const prefix = normalizePrefix(draft.value)
  if (!prefix || !isUsablePrefix(prefix)) {
    draftError.value = '请输入合法的镜像地址，例如 gh-proxy.com'
    return
  }
  if (allPrefixes(source).includes(prefix)) {
    draftError.value = '这个镜像已经在列表里了'
    return
  }
  draftError.value = ''
  draft.value = ''
  void applySourcePatch({ custom: [...source.custom, prefix] })
}

function removeCustom(prefix: string): void {
  const next = source.custom.filter((item) => item !== prefix)
  const patch: Parameters<typeof applySourcePatch>[0] = { custom: next }
  // 删掉的正好是当前固定源时，退回自动测速，避免选中项指向不存在的镜像
  if (source.mode === 'fixed' && source.selected === prefix) patch.mode = 'auto'
  void applySourcePatch(patch)
}

/** 当前实际使用的源：手动检查后用真实成功的那一个，否则按配置推断 */
const activeLabel = computed(() => {
  if (source.mode === 'direct') return 'GitHub 直连'
  if (source.mode === 'fixed') return mirrorLabel(source.selected)
  if (state.mirror) return mirrorLabel(state.mirror)
  return '自动选择最快镜像'
})

/** 测速状态单独包一层，模板里直接读 state.probing 会被 vue-tsc 当成 ref 解包 */
const probing = computed(() => state.probing)

/** 版本检测走的是官方接口还是被镜像转发 */
const detectLabel = computed(() =>
  state.apiVia ? `${mirrorLabel(state.apiVia)} 转发` : 'api.github.com 直连',
)

onMounted(() => {
  void ensureMirrorProbes()
})
</script>

<template>
  <SettingsCard
    id="update-source"
    title="更新源"
    description="安装包从 GitHub Release 下载，镜像只加速下载；版本检测直连官方接口"
    icon="refresh"
  >
    <SettingRow label="选择方式" description="自动测速会在每次检查前挑延迟最低的镜像">
      <Segmented v-model="mode" :options="modeOptions" size="sm" aria-label="更新源选择方式" />
    </SettingRow>

    <SettingRow stacked label="镜像列表" description="点一行即固定使用该镜像，括号内是探测延迟">
      <div class="space-y-1">
        <div
          v-for="prefix in mirrorRows"
          :key="prefix || 'direct'"
          role="button"
          tabindex="0"
          class="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-surface-3 focus-visible:ring-2 focus-visible:ring-accent/20 focus-visible:outline-none"
          :class="isPicked(prefix) ? 'bg-surface-3' : ''"
          @click="pick(prefix)"
          @keydown.enter.prevent="pick(prefix)"
          @keydown.space.prevent="pick(prefix)"
        >
          <span
            class="h-1.5 w-1.5 shrink-0 rounded-full"
            :class="isPicked(prefix) ? 'bg-accent' : 'bg-surface-3 ring-1 ring-line'"
          />
          <span class="min-w-0 flex-1 truncate font-mono text-[12px] text-text">
            {{ mirrorLabel(prefix) }}
          </span>
          <span class="shrink-0 text-[11px]" :class="latencyTone(prefix)">
            {{ latencyText(prefix) }}
          </span>
          <button
            v-if="prefix && source.custom.includes(prefix)"
            type="button"
            class="shrink-0 rounded px-1 text-[11px] text-muted hover:text-danger"
            title="移除这个镜像"
            @click.stop="removeCustom(prefix)"
          >
            移除
          </button>
        </div>
      </div>
    </SettingRow>

    <SettingRow stacked label="添加镜像" description="填写前缀即可，例如 ghfast.top，会自动补上 https://">
      <div class="space-y-1.5">
        <div class="flex items-center gap-2">
          <TextInput
            v-model="draft"
            size="sm"
            mono
            placeholder="gh-proxy.com"
            :invalid="Boolean(draftError)"
            class="flex-1"
            @keyup.enter="addCustom"
          />
          <Button icon="plus" size="sm" variant="secondary" @click="addCustom">添加</Button>
        </div>
        <p v-if="draftError" class="text-[11px] text-danger"><ErrorText :error="draftError" /></p>
      </div>
    </SettingRow>

    <SettingRow
      label="当前下载源"
      :description="probing ? '正在测速…' : '选中的源不可用时会自动回退到其它可用源'"
    >
      <div class="flex items-center gap-2">
        <span class="max-w-[180px] truncate font-mono text-[12px] text-muted">
          {{ activeLabel }}
        </span>
        <Button icon="refresh"
          size="sm"
          variant="ghost"
          :disabled="probing"
          @click="refreshMirrorProbes()"
        >
          {{ probing ? '测速中…' : '重新测速' }}
        </Button>
      </div>
    </SettingRow>

    <SettingRow
      label="版本检测"
      description="官方接口不可达时会自动尝试用镜像转发，但多数镜像不代理 api 域"
    >
      <span class="max-w-[180px] truncate font-mono text-[12px] text-muted">
        {{ detectLabel }}
      </span>
    </SettingRow>
  </SettingsCard>
</template>
