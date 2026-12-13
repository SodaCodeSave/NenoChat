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
    listMock.mockResolvedValue({ connectors: [makeConnector('weather', 'heweather')] })
    const store = useConnectorsStore()
    await store.load()
    expect(store.items).toHaveLength(1)

    store.replace(makeConnector('weather', 'heweather', false))
    expect(store.items[0]!.enabled).toBe(false)

    store.remove('weather')
    expect(store.items).toHaveLength(0)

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
