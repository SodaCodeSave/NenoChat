<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { errorText } from '@/api/error-display'
import type { NotificationLevel, NotificationSettings } from '@nenochat/shared'
import Button from '@/components/ui/form/Button.vue'
import Segmented from '@/components/ui/form/Segmented.vue'
import SettingRow from '@/components/ui/form/SettingRow.vue'
import SettingsCard from '@/components/ui/form/SettingsCard.vue'
import Switch from '@/components/ui/form/Switch.vue'
import { useAuthStore } from '@/stores/auth'
import { useSettingsStatusStore } from '@/stores/settings-status'
import { useSystemNotificationsStore } from '@/stores/system-notifications'
import { hasNativeNotificationBridge, openNotificationSettings } from '@/platform/system-notification'

const auth = useAuthStore()
const notifications = useSystemNotificationsStore()
const settingsStatus = useSettingsStatusStore()

const form = ref<NotificationSettings | null>(null)
/** 失败的那次改动：行内标红并提供重试，成功后清空 */
const failedPatch = ref<Partial<NotificationSettings> | null>(null)
const failedMessage = ref('')
const testHint = ref('')

/** 手机端才有后台保活这一层；桌面客户端进程本来就常驻 */
const isPhone = hasNativeNotificationBridge()
const canRequestPermission = computed(
  () => notifications.permission !== 'granted' && notifications.permission !== 'unsupported',
)
/** 权限被永久拒绝时系统不会再弹框，只能引导用户去设置里手动打开 */
const permissionDenied = computed(() => notifications.permission === 'denied')
const keepAliveHint = computed(() =>
  notifications.keepAlive.running
    ? '后台连接已开启，通知栏会显示常驻提示'
    : '关闭后应用退到后台会被系统挂起，收不到新消息提醒',
)

const levelOptions = [
  { value: 'all', label: '全部消息' },
  { value: 'mentions', label: '仅 @ 提及' },
  { value: 'none', label: '不接收' },
]

const permissionLabel = computed(() => {
  switch (notifications.permission) {
    case 'granted':
      return '已获得系统通知权限'
    case 'denied':
      return '系统通知权限被拒绝，请在系统设置中允许'
    case 'unsupported':
      return '当前环境不支持系统通知，请使用桌面客户端或手机客户端'
    default:
      return '尚未授权系统通知'
  }
})

watch(
  () => auth.notificationSettings,
  (value) => {
    if (value) form.value = { ...value }
  },
  { immediate: true, deep: true },
)

onMounted(async () => {
  if (!auth.notificationSettings) {
    try {
      await auth.loadProfile()
    } catch {
      /* 离线时保持空态 */
    }
  }
  await notifications.refreshPermission()
  await notifications.refreshKeepAlive()
})

let testTimer = 0

/** 某个字段是否落在失败的那次改动里 */
function fieldError(key: keyof NotificationSettings): string {
  return failedPatch.value && key in failedPatch.value ? failedMessage.value : ''
}

function retryPatch(): void {
  const partial = failedPatch.value
  if (partial) void patch(partial)
}

async function patch(partial: Partial<NotificationSettings>): Promise<void> {
  if (!form.value) return
  const previous = { ...form.value }
  form.value = { ...form.value, ...partial }
  failedPatch.value = null
  settingsStatus.begin()
  try {
    const next = await auth.updateNotificationSettings(partial)
    form.value = { ...next }
    settingsStatus.succeed()
  } catch (e) {
    form.value = previous
    const message = errorText(e, '保存失败')
    failedPatch.value = partial
    failedMessage.value = message
    settingsStatus.fail(message, retryPatch)
  }
}

async function enableSystemNotification(): Promise<void> {
  const result = await notifications.requestPermission()
  if (result === 'granted') await patch({ desktopEnabled: true })
}

/** 权限被拒绝后系统弹框不再出现，只能跳系统设置页 */
function openSystemSettings(): void {
  openNotificationSettings()
}

async function setKeepAlive(enabled: boolean): Promise<void> {
  await notifications.toggleKeepAlive(enabled)
}

/** 加入电池优化白名单，否则 Doze 会挂起网络，保活服务也收不到消息 */
function askBatteryWhitelist(): void {
  // 用户从系统页返回时回到前台，状态由 store 的前后台上车逻辑重新读取
  notifications.askIgnoreBatteryOptimizations()
}

async function sendTestNotification(): Promise<void> {
  const delivered = await notifications.sendTest()
  testHint.value = delivered ? '已发送，请查看系统通知' : '发送失败，请检查系统通知权限'
  window.clearTimeout(testTimer)
  testTimer = window.setTimeout(() => {
    testHint.value = ''
  }, 3000)
}

function toggle(key: 'desktopEnabled' | 'soundEnabled' | 'showPreview' | 'dndEnabled', value: boolean): void {
  void patch({ [key]: value } as Partial<NotificationSettings>)
}

function setLevel(key: 'dmLevel' | 'groupLevel', value: NotificationLevel): void {
  void patch({ [key]: value } as Partial<NotificationSettings>)
}

onBeforeUnmount(() => {
  window.clearTimeout(testTimer)
})
</script>

<template>
  <div class="space-y-3">
    <template v-if="form">
      <!-- 系统权限 -->
      <SettingsCard id="system" title="系统通知" :description="permissionLabel" icon="bell">
        <template #actions>
          <Button icon="settings" v-if="permissionDenied" size="sm" @click="openSystemSettings">系统设置</Button>
          <Button icon="bell" v-else-if="canRequestPermission" size="sm" @click="enableSystemNotification">
            去授权
          </Button>
        </template>
        <div class="flex items-center gap-2">
          <Button icon="bell" variant="ghost" size="sm" @click="sendTestNotification">发送测试通知</Button>
          <span v-if="testHint" class="text-[12px] text-muted">{{ testHint }}</span>
        </div>
      </SettingsCard>

      <!-- 后台保活：只有手机端需要，桌面客户端进程本来就常驻 -->
      <SettingsCard
        v-if="isPhone && notifications.keepAlive.supported"
        id="background"
        title="后台保持连接"
        icon="server"
      >
        <SettingRow
          label="退出应用后继续接收"
          :description="keepAliveHint"
          for-id="notify-keepalive"
        >
          <Switch
            id="notify-keepalive"
            :model-value="notifications.keepAlive.running"
            :disabled="notifications.permission !== 'granted'"
            aria-label="后台保持连接"
            @update:model-value="setKeepAlive"
          />
        </SettingRow>

        <SettingRow
          v-if="!notifications.keepAlive.ignoringBatteryOptimizations"
          label="电池优化限制"
          description="系统会挂起后台网络，把 NenoChat 加入白名单才能稳定接收"
        >
          <Button icon="settings" size="sm" @click="askBatteryWhitelist">去设置</Button>
        </SettingRow>
      </SettingsCard>

      <!-- 总开关 -->
      <SettingsCard
        id="alerts"
        title="提醒方式"
        description="设置会同步到所有登录的设备，免打扰离线也生效"
        icon="volume"
      >
        <SettingRow
          label="新消息通知"
          description="私聊、群聊、@ 提及与 AI 消息到达时提醒"
          for-id="notify-desktop"
          :error="fieldError('desktopEnabled')"
          :retry="retryPatch"
        >
          <Switch
            id="notify-desktop"
            :model-value="form.desktopEnabled"
            aria-label="新消息通知"
            @update:model-value="toggle('desktopEnabled', $event)"
          />
        </SettingRow>

        <SettingRow
          label="提示音"
          description="浏览器降级提示时播放短提示音"
          for-id="notify-sound"
          :error="fieldError('soundEnabled')"
          :retry="retryPatch"
        >
          <Switch
            id="notify-sound"
            :model-value="form.soundEnabled"
            aria-label="提示音"
            @update:model-value="toggle('soundEnabled', $event)"
          />
        </SettingRow>

        <SettingRow
          label="显示内容预览"
          description="关闭后通知只显示「你收到一条新消息」"
          for-id="notify-preview"
          :error="fieldError('showPreview')"
          :retry="retryPatch"
        >
          <Switch
            id="notify-preview"
            :model-value="form.showPreview"
            aria-label="显示内容预览"
            @update:model-value="toggle('showPreview', $event)"
          />
        </SettingRow>
      </SettingsCard>

      <!-- 默认级别 -->
      <SettingsCard id="levels" title="默认提醒级别" description="单个会话可以在会话设置里单独覆盖" icon="at">
        <SettingRow
          label="私聊与 AI"
          stacked
          :error="fieldError('dmLevel')"
          :retry="retryPatch"
        >
          <Segmented
            :model-value="form.dmLevel"
            full
            :options="levelOptions"
            aria-label="私聊与 AI 提醒级别"
            @update:model-value="setLevel('dmLevel', $event as NotificationLevel)"
          />
        </SettingRow>

        <SettingRow
          label="群聊"
          stacked
          :error="fieldError('groupLevel')"
          :retry="retryPatch"
        >
          <Segmented
            :model-value="form.groupLevel"
            full
            :options="levelOptions"
            aria-label="群聊提醒级别"
            @update:model-value="setLevel('groupLevel', $event as NotificationLevel)"
          />
        </SettingRow>
      </SettingsCard>

      <!-- 免打扰 -->
      <SettingsCard id="dnd" title="免打扰" icon="moon">
        <SettingRow
          label="免打扰时段"
          description="时段内不弹系统通知，消息仍会在主页正常显示"
          for-id="notify-dnd"
          :error="fieldError('dndEnabled')"
          :retry="retryPatch"
        >
          <Switch
            id="notify-dnd"
            :model-value="form.dndEnabled"
            aria-label="免打扰时段"
            @update:model-value="toggle('dndEnabled', $event)"
          />
        </SettingRow>

        <template v-if="form.dndEnabled">
          <div class="animate-rise-in flex items-center gap-2 pb-2">
            <input
              type="time"
              :value="form.dndStart"
              class="field-shell h-9 flex-1 rounded-lg px-2.5 text-[13px] outline-none"
              @change="patch({ dndStart: ($event.target as HTMLInputElement).value })"
            />
            <span class="text-[12px] text-muted">至</span>
            <input
              type="time"
              :value="form.dndEnd"
              class="field-shell h-9 flex-1 rounded-lg px-2.5 text-[13px] outline-none"
              @change="patch({ dndEnd: ($event.target as HTMLInputElement).value })"
            />
          </div>
          <p
            v-if="fieldError('dndStart') || fieldError('dndEnd')"
            class="animate-rise-in pb-2 text-[12px] text-danger"
          >
            {{ fieldError('dndStart') || fieldError('dndEnd') }}
            <button type="button" class="press font-medium underline underline-offset-2" @click="retryPatch">
              重试
            </button>
          </p>
        </template>

        <p class="pb-3.5 text-[11px] text-muted">时区：{{ form.timezone }}</p>
      </SettingsCard>
    </template>

    <p v-else class="py-2 text-[12px] text-muted">正在读取通知设置…</p>
  </div>
</template>
