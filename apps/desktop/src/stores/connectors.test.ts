import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { Connector, ConnectorConfig, ConnectorType } from '@nenochat/shared'

const { listMock } = vi.hoisted(() => ({ listMock: vi.fn() }))

vi.mock('@/api/connectors', () => ({
  connectorApi: { list: listMock },
}))

const { useConnectorsStore } = await import('@/stores/connectors')

function makeConnector(
  id: string,
  type: ConnectorType,
  enabled = true,
  config: ConnectorConfig = {},
): Connector {
  return {
    id,
    ownerId: 'u1',
    type,
    name: id,
    enabled,
    config,
    secretMasked: { apiKey: 'sk-***', cookie: null },
    createdAt: 1,
    updatedAt: 1,
  }
}

beforeEach(() => {
  setActivePinia(createPinia())
  listMock.mockReset()
})

describe('连接器 store', () => {
  it('没有 MiMo 连接器时 asrReady 为 false', async () => {
    listMock.mockResolvedValue({ connectors: [makeConnector('weather', 'heweather')] })
    const store = useConnectorsStore()
    await store.load()
    expect(store.asrReady).toBe(false)
    expect(store.asrConnector).toBeNull()
  })

  it('启用 MiMo 连接器且识别开关默认开启时 asrReady 为 true', async () => {
    listMock.mockResolvedValue({ connectors: [makeConnector('mimo', 'mimo')] })
    const store = useConnectorsStore()
    await store.load()
    expect(store.asrReady).toBe(true)
    expect(store.asrConnector?.id).toBe('mimo')
    expect(store.mimoConnector?.id).toBe('mimo')
  })

  it('关掉语音识别后连接器仍存在，但语音按钮隐藏', async () => {
    listMock.mockResolvedValue({
      connectors: [makeConnector('mimo', 'mimo', true, { asrEnabled: false })],
    })
    const store = useConnectorsStore()
    await store.load()
    expect(store.mimoConnector?.id).toBe('mimo')
    expect(store.asrReady).toBe(false)
  })

  it('停用的 MiMo 连接器不算可用', async () => {
    listMock.mockResolvedValue({ connectors: [makeConnector('mimo', 'mimo', false)] })
    const store = useConnectorsStore()
    await store.load()
    expect(store.asrReady).toBe(false)
  })

  it('load 默认只请求一次，force 才重新拉取', async () => {
    listMock.mockResolvedValue({ connectors: [] })
    const store = useConnectorsStore()
    await store.load()
    await store.load()
    expect(listMock).toHaveBeenCalledTimes(1)
    await store.load(true)
    expect(listMock).toHaveBeenCalledTimes(2)
  })

  it('replace 与 remove 就地更新列表，reset 清空缓存', async () => {
    listMock.mockResolvedValue({
      connectors: [makeConnector('mimo', 'mimo', true, { asrEnabled: false })],
    })
    const store = useConnectorsStore()
    await store.load()
    expect(store.asrReady).toBe(false)

    store.replace(makeConnector('mimo', 'mimo', true, { asrEnabled: true }))
    expect(store.asrReady).toBe(true)

    store.remove('mimo')
    expect(store.asrReady).toBe(false)

    store.reset()
    expect(store.loaded).toBe(false)
    expect(store.items).toHaveLength(0)
  })

  it('读取失败时记录错误，不影响已有列表', async () => {
    listMock.mockRejectedValue(new Error('网络异常'))
    const store = useConnectorsStore()
    await store.load()
    expect(store.error).toBe('网络异常')
    expect(store.loaded).toBe(false)
  })
})
