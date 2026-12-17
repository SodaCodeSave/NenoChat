<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { adminApi, type AdminSettings } from '@/api/admin'
import Button from '@/components/ui/form/Button.vue'
import TextInput from '@/components/ui/form/TextInput.vue'
import Segmented from '@/components/ui/form/Segmented.vue'
import SettingRow from '@/components/ui/form/SettingRow.vue'
import Switch from '@/components/ui/form/Switch.vue'
import Alert from '@/components/ui/form/Alert.vue'
import { formatTime } from '@/utils/format'

const settings = ref<AdminSettings | null>(null)
const loading = ref(true)
const saving = ref(false)
const errorMessage = ref('')
const notice = ref('')

const serverName = ref('')
const registrationMode = ref<string>('open')
const agentEnabled = ref(false)
const savingAgent = ref(false)
const externalConnectorsEnabled = ref(false)
const savingExternal = ref(false)

async function load(): Promise<void> {
  loading.value = true
  try {
    const res = await adminApi.settings.get()
    settings.value = res
    serverName.value = res.serverName
    registrationMode.value = res.registrationMode
    agentEnabled.value = res.agentEnabled
    externalConnectorsEnabled.value = res.externalConnectorsEnabled
  } catch (e) {
    errorMessage.value = e instanceof Error ? e.message : '加载失败'
  } finally {
    loading.value = false
  }
}

onMounted(load)

async function save(): Promise<void> {
  if (!serverName.value.trim()) {
    errorMessage.value = '服务器名不能为空'
    return
  }
  saving.value = true
  errorMessage.value = ''
  notice.value = ''
  try {
    const res = await adminApi.settings.update({
      serverName: serverName.value.trim(),
      registrationMode: registrationMode.value,
    })
    notice.value = '设置已保存，立即生效'
    if (settings.value) {
      settings.value.serverName = res.serverName
      settings.value.registrationMode = res.registrationMode as AdminSettings['registrationMode']
    }
  } catch (e) {
    errorMessage.value = e instanceof Error ? e.message : '保存失败'
  } finally {
    saving.value = false
  }
}

async function toggleAgent(enabled: boolean): Promise<void> {
  savingAgent.value = true
  errorMessage.value = ''
  notice.value = ''
  try {
    const res = await adminApi.settings.setAgentEnabled(enabled)
    agentEnabled.value = res.agentEnabled
    notice.value = enabled
      ? '内置助手已开启：仍可从客户端设置页手动打开'
      : '内置助手已关闭：客户端不再显示助手，已有数据保留'
  } catch (e) {
    errorMessage.value = e instanceof Error ? e.message : '保存失败'
    agentEnabled.value = !enabled
  } finally {
    savingAgent.value = false
  }
}

async function toggleExternalConnectors(enabled: boolean): Promise<void> {
  savingExternal.value = true
  errorMessage.value = ''
  notice.value = ''
  try {
    const res = await adminApi.settings.setExternalConnectors(enabled)
    externalConnectorsEnabled.value = res.externalConnectorsEnabled
    if (!enabled) {
      notice.value = '已关闭：不能再导入外部连接器，已安装的插件也已停止运行（文件保留）'
    } else if (res.failed > 0) {
      errorMessage.value = `已开启，但有 ${res.failed} 个插件加载失败，请检查插件目录与清单`
    } else {
      notice.value = `已开启：${res.loaded} 个外部连接器已加载，刷新客户端设置页即可看到`
    }
  } catch (e) {
    errorMessage.value = e instanceof Error ? e.message : '切换失败'
    externalConnectorsEnabled.value = !enabled
  } finally {
    savingExternal.value = false
  }
}

function modeDescription(mode: string): string {
  if (mode === 'open') return '任何人都能注册，自用小圈子的默认选择'
  if (mode === 'invite') return '新用户必须持有管理面板签发的邀请码'
  return '彻底关闭注册入口'
}
</script>

<template>
  <div>
    <h1 class="mb-4 text-[19px] font-semibold text-text-strong">服务器设置</h1>

    <div v-if="loading" class="space-y-3">
      <div v-for="i in 3" :key="i" class="h-24 animate-pulse rounded-xl border border-line bg-surface-2" />
    </div>

    <template v-else-if="settings">
      <div v-if="errorMessage" class="mb-3 rounded-lg border border-danger/25 bg-danger/10 px-3 py-2 text-[12.5px] text-danger">
        {{ errorMessage }}
      </div>
      <Alert v-if="notice" tone="success" class="mb-3">{{ notice }}</Alert>

      <section class="mb-3 rounded-xl border border-line bg-surface p-4">
        <h2 class="mb-3 text-[14px] font-semibold text-text-strong">基础信息</h2>
        <div class="space-y-3">
          <div>
            <label class="mb-1 block text-[12px] text-muted" for="server-name">服务器名称</label>
            <div class="flex items-center gap-2">
              <TextInput id="server-name" v-model="serverName" type="text" class="w-72" />
              <span v-if="settings.env.serverName !== serverName" class="text-[11px] text-muted">
                env 兜底值：{{ settings.env.serverName }}
              </span>
            </div>
            <p class="mt-1 text-[11px] text-muted">显示在客户端服务器列表与登录页，改完立即生效</p>
          </div>

          <div>
            <div class="mb-1 text-[12px] text-muted">注册模式</div>
            <Segmented
              v-model="registrationMode"
              aria-label="注册模式"
              :options="[
                { value: 'open', label: '开放注册' },
                { value: 'invite', label: '凭邀请码' },
                { value: 'closed', label: '关闭注册' },
              ]"
            />
            <p class="mt-1 text-[11px] text-muted">{{ modeDescription(registrationMode) }}</p>
          </div>

          <div>
            <Button variant="primary" size="sm" :loading="saving" @click="save">保存设置</Button>
          </div>
        </div>
      </section>

      <section class="mb-3 rounded-xl border border-line bg-surface p-4">
        <h2 class="mb-3 flex items-center gap-2 text-[14px] font-semibold text-text-strong">
          内置助手
          <span class="rounded bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-900 dark:bg-amber-900/30 dark:text-amber-200">即将移除</span>
        </h2>
        <SettingRow
          label="Neno 助手"
          :description="
            agentEnabled
              ? '已开启：可从客户端「设置 → 关于」手动打开。新手引导不依赖此功能'
              : '已关闭：客户端不再创建或显示助手会话，已有数据保留，随时可重新开启'
          "
        >
          <Switch :model-value="agentEnabled" :disabled="savingAgent" @update:model-value="toggleAgent" />
        </SettingRow>
      </section>

      <section class="mb-3 rounded-xl border border-line bg-surface p-4">
        <h2 class="mb-3 text-[14px] font-semibold text-text-strong">外部连接器</h2>
        <SettingRow
          label="允许导入与运行外部连接器"
          :description="
            externalConnectorsEnabled
              ? '已开启：管理员可以导入第三方连接器包，插件在独立沙箱子进程里运行，无法读写服务器文件'
              : '已关闭：导入接口直接拒绝，已安装的插件也会停止加载（文件与配置保留，重新开启即恢复）'
          "
        >
          <Switch
            :model-value="externalConnectorsEnabled"
            :disabled="savingExternal"
            @update:model-value="toggleExternalConnectors"
          />
        </SettingRow>
        <p class="mt-2 text-[11px] text-muted">
          外部连接器运行在带 Node 权限模型的沙箱子进程里：文件读写、child_process、worker 与内建模块都被拒绝，出网只走主机白名单。开关关闭时任何导入请求都会被拒绝并返回明确提示。
        </p>
      </section>

      <section class="rounded-xl border border-line bg-surface p-4">
        <h2 class="mb-3 text-[14px] font-semibold text-text-strong">服务器信息（只读）</h2>
        <dl class="grid grid-cols-2 gap-x-8 gap-y-2 text-[12.5px] lg:grid-cols-3">
          <div>
            <dt class="text-muted">版本</dt>
            <dd class="font-mono text-text">{{ settings.version }}</dd>
          </div>
          <div>
            <dt class="text-muted">构建时间</dt>
            <dd class="text-text">{{ formatTime(Date.parse(settings.buildStamp) || null) }}</dd>
          </div>
          <div>
            <dt class="text-muted">最低客户端版本</dt>
            <dd class="font-mono text-text">{{ settings.minClientVersion }}</dd>
          </div>
          <div>
            <dt class="text-muted">单图上传上限</dt>
            <dd class="text-text">{{ settings.maxUploadMb }} MB</dd>
          </div>
          <div>
            <dt class="text-muted">env 注册模式</dt>
            <dd class="text-text">{{ settings.env.registrationMode }}（面板未修改时使用）</dd>
          </div>
        </dl>
        <p class="mt-3 text-[11px] text-muted">
          上传上限等容量类配置仍由环境变量控制；面板可改的是名称、注册模式与助手开关这三项运行时配置。
        </p>
      </section>
    </template>
  </div>
</template>
