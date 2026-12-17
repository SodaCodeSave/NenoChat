<script setup lang="ts">
import ErrorText from '@/components/ui/ErrorText.vue'
import { computed, onMounted, ref } from 'vue'
import type { BackupFile, BackupSummary, CachePolicy, StorageReport } from '@nenochat/shared/storage/types'
import {
  BACKUP_PREFERENCE_KEYS,
  backupFileName,
  buildBackup,
  parseBackup,
  retargetBackup,
  summarizeBackup,
} from '@nenochat/shared/storage/backup'
import { CACHE_AGE_OPTIONS, CACHE_SIZE_OPTIONS } from '@nenochat/shared/storage/cache-policy'
import { buildStorageReport, formatBytes } from '@nenochat/shared/storage/stats'
import Icon from '@/components/ui/Icon.vue'
import type { IconName } from '@/components/ui/icons'
import SettingsCard from '@/components/ui/form/SettingsCard.vue'
import Field from '@/components/ui/form/Field.vue'
import Select from '@/components/ui/form/Select.vue'
import Button from '@/components/ui/form/Button.vue'
import Alert from '@/components/ui/form/Alert.vue'
import ConfirmDialog from '@/components/ui/form/ConfirmDialog.vue'
import TypeToConfirmDialog from '@/components/ui/form/TypeToConfirmDialog.vue'
import { hasLocalDb } from '@/platform/db'
import {
  attachmentCacheStats,
  clearAttachmentCache,
  getCachePolicy,
  initFileCache,
  saveCachePolicy,
} from '@/platform/file-cache'
import { pickBackupFile, saveBackupFile } from '@/platform/backup'
import { clearMessageMirror, collectMirrorUsage, exportMirrorTables, importMirrorTables } from '@/db/dao/storage'
import { conversationApi } from '@/api/endpoints'
import { aiApi } from '@/api/ai'
import { useServersStore } from '@/stores/servers'
import { useConversationsStore } from '@/stores/conversations'
import { useMessagesStore } from '@/stores/messages'
import { CLIENT_VERSION } from '@/version'

const servers = useServersStore()
const conversations = useConversationsStore()
const messages = useMessagesStore()

const loading = ref(true)
const busy = ref<'cache' | 'messages' | 'history' | 'memory' | 'export' | 'pick' | ''>('')
const error = ref<unknown>(null)
const notice = ref<string | null>(null)
const report = ref<StorageReport | null>(null)
const cacheFileCount = ref(0)
const policy = ref<CachePolicy>(getCachePolicy())
const confirmClearMessages = ref(false)
const confirmDeleteHistory = ref(false)
const confirmDeleteMemory = ref(false)
const alsoDeleteLocal = ref(false)

interface PendingImport {
  fileName: string
  backup: BackupFile
  summary: BackupSummary
}
const pendingImport = ref<PendingImport | null>(null)
const importing = ref(false)

const categoryIcons: Record<string, IconName> = {
  messages: 'message',
  images: 'image',
  files: 'folder',
  stickers: 'smile',
  other: 'settings',
}

const exportable = computed(() => hasLocalDb() && Boolean(servers.currentId))

const sizeOptions = computed(() =>
  CACHE_SIZE_OPTIONS.map((bytes) => ({ value: bytes, label: formatBytes(bytes) })),
)
const ageOptions = computed(() =>
  CACHE_AGE_OPTIONS.map((option) => ({ value: option.value, label: option.label })),
)

function formatTime(ts: number): string {
  if (!ts) return '-'
  return new Date(ts).toLocaleString('zh-CN', { hour12: false })
}

function share(bytes: number): number {
  const total = report.value?.totalBytes ?? 0
  if (total <= 0 || bytes <= 0) return 0
  return Math.max(2, Math.min(100, Math.round((bytes / total) * 100)))
}

async function refresh(): Promise<void> {
  loading.value = true
  error.value = null
  try {
    await initFileCache()
    const [mirror, cache] = await Promise.all([collectMirrorUsage(), attachmentCacheStats()])
    report.value = buildStorageReport({
      mirror,
      cache: cache.entries.map((entry) => ({ kind: entry.kind, size: entry.size })),
    })
    cacheFileCount.value = cache.entries.length
  } catch (e) {
    error.value = e instanceof Error ? e : '统计失败'
  } finally {
    loading.value = false
  }
}

async function updatePolicy(patch: Partial<CachePolicy>): Promise<void> {
  policy.value = await saveCachePolicy({ ...policy.value, ...patch })
  await refresh()
}

async function clearCache(): Promise<void> {
  busy.value = 'cache'
  error.value = null
  notice.value = null
  try {
    const result = await clearAttachmentCache()
    notice.value =
      result.removed > 0
        ? `已清理 ${result.removed} 个缓存文件，释放 ${formatBytes(result.freedBytes)}`
        : '附件缓存已经是空的'
    await refresh()
  } catch (e) {
    error.value = e instanceof Error ? e : '清理缓存失败'
  } finally {
    busy.value = ''
  }
}

async function clearMessages(): Promise<void> {
  const serverId = servers.currentId
  if (!serverId) return

  busy.value = 'messages'
  error.value = null
  notice.value = null
  try {
    await clearMessageMirror(serverId)
    notice.value = '已清空本机消息镜像，重新联网后会按服务端记录补齐'
    await refresh()
  } catch (e) {
    error.value = e instanceof Error ? e : '清理消息镜像失败'
  } finally {
    confirmClearMessages.value = false
    busy.value = ''
  }
}

/** 删除服务端全部聊天记录；勾选时连同本机消息镜像一起清掉 */
async function deleteServerHistory(): Promise<void> {
  const serverId = servers.currentId
  if (!serverId) return

  busy.value = 'history'
  error.value = null
  notice.value = null
  try {
    await conversationApi.deleteAllMessages()
    if (alsoDeleteLocal.value && hasLocalDb()) await clearMessageMirror(serverId)
    conversations.reset()
    messages.reset()
    notice.value = alsoDeleteLocal.value ? '已删除服务端聊天记录与本机消息镜像' : '已删除服务端聊天记录'
    confirmDeleteHistory.value = false
    await refresh()
  } catch (e) {
    error.value = e instanceof Error ? e : '删除聊天记录失败'
  } finally {
    busy.value = ''
  }
}

/** 只清空 AI 记忆，聊天记录保留 */
async function deleteAiMemories(): Promise<void> {
  busy.value = 'memory'
  error.value = null
  notice.value = null
  try {
    await aiApi.deleteAllMemories()
    notice.value = '已清空 AI 记忆，模型不会再想起之前的内容'
    confirmDeleteMemory.value = false
  } catch (e) {
    error.value = e instanceof Error ? e : '删除 AI 记忆失败'
  } finally {
    busy.value = ''
  }
}

async function exportBackup(): Promise<void> {
  const server = servers.current
  const serverId = servers.currentId
  if (!server || !serverId) return

  busy.value = 'export'
  error.value = null
  notice.value = null
  try {
    const tables = await exportMirrorTables(serverId)
    const preferences: Record<string, string> = {}
    for (const key of BACKUP_PREFERENCE_KEYS) {
      const value = localStorage.getItem(key)
      if (value !== null) preferences[key] = value
    }

    const backup = buildBackup({
      server: { id: server.id, name: server.name, baseUrl: server.baseUrl },
      tables,
      preferences,
      appVersion: CLIENT_VERSION,
    })
    const result = await saveBackupFile(backupFileName(server.name), JSON.stringify(backup, null, 2))
    if (!result) {
      notice.value = '已取消导出'
      return
    }
    notice.value = `已导出 ${formatBytes(result.bytes)}：${result.path ?? result.fileName}`
  } catch (e) {
    error.value = e instanceof Error ? e : '导出失败'
  } finally {
    busy.value = ''
  }
}

async function chooseImport(): Promise<void> {
  busy.value = 'pick'
  error.value = null
  notice.value = null
  try {
    const picked = await pickBackupFile()
    if (!picked) return
    const parsed = parseBackup(picked.text)
    if (!parsed.ok) {
      pendingImport.value = null
      error.value = parsed.error
      return
    }
    pendingImport.value = {
      fileName: picked.fileName,
      backup: parsed.backup,
      summary: summarizeBackup(parsed.backup),
    }
  } catch (e) {
    error.value = e instanceof Error ? e : '读取备份文件失败'
  } finally {
    busy.value = ''
  }
}

async function confirmImport(): Promise<void> {
  const serverId = servers.currentId
  const pending = pendingImport.value
  if (!serverId || !pending) return

  importing.value = true
  error.value = null
  notice.value = null
  try {
    const backup = retargetBackup(pending.backup, serverId)
    const result = await importMirrorTables(serverId, backup.tables, { replace: true })

    for (const key of BACKUP_PREFERENCE_KEYS) {
      const value = backup.preferences?.[key]
      if (typeof value === 'string') localStorage.setItem(key, value)
    }
    policy.value = getCachePolicy()

    pendingImport.value = null
    notice.value = `已恢复 ${result.rows} 条记录（${result.tables} 张表），重启应用后偏好完全生效`
    await refresh()
  } catch (e) {
    error.value = e instanceof Error ? e : '导入失败'
  } finally {
    importing.value = false
  }
}

onMounted(refresh)
</script>

<template>
  <div class="space-y-3">
    <Alert v-if="error" tone="danger"><ErrorText :error="error" /></Alert>
    <Alert v-else-if="notice" tone="success">{{ notice }}</Alert>

    <SettingsCard id="usage" title="占用总览" icon="gauge">
      <template #actions>
        <Button
          variant="ghost"
          size="sm"
          icon="refresh"
          :loading="loading"
          :disabled="loading"
          @click="refresh"
        >
          重新统计
        </Button>
      </template>

      <div class="rounded-lg bg-surface-2 px-3.5 py-3">
        <p class="text-[12px] text-muted">本机占用</p>
        <p class="mt-0.5 text-[24px] font-semibold leading-tight tracking-tight text-text-strong">
          {{ loading ? '统计中…' : formatBytes(report?.totalBytes ?? 0) }}
        </p>
        <p class="mt-1 text-[12px] text-muted">
          本地镜像 {{ formatBytes(report?.mirrorBytes ?? 0) }}（全部服务器） · 附件缓存
          {{ formatBytes(report?.cacheBytes ?? 0) }}
        </p>
      </div>

      <div class="mt-3 space-y-2.5">
        <div v-for="(category, index) in report?.categories ?? []" :key="category.key" class="stagger-rise" :style="{ '--i': index }">
          <div class="flex items-center gap-2 text-[12px]">
            <Icon :name="categoryIcons[category.key] ?? 'folder'" :size="13" class="text-muted" />
            <span class="min-w-0 flex-1 truncate text-text">{{ category.label }}</span>
            <span class="shrink-0 text-[11px] text-muted">{{ category.items }} 项</span>
            <span class="shrink-0 tabular-nums text-text-strong">{{ formatBytes(category.bytes) }}</span>
          </div>
          <div class="mt-1 h-1.5 overflow-hidden rounded-full bg-surface-2">
            <div
              class="h-full rounded-full bg-accent transition-[width] duration-300"
              :style="{ width: `${share(category.bytes)}%` }"
            />
          </div>
        </div>
      </div>

      <p v-if="!hasLocalDb()" class="mt-3 text-[11px] text-muted">
        浏览器模式没有本地镜像，统计仅包含附件缓存
      </p>
    </SettingsCard>

    <SettingsCard
      id="cache"
      title="附件缓存"
      description="服务端图片与文件优先读本机缓存，超过上限时先清理最久未使用的文件"
      icon="trash"
    >
      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="容量上限">
          <Select
            :model-value="policy.maxBytes"
            :options="sizeOptions"
            @update:model-value="
              (value) => value !== null && updatePolicy({ maxBytes: Number(value) })
            "
          />
        </Field>
        <Field label="闲置过期">
          <Select
            :model-value="policy.maxAgeMs"
            :options="ageOptions"
            @update:model-value="
              (value) => value !== null && updatePolicy({ maxAgeMs: Number(value) })
            "
          />
        </Field>
      </div>

      <div class="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
        <p class="text-[12px] text-muted">已缓存 {{ cacheFileCount }} 个文件</p>
        <Button icon="trash" size="sm" :loading="busy === 'cache'" :disabled="busy !== ''" @click="clearCache">
          {{ busy === 'cache' ? '清理中…' : '清理附件缓存' }}
        </Button>
      </div>
    </SettingsCard>

    <SettingsCard
      id="delete-data"
      title="删除聊天记录与 AI 记忆"
      description="清空服务端聊天记录或 AI 记忆，操作不可撤销"
      icon="minus"
      tone="danger"
    >
      <div class="flex flex-wrap items-center gap-2">
        <Button
          variant="danger-ghost"
          size="sm"
          icon="trash"
          :disabled="busy !== ''"
          @click="alsoDeleteLocal = false; confirmDeleteHistory = true"
        >
          删除聊天记录
        </Button>
        <Button
          variant="danger-ghost"
          size="sm"
          icon="brain"
          :disabled="busy !== ''"
          @click="confirmDeleteMemory = true"
        >
          删除 AI 记忆
        </Button>
      </div>

      <TypeToConfirmDialog
        v-model:open="confirmDeleteHistory"
        title="删除全部聊天记录？"
        description="会删除服务端所有会话的聊天记录，AI 也会忘记这段历史，之后不会再拿这些内容回答问题。此操作不可撤销。"
        confirm-text="删除全部聊天记录"
        :loading="busy === 'history'"
        @confirm="deleteServerHistory"
      >
        <label class="mt-3 flex cursor-pointer items-center gap-2 rounded-lg bg-surface-2 px-3 py-2 text-[12px] text-text">
          <input v-model="alsoDeleteLocal" type="checkbox" class="accent-accent" />
          <span>同时删除本机聊天记录</span>
        </label>
      </TypeToConfirmDialog>

      <TypeToConfirmDialog
        v-model:open="confirmDeleteMemory"
        title="删除全部 AI 记忆？"
        description="AI 会忘掉记住的偏好、事实与近期回忆，聊天记录会保留。忘掉的内容不会找回来，此操作不可撤销。"
        confirm-text="删除全部 AI 记忆"
        :loading="busy === 'memory'"
        @confirm="deleteAiMemories"
      />
    </SettingsCard>

    <SettingsCard
      id="mirror"
      title="本地消息镜像"
      description="清空后当前服务器在本机的聊天记录会被删除，服务端与其它设备不受影响；重新联网会重新同步历史消息"
      icon="copy"
      tone="danger"
    >
      <div class="flex flex-wrap items-center gap-2">
        <Button
          variant="danger-ghost"
          size="sm"
          icon="trash"
          :disabled="!hasLocalDb() || busy === 'messages'"
          @click="confirmClearMessages = true"
        >
          {{ busy === 'messages' ? '清理中…' : '清空消息镜像' }}
        </Button>
      </div>

      <ConfirmDialog
        v-model:open="confirmClearMessages"
        title="清空本机消息镜像？"
        description="只会删除这台设备上的消息记录，服务端与其它设备不受影响。清空后需要联网重新同步。"
        confirm-text="确认清空"
        :loading="busy === 'messages'"
        @confirm="clearMessages"
      />
    </SettingsCard>

    <SettingsCard
      id="export"
      title="导出本机数据"
      description="导出当前服务器在这台设备上的数据镜像与部分本地偏好；这是本机镜像文件，不是完整服务端备份"
      icon="download"
    >
      <div class="mb-3 rounded-lg bg-surface-2 px-3.5 py-3 text-[12px] leading-relaxed text-muted">
        <p class="font-medium text-text-strong">此文件包含</p>
        <p class="mt-1">当前服务器本机镜像中的用户、会话、成员、消息、已读位置、联系人、动态与评论、表情包、AI 服务商与角色、AI 记忆摘要与事实、通知、应用设置、草稿；以及主题、强调色和附件缓存策略。</p>
        <p class="mt-2 font-medium text-text-strong">此文件不包含</p>
        <p class="mt-1">附件缓存文件本身、服务端完整数据库或服务端独有数据、同步游标与全文索引。它不能单独恢复完整服务端，也不能恢复这些未导出的项目。</p>
      </div>
      <Button
        variant="primary"
        size="sm"
        icon="copy"
        :loading="busy === 'export'"
        :disabled="!exportable || busy !== ''"
        @click="exportBackup"
      >
        {{ busy === 'export' ? '导出中…' : '导出本机数据文件' }}
      </Button>
    </SettingsCard>

    <SettingsCard
      id="import"
      title="导入本机数据"
      description="导入会覆盖当前服务器本机镜像中，文件包含的同名表数据；建议先导出当前本机数据"
      icon="upload"
    >
      <Button
        size="sm"
        icon="restore"
        :loading="busy === 'pick'"
        :disabled="!hasLocalDb() || busy !== '' || importing"
        @click="chooseImport"
      >
        {{ busy === 'pick' ? '读取中…' : '选择本机数据文件' }}
      </Button>

      <div
        v-if="pendingImport"
        class="mt-3 rounded-lg border border-line bg-surface-2 px-3 py-2.5 text-[12px] leading-relaxed"
      >
        <p class="truncate text-[12px] font-medium text-text-strong">{{ pendingImport.fileName }}</p>
        <p class="mt-0.5 text-muted">
          来自 {{ pendingImport.backup.server.name }} · 导出于
          {{ formatTime(pendingImport.backup.exportedAt) }}
        </p>
        <p class="mt-1 text-muted">
          消息 {{ pendingImport.summary.messages }} · 会话
          {{ pendingImport.summary.conversations }} · 成员 {{ pendingImport.summary.members }} · 用户
          {{ pendingImport.summary.users }} · 共 {{ pendingImport.summary.totalRows }} 条
        </p>
      </div>

      <ConfirmDialog
        :open="Boolean(pendingImport)"
        title="导入这份本机数据？"
        description="当前服务器本机镜像中，文件包含的同名表会被覆盖；服务端数据不会因此恢复。此操作不可撤销。"
        confirm-text="确认导入"
        :loading="importing"
        @update:open="(value) => !value && (pendingImport = null)"
        @confirm="confirmImport"
      >
        <div v-if="pendingImport" class="rounded-lg bg-surface-2 px-3 py-2 text-[12px] text-muted">
          将恢复 {{ pendingImport.summary.totalRows }} 条记录，来自
          {{ pendingImport.backup.server.name }}
        </div>
      </ConfirmDialog>
    </SettingsCard>
  </div>
</template>
