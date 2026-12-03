import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { findEnabledConnector, mimoAsrEnabled, type Connector } from '@nenochat/shared'
import { connectorApi } from '@/api/connectors'

/**
 * 连接器列表缓存。
 * 聊天页靠它判断语音识别是否可用，设置页改完连接器后刷新同一份数据。
 */
export const useConnectorsStore = defineStore('connectors', () => {
  const items = ref<Connector[]>([])
  const loaded = ref(false)
  const loading = ref(false)
  const error = ref<string | null>(null)

  /** 已启用的 MiMo 连接器；语音识别开关关掉后 asrConnector 为 null */
  const mimoConnector = computed(() => findEnabledConnector(items.value, 'mimo'))
  const asrConnector = computed(() => {
    const connector = mimoConnector.value
    return connector && mimoAsrEnabled(connector.config) ? connector : null
  })
  const asrReady = computed(() => asrConnector.value !== null)

  async function load(force = false): Promise<void> {
    if (loading.value) return
    if (loaded.value && !force) return
    loading.value = true
    error.value = null
    try {
      const result = await connectorApi.list()
      items.value = result.connectors
      loaded.value = true
    } catch (e) {
      error.value = e instanceof Error ? e.message : '读取连接器失败'
    } finally {
      loading.value = false
    }
  }

  /** 设置页保存/测试后同步单条记录，避免整表重拉 */
  function replace(next: Connector): void {
    const index = items.value.findIndex((item) => item.id === next.id)
    if (index >= 0) items.value[index] = next
    else items.value = [...items.value, next]
  }

  function remove(id: string): void {
    items.value = items.value.filter((item) => item.id !== id)
  }

  /** 登出或切换账号时清空，下次进页面重新拉 */
  function reset(): void {
    items.value = []
    loaded.value = false
    error.value = null
  }

  return {
    items,
    loaded,
    loading,
    error,
    mimoConnector,
    asrConnector,
    asrReady,
    load,
    replace,
    remove,
    reset,
  }
})
