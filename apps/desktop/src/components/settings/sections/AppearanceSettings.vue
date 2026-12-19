<script setup lang="ts">
import ErrorText from '@/components/ui/ErrorText.vue'
import { computed, ref, watch } from 'vue'
import { errorText } from '@/api/error-display'
import { ThemeMode } from '@nenochat/shared'
import SettingsBlock from '@/components/ui/form/SettingsBlock.vue'
import SettingsCard from '@/components/ui/form/SettingsCard.vue'
import SettingRow from '@/components/ui/form/SettingRow.vue'
import Segmented from '@/components/ui/form/Segmented.vue'
import SettingOptionPreview from '@/components/ui/form/SettingOptionPreview.vue'
import Switch from '@/components/ui/form/Switch.vue'
import TextInput from '@/components/ui/form/TextInput.vue'
import {
  useUiStore,
  type AvatarPosition,
  type ChatColWidth,
  type ChatFontScale,
  type ConversationActiveStyle,
  type FontPreset,
  type IconMotionAmount,
  type IconMotionDuration,
  type InputStyle,
  type LinkDisplay,
  type MessageDisplayKey,
  type MessageStyle,
  type ThinkingAnimationStyle,
  type TimeFormat,
} from '@/stores/ui'
import { uploadFile } from '@/api/files'
import { settingsApi } from '@/api/endpoints'
import { resolveFileUrl } from '@/api/http'
import { extractDominantColor } from '@/platform/bg-accent'
import { useSettingsStatusStore } from '@/stores/settings-status'
import StartupTargetSettings from '@/components/settings/StartupTargetSettings.vue'

const ui = useUiStore()
const settingsStatus = useSettingsStatusStore()

const accents = [
  { key: 'blue', label: '经典蓝', color: '#2f6bff' },
  { key: 'violet', label: '星河紫', color: '#7c5cff' },
  { key: 'green', label: '松石绿', color: '#16a34a' },
  { key: 'orange', label: '落日橙', color: '#ea7317' },
  { key: 'pink', label: '莓果粉', color: '#db2f85' },
  { key: 'teal', label: '青碧', color: '#0d9488' },
  { key: 'crimson', label: '朱砂', color: '#d92d20' },
  { key: 'amber', label: '琥珀', color: '#c2740a' },
  { key: 'slate', label: '石墨蓝', color: '#52637a' },
  { key: 'indigo', label: '靛蓝', color: '#4f46e5' },
  { key: 'lime', label: '青柠', color: '#65a30d' },
  { key: 'claude', label: 'Claude', color: '#d97757' },
  // 自定义档色板显示用户输入的 HEX
  { key: 'manual', label: '自定义', color: '#2f6bff' },
  // 反色预设的色板随深浅模式取当前文字色：浅色显示黑圆点，深色显示白圆点
  { key: 'mono', label: '反色', color: 'var(--accent)' },
]

/** 自定义色输入框的临时文本：没输完的 HEX 先留在框里，不打断键入 */
const hexDraft = ref(ui.accentManual)
watch(
  () => ui.accentManual,
  (next) => {
    hexDraft.value = next
  },
)
function onHexInput(next: string): void {
  hexDraft.value = next
  ui.setAccentManual(next)
}

const themeOptions = [
  { value: ThemeMode.Light, label: '浅色', icon: 'sun' as const },
  { value: ThemeMode.Dark, label: '深色', icon: 'moon' as const },
  { value: ThemeMode.System, label: '跟随系统', icon: 'settings' as const },
]

/**
 * 快捷键总览：这里的每一条都对应真实实现，别写「将来会有」的键。
 * 发送/换行跟着「发送方式」变，避免设置改了这里还写着旧键。
 */
const shortcuts = computed(() => {
  const mod = 'Ctrl / ⌘'
  const sendOnEnter = ui.sendKey === 'enter'
  return [
    { label: '全局搜索', keys: [mod, 'K'] },
    { label: '当前会话内搜索', keys: [mod, 'F'] },
    { label: '上一条 / 下一条会话', keys: ['Alt', '↑ / ↓'] },
    { label: '发送消息', keys: sendOnEnter ? ['Enter'] : [mod, 'Enter'] },
    { label: '换行', keys: sendOnEnter ? ['Shift', 'Enter'] : ['Enter'] },
    { label: '取消回复 / 编辑，或关闭弹层', keys: ['Esc'] },
    { label: '图片预览左右翻页', keys: ['← / →'] },
  ]
})

const messageDisplayItems: Array<{
  key: MessageDisplayKey
  label: string
  description: string
}> = [
  { key: 'otherBubble', label: '对方气泡', description: '关闭后对方消息不套气泡底色，直接平铺显示' },
  { key: 'ownBubble', label: '我方气泡', description: '关闭后我方消息不套主题色气泡，直接平铺显示' },
  { key: 'otherAvatar', label: '对方头像', description: '关闭后对方消息不显示头像，也不再保留头像列占位' },
  { key: 'ownAvatar', label: '我方头像', description: '关闭后我方消息不显示头像，也不再保留头像列占位' },
  { key: 'otherId', label: '对方 ID 显示', description: '关闭后隐藏对方消息的昵称、时间、置顶与已编辑标记' },
  { key: 'ownId', label: '我方 ID 显示', description: '关闭后隐藏我方消息的昵称、时间、「我」标、置顶与已编辑标记' },
]

const input = ref<HTMLInputElement | null>(null)
const uploading = ref(false)
const progress = ref(0)
const error = ref<unknown>(null)
/** 刚选好文件还没传完时先本地预览，传完换回服务端地址 */
const localPreview = ref<string | null>(null)

const bgPreviewUrl = computed(() => localPreview.value ?? resolveFileUrl(ui.chatBgUrl))
const bgLabel = computed(() => (uploading.value ? `上传中 ${progress.value}%` : '上传背景'))

function pick(): void {
  if (uploading.value) return
  input.value?.click()
}

async function onChange(event: Event): Promise<void> {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0]
  // 允许再次选同一个文件
  target.value = ''
  if (!file) return

  if (!file.type.startsWith('image/')) {
    error.value = '请选择图片文件'
    return
  }
  if (file.size > 10 * 1024 * 1024) {
    error.value = '图片不能超过 10MB'
    return
  }

  error.value = null
  uploading.value = true
  progress.value = 0
  settingsStatus.begin()
  // 单独跟踪对象 URL：成功路径上预览已切回服务端地址，finally 里也要能 revoke
  const localObjectUrl = URL.createObjectURL(file)
  localPreview.value = localObjectUrl

  try {
    const attachment = await uploadFile(file, {
      kind: 'background',
      onProgress: (percent) => {
        progress.value = percent
      },
    })
    // 主色只在上传设备提取一次，随 user_settings 同步，其它设备启动即用
    const accent = await extractDominantColor(file)
    const { settings } = await settingsApi.update({ chatBgUrl: attachment.url, chatBgAccent: accent })
    ui.setChatBackground(settings.chatBgUrl, settings.chatBgAccent)
    settingsStatus.succeed()
  } catch (e) {
    const message = errorText(e, '上传失败')
    error.value = message
    settingsStatus.fail(message)
  } finally {
    URL.revokeObjectURL(localObjectUrl)
    localPreview.value = null
    uploading.value = false
  }
}

async function removeBackground(): Promise<void> {
  if (uploading.value) return
  error.value = null
  settingsStatus.begin()
  try {
    await settingsApi.update({ chatBgUrl: null, chatBgAccent: null })
    ui.setChatBackground(null, null)
    settingsStatus.succeed()
  } catch (e) {
    const message = errorText(e, '移除失败')
    error.value = message
    settingsStatus.fail(message)
  }
}
</script>

<template>
  <div class="space-y-3">
    <SettingsBlock title="通用" />
    <StartupTargetSettings />

    <SettingsBlock title="外观" />
    <SettingsCard id="theme" title="主题" description="切换后立即生效，无需保存" icon="sun">
      <SettingRow label="外观模式" description="跟随系统时，随操作系统的深浅色自动切换" stacked>
        <Segmented
          :model-value="ui.theme"
          :options="themeOptions"
          full
          aria-label="外观模式"
          @update:model-value="ui.setTheme($event as ThemeMode)"
        >
          <template #preview="{ option }">
            <SettingOptionPreview kind="theme" :value="String(option.value)" />
          </template>
        </Segmented>
      </SettingRow>

      <SettingRow
        label="主题色"
        description="按钮、链接与选中态会使用这个颜色；选「自定义」可手动输入 HEX，开启「主题色随背景」后则改用从背景提取的颜色"
        stacked
      >
        <div class="grid grid-cols-4 gap-2 sm:grid-cols-7">
          <button
            v-for="accent in accents"
            :key="accent.key"
            type="button"
            class="press relative flex flex-col items-center gap-1 rounded-lg border p-1 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-accent/25"
            :class="ui.accent === accent.key ? 'border-accent bg-accent-soft/40' : 'border-line hover:bg-surface-3'"
            :title="accent.label"
            :aria-label="accent.label"
            :aria-pressed="ui.accent === accent.key"
            @click="ui.setAccent(accent.key)"
          >
            <SettingOptionPreview
              kind="accent"
              :value="accent.key"
              :color="
                accent.key === 'mono'
                  ? 'var(--text-strong)'
                  : accent.key === 'manual'
                    ? ui.accentManual
                    : accent.color
              "
            />
            <span
              class="w-full truncate text-center text-[11px]"
              :class="ui.accent === accent.key ? 'font-medium text-accent' : 'text-muted'"
            >
              {{ accent.label }}
            </span>
            <span
              v-if="ui.accent === accent.key"
              class="animate-rise-in absolute right-0.5 top-0.5 grid h-3 w-3 place-items-center rounded-full bg-accent text-accent-text"
            >
              <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round">
                <path d="M4 12.5 9 17.5 20 6.5" />
              </svg>
            </span>
          </button>
        </div>
        <div v-if="ui.accent === 'manual'" class="flex flex-wrap items-center gap-2 pt-1">
          <input
            type="color"
            :value="ui.accentManual"
            aria-label="自定义主题色取色器"
            class="h-9 w-10 cursor-pointer rounded-md border border-line bg-transparent p-0.5"
            @input="ui.setAccentManual(($event.target as HTMLInputElement).value)"
          />
          <div class="w-28">
            <TextInput
              :model-value="hexDraft"
              size="sm"
              mono
              aria-label="自定义主题色色值"
              placeholder="#2f6bff"
              @update:model-value="onHexInput"
            />
          </div>
          <span class="text-[11px] text-muted">输入 HEX 色值，主色、气泡与浅色背景一起变</span>
        </div>
      </SettingRow>

      <SettingRow
        label="会话选中样式"
        description="会话列表中当前会话的高亮方式，切换后立即生效"
        stacked
      >
        <Segmented
          :model-value="ui.conversationActiveStyle"
          full
          :options="[
            { value: 'mask', label: '灰底遮罩' },
            { value: 'accent', label: '主题色' },
          ]"
          aria-label="会话选中样式"
          @update:model-value="ui.setConversationActiveStyle($event as ConversationActiveStyle)"
        >
          <template #preview="{ option }">
            <SettingOptionPreview kind="conversationActive" :value="String(option.value)" />
          </template>
        </Segmented>
      </SettingRow>
    </SettingsCard>

    <SettingsCard
      id="font"
      title="字体"
      description="预设全部走系统字体，代码、版本号与快捷键始终等宽"
      icon="textAa"
    >
      <SettingRow
        label="界面字体"
        description="自定义填 font-family 列表，靠前的字体缺失会自动往后落"
        stacked
      >
        <Segmented
          :model-value="ui.fontPreset"
          full
          :options="[
            { value: 'sans', label: '无衬线' },
            { value: 'serif', label: '衬线' },
            { value: 'kai', label: '楷体' },
            { value: 'custom', label: '自定义' },
          ]"
          aria-label="界面字体"
          @update:model-value="ui.setFontPreset($event as FontPreset)"
        >
          <template #preview="{ option }">
            <SettingOptionPreview kind="font" :value="String(option.value)" />
          </template>
        </Segmented>
        <div v-if="ui.fontPreset === 'custom'" class="mt-2">
          <TextInput
            size="sm"
            mono
            placeholder="Georgia, 'Noto Serif SC', serif"
            aria-label="自定义字体"
            :model-value="ui.fontCustom"
            @update:model-value="ui.setFontCustom"
          />
        </div>
      </SettingRow>
    </SettingsCard>

    <SettingsCard
      id="reading"
      title="阅读与时间"
      description="消息正文字号、聊天列宽与时间显示，切换后立即生效"
      icon="clock"
    >
      <SettingRow
        label="消息字号"
        description="只缩放消息正文，侧栏与按钮字号保持不变；字号随账号同步到其它设备"
        stacked
      >
        <Segmented
          :model-value="String(ui.fontScale)"
          full
          :options="[
            { value: '0.9', label: '小' },
            { value: '1', label: '标准' },
            { value: '1.12', label: '大' },
            { value: '1.25', label: '特大' },
          ]"
          aria-label="消息字号"
          @update:model-value="ui.setFontScale(Number($event) as ChatFontScale)"
        />
      </SettingRow>

      <SettingRow
        label="界面密度"
        description="紧凑档收窄消息之间的间隔与会话列表的行高，一屏能多看几条；随账号同步"
        stacked
      >
        <Segmented
          :model-value="ui.density"
          full
          :options="[
            { value: 'cozy', label: '舒适' },
            { value: 'compact', label: '紧凑' },
          ]"
          aria-label="界面密度"
          @update:model-value="ui.setDensity($event as 'cozy' | 'compact')"
        />
      </SettingRow>

      <SettingRow
        label="聊天列宽"
        description="宽屏下消息与输入框的最大宽度：窄档适合长文逐行读，宽档适合表格与代码"
        stacked
      >
        <Segmented
          :model-value="ui.chatColWidth"
          full
          :options="[
            { value: 'narrow', label: '窄' },
            { value: 'normal', label: '标准' },
            { value: 'wide', label: '宽' },
          ]"
          aria-label="聊天列宽"
          @update:model-value="ui.setChatColWidth($event as ChatColWidth)"
        />
      </SettingRow>

      <SettingRow
        label="时间格式"
        description="会话列表与消息时间戳的显示方式，仅影响本机"
        stacked
      >
        <Segmented
          :model-value="ui.timeFormat"
          full
          :options="[
            { value: '24h', label: '24 小时制（14:05）' },
            { value: '12h', label: '12 小时制（下午 2:05）' },
          ]"
          aria-label="时间格式"
          @update:model-value="ui.setTimeFormat($event as TimeFormat)"
        />
      </SettingRow>
    </SettingsCard>

    <SettingsCard
      id="sidebar"
      title="侧边栏"
      description="桌面端左侧导航栏与手机端底部标签栏的显示方式，切换后立即生效"
      icon="panelRight"
    >
      <SettingRow label="显示菜单文字" description="关闭后只保留图标，桌面侧栏同时收窄">
        <SettingOptionPreview kind="navLabels" :value="ui.showNavLabels" />
        <Switch
          :model-value="ui.showNavLabels"
          aria-label="显示菜单文字"
          @update:model-value="ui.setShowNavLabels"
        />
      </SettingRow>

      <SettingRow label="显示通讯录" description="关闭后桌面侧栏与手机底栏都不再显示通讯录入口">
        <Switch
          :model-value="ui.isNavVisible('contacts')"
          aria-label="显示通讯录"
          @update:model-value="ui.setNavVisible('contacts', $event)"
        />
      </SettingRow>

      <SettingRow label="显示动态" description="关闭后桌面侧栏与手机底栏都不再显示动态入口">
        <Switch
          :model-value="ui.isNavVisible('moments')"
          aria-label="显示动态"
          @update:model-value="ui.setNavVisible('moments', $event)"
        />
      </SettingRow>

      <SettingRow v-if="!ui.isMobile" label="头像位置" description="头像放底部后，点击显示账号信息小窗" stacked>
        <Segmented
          :model-value="ui.avatarPosition"
          full
          :options="[
            { value: 'top', label: '上方' },
            { value: 'bottom', label: '下方' },
          ]"
          aria-label="头像位置"
          @update:model-value="ui.setAvatarPosition($event as AvatarPosition)"
        >
          <template #preview="{ option }">
            <SettingOptionPreview kind="avatarPosition" :value="String(option.value)" />
          </template>
        </Segmented>
      </SettingRow>
    </SettingsCard>

    <SettingsBlock title="聊天界面" />
    <SettingsCard id="background" title="聊天背景" description="背景只在聊天消息区显示，仅自己可见" icon="palette">
      <SettingRow label="背景图片" description="支持 PNG / JPEG / WEBP / GIF，最大 10MB" stacked>
        <div class="flex items-center gap-3">
          <div class="h-16 w-24 shrink-0 overflow-hidden rounded-lg border border-line bg-surface-2">
            <img
              v-if="bgPreviewUrl"
              :src="bgPreviewUrl"
              class="h-full w-full object-cover"
              alt="聊天背景预览"
            />
            <div v-else class="grid h-full place-items-center text-[11px] text-muted">未设置</div>
          </div>
          <div class="min-w-0 space-y-1.5">
            <div class="flex flex-wrap gap-2">
              <button
                type="button"
                class="rounded-lg border border-line px-2.5 py-1 text-[12px] text-text hover:bg-surface-3 disabled:opacity-50"
                :disabled="uploading"
                @click="pick"
              >
                {{ bgLabel }}
              </button>
              <button
                v-if="ui.chatBgUrl"
                type="button"
                class="rounded-lg border border-line px-2.5 py-1 text-[12px] text-danger hover:bg-danger/10 disabled:opacity-50"
                :disabled="uploading"
                @click="removeBackground"
              >
                移除
              </button>
            </div>
            <p v-if="error" class="text-[12px] text-danger"><ErrorText :error="error" /></p>
          </div>
        </div>
      </SettingRow>

      <SettingRow
        label="主题色随背景"
        description="开启后自动从背景图提取主题色；关闭则使用上面手动选择的主题色"
      >
        <Switch
          :model-value="ui.accentFollowBg"
          aria-label="主题色随背景"
          @update:model-value="ui.setAccentFollowBg"
        />
      </SettingRow>
    </SettingsCard>

    <SettingsCard id="input" title="聊天与输入" icon="comment">
      <SettingRow label="消息样式" description="切换消息的排版风格，立即生效" stacked>
        <Segmented
          :model-value="ui.messageStyle"
          full
          :options="[
            { value: 'discord', label: '扁平流式' },
            { value: 'qq', label: 'QQ 气泡' },
          ]"
          aria-label="消息样式"
          @update:model-value="ui.setMessageStyle($event as MessageStyle)"
        >
          <template #preview="{ option }">
            <SettingOptionPreview kind="messageStyle" :value="String(option.value)" />
          </template>
        </Segmented>
      </SettingRow>

      <template v-if="ui.messageStyle === 'qq'">
        <SettingRow
          v-for="item in messageDisplayItems"
          :key="item.key"
          :label="item.label"
          :description="item.description"
        >
          <Switch
            :model-value="ui.messageDisplay[item.key]"
            :aria-label="item.label"
            @update:model-value="ui.setMessageDisplay(item.key, $event)"
          />
        </SettingRow>
      </template>

      <SettingRow
        label="输入样式"
        description="胶囊样式把附件与表情收进加号，空输入时发送按钮变为语音按钮"
        stacked
      >
        <Segmented
          :model-value="ui.inputStyle"
          full
          :options="[
            { value: 'classic', label: '经典' },
            { value: 'capsule', label: '胶囊' },
          ]"
          aria-label="输入样式"
          @update:model-value="ui.setInputStyle($event as InputStyle)"
        >
          <template #preview="{ option }">
            <SettingOptionPreview kind="inputStyle" :value="String(option.value)" />
          </template>
        </Segmented>
      </SettingRow>

      <SettingRow label="链接展示" description="聊天里的网页与 B 站视频链接的显示方式" stacked>
        <Segmented
          :model-value="ui.linkDisplay"
          full
          :options="[
            { value: 'card', label: '信息卡片' },
            { value: 'logo', label: 'LOGO + 标题' },
          ]"
          aria-label="链接展示"
          @update:model-value="ui.setLinkDisplay($event as LinkDisplay)"
        >
          <template #preview="{ option }">
            <SettingOptionPreview kind="linkDisplay" :value="String(option.value)" />
          </template>
        </Segmented>
      </SettingRow>

      <SettingRow label="连接器提示" description="AI 回复里显示“已联网搜索”“已阅读网页”等资料来源小字">
        <Switch
          :model-value="ui.showConnectorHints"
          aria-label="连接器提示"
          @update:model-value="ui.setShowConnectorHints"
        />
      </SettingRow>

      <SettingRow label="AI 标识" description="在会话列表、聊天标题、朋友圈与成员列表中显示 AI 角标">
        <Switch
          :model-value="ui.showAiBadge"
          aria-label="AI 标识"
          @update:model-value="ui.setShowAiBadge"
        />
      </SettingRow>

      <SettingRow label="AI 消息 Markdown" description="将 AI 回复中的标题、列表、代码块等按 Markdown 排版；关闭后按纯文本显示">
        <Switch
          :model-value="ui.aiMarkdown"
          aria-label="AI 消息 Markdown"
          @update:model-value="ui.setAiMarkdown"
        />
      </SettingRow>

      <SettingRow label="发送方式" description="选择按下哪个快捷键时发送消息" stacked>
        <Segmented
          :model-value="ui.sendKey"
          full
          :options="[
            { value: 'enter', label: 'Enter 发送' },
            { value: 'ctrl+enter', label: 'Ctrl + Enter 发送' },
          ]"
          aria-label="发送方式"
          @update:model-value="ui.setSendKey($event as 'enter' | 'ctrl+enter')"
        />
      </SettingRow>
    </SettingsCard>

    <SettingsCard id="shortcuts" title="键盘快捷键" description="常用操作不用记；发送键可在上面「聊天与输入」里改" icon="command">
      <div>
        <div
          v-for="item in shortcuts"
          :key="item.label"
          class="flex items-center justify-between gap-3 border-t border-line py-2.5 first:border-t-0 first:pt-0 last:pb-0"
        >
          <span class="min-w-0 text-[13px] text-text">{{ item.label }}</span>
          <span class="flex shrink-0 items-center gap-1">
            <kbd
              v-for="key in item.keys"
              :key="key"
              class="rounded border border-line bg-surface-2 px-1.5 py-0.5 font-mono text-[11px] text-muted"
            >
              {{ key }}
            </kbd>
          </span>
        </div>
      </div>
    </SettingsCard>

    <SettingsCard id="motion" title="动效" icon="sparkles">
      <SettingRow label="AI 思考动画" description="开启后 AI 思考时显示动画；关闭则出字前不显示任何占位">
        <Switch
          :model-value="ui.showThinkingAnimation"
          aria-label="AI 思考动画"
          @update:model-value="ui.setShowThinkingAnimation"
        />
      </SettingRow>

      <SettingRow label="动画样式" description="选择 AI 思考时的动画样式，切换后立即生效" stacked>
        <Segmented
          :model-value="ui.thinkingAnimationStyle"
          full
          :options="[
            { value: 'wave', label: '波浪条' },
            { value: 'dots', label: '脉冲圆点' },
            { value: 'particles', label: '粒子汇聚' },
            { value: 'matrix', label: '矩阵扫描' },
          ]"
          aria-label="动画样式"
          @update:model-value="ui.setThinkingAnimationStyle($event as ThinkingAnimationStyle)"
        >
          <template #preview="{ option }">
            <SettingOptionPreview kind="thinkingAnimation" :value="String(option.value)" />
          </template>
        </Segmented>
      </SettingRow>

      <SettingRow label="图标动效幅度" description="按钮内图标悬浮回弹的幅度，切换后立即生效" stacked>
        <Segmented
          :model-value="ui.iconMotionAmount"
          full
          :options="[
            { value: 'subtle', label: '克制' },
            { value: 'normal', label: '标准' },
            { value: 'bold', label: '大胆' },
          ]"
          aria-label="图标动效幅度"
          @update:model-value="ui.setIconMotionAmount($event as IconMotionAmount)"
        />
      </SettingRow>

      <SettingRow label="图标动效时间" description="一次回弹的时长，切换后立即生效" stacked>
        <Segmented
          :model-value="ui.iconMotionDuration"
          full
          :options="[
            { value: 'fast', label: '快' },
            { value: 'normal', label: '标准' },
            { value: 'slow', label: '慢' },
          ]"
          aria-label="图标动效时间"
          @update:model-value="ui.setIconMotionDuration($event as IconMotionDuration)"
        />
      </SettingRow>

      <SettingRow label="减少动效" description="关闭过渡与动画，适合容易眩晕或低性能设备">
        <Switch
          :model-value="ui.reduceMotion"
          aria-label="减少动效"
          @update:model-value="ui.setReduceMotion"
        />
      </SettingRow>
    </SettingsCard>

    <input ref="input" type="file" accept="image/*" class="hidden" @change="onChange" />
  </div>
</template>
