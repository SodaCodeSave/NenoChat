import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
  me: vi.fn(),
  getSecret: vi.fn(),
  setSecret: vi.fn(),
  deleteSecret: vi.fn(),
  hasLocalDb: vi.fn(() => true),
  rememberUser: vi.fn(async () => undefined),
}))

vi.mock('@/api/http', () => {
  class ApiError extends Error {
    readonly code: string
    readonly status: number
    constructor(code: string, message: string, status: number) {
      super(message)
      this.name = 'ApiError'
      this.code = code
      this.status = status
    }
  }
  return {
    ApiError,
    configureHttp: vi.fn(),
    setAccessToken: vi.fn(),
    getBaseUrl: () => 'http://127.0.0.1:8787',
    resolveFileUrl: (url: string | null) => url,
    http: {},
  }
})

vi.mock('@/api/endpoints', () => ({
  authApi: {
    refresh: mocks.refresh,
    login: mocks.login,
    logout: mocks.logout,
    me: mocks.me,
  },
  notificationSettingsApi: { update: vi.fn() },
  pairingApi: { pair: vi.fn() },
}))

vi.mock('@/platform/secure-store', () => ({
  getSecret: mocks.getSecret,
  setSecret: mocks.setSecret,
  deleteSecret: mocks.deleteSecret,
}))

vi.mock('@/platform/device', () => ({
  deviceId: () => 'dev-1',
  deviceName: () => '测试机',
  platformName: () => 'win32',
}))

vi.mock('@/platform/db', () => ({ hasLocalDb: mocks.hasLocalDb }))
vi.mock('@/platform/local-server', () => ({ localServerInfo: async () => null }))
vi.mock('@/platform/local-network', () => ({ ensureLocalNetworkAccess: async () => undefined }))
vi.mock('@/version', () => ({ CLIENT_VERSION: 'test' }))

vi.mock('@/stores/servers', () => ({
  useServersStore: () => ({
    currentId: 'srv-1',
    integrated: false,
    current: { id: 'srv-1', baseUrl: 'http://127.0.0.1:8787' },
    rememberUser: mocks.rememberUser,
  }),
}))

vi.mock('@/stores/ui', () => ({
  useUiStore: () => ({ applyServerBackground: vi.fn(), clearServerBackground: vi.fn() }),
}))

const { ApiError } = await import('@/api/http')
const { useAuthStore } = await import('@/stores/auth')

const SERVER_ID = 'srv-1'

/** localStorage 在 node 环境不存在，这里补一个最简实现 */
function installStorage(): void {
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
    clear: () => store.clear(),
  })
  store.set(
    `nenochat.lastUser.${SERVER_ID}`,
    JSON.stringify({ id: 'u1', username: 'soda', displayName: 'Soda', avatarUrl: null }),
  )
}

const sessionOf = (token: string, expiresIn = 900) => ({
  user: {
    id: 'u1',
    username: 'soda',
    displayName: 'Soda',
    avatarUrl: null,
    status: 'active',
    isAdmin: false,
    createdAt: 1,
    updatedAt: 1,
  },
  tokens: { accessToken: token, refreshToken: 'refresh-1', expiresIn },
})

beforeEach(() => {
  vi.clearAllMocks()
  installStorage()
  setActivePinia(createPinia())
  mocks.hasLocalDb.mockReturnValue(true)
  mocks.me.mockResolvedValue({ user: null, settings: null, notificationSettings: null })
  mocks.setSecret.mockResolvedValue(undefined)
  mocks.deleteSecret.mockResolvedValue(undefined)
})

/**
 * 断网启动不该把人踢回登录页：本地镜像还在，就该进离线态只读浏览，
 * 后台继续按退避重试。
 */
describe('离线态', () => {
  it('refresh 与静默重登都因断网失败时进入离线态并回填缓存用户', async () => {
    mocks.getSecret.mockImplementation(async (key: string) =>
      key.startsWith('refresh.') ? 'refresh-1' : null,
    )
    mocks.refresh.mockRejectedValue(new Error('fetch failed'))
    mocks.login.mockRejectedValue(new Error('fetch failed'))

    const auth = useAuthStore()
    const ok = await auth.bootstrap()

    expect(ok).toBe(true)
    expect(auth.status).toBe('offline')
    expect(auth.user?.id).toBe('u1')
    expect(auth.accessToken).toBeNull()
  })

  it('没有本地库时不做降级，保持未登录', async () => {
    mocks.hasLocalDb.mockReturnValue(false)
    mocks.getSecret.mockImplementation(async (key: string) =>
      key.startsWith('refresh.') ? 'refresh-1' : null,
    )
    mocks.refresh.mockRejectedValue(new Error('fetch failed'))
    mocks.login.mockRejectedValue(new Error('fetch failed'))

    const auth = useAuthStore()
    const ok = await auth.bootstrap()

    expect(ok).toBe(false)
    expect(auth.status).toBe('anonymous')
    expect(auth.user).toBeNull()
  })

  it('凭证被服务端判为 401 时停在登录页，不进离线态', async () => {
    mocks.getSecret.mockImplementation(async (key: string) =>
      key.startsWith('refresh.') ? 'refresh-1' : JSON.stringify({ username: 'soda', password: 'x' }),
    )
    mocks.refresh.mockRejectedValue(new ApiError('UNAUTHENTICATED', '凭证失效', 401))
    mocks.login.mockRejectedValue(new ApiError('UNAUTHENTICATED', '凭证失效', 401))

    const auth = useAuthStore()
    const ok = await auth.bootstrap()

    expect(ok).toBe(false)
    expect(auth.status).toBe('anonymous')
    expect(auth.restoreFailure).toBe('auth')
  })
})

/** 后台重试循环靠 recoverSession 判定该继续退避还是彻底放弃 */
describe('recoverSession', () => {
  it('网络故障返回 retry，且不清会话', async () => {
    mocks.getSecret.mockImplementation(async (key: string) =>
      key.startsWith('refresh.') ? 'refresh-1' : null,
    )
    mocks.refresh.mockRejectedValue(new Error('fetch failed'))
    mocks.login.mockRejectedValue(new Error('fetch failed'))

    const auth = useAuthStore()
    await auth.bootstrap()

    await expect(auth.recoverSession()).resolves.toBe('retry')
    expect(auth.status).toBe('offline')
    expect(auth.user).not.toBeNull()
  })

  it('刷新成功后返回 ok 并写回新 token', async () => {
    mocks.getSecret.mockImplementation(async (key: string) =>
      key.startsWith('refresh.') ? 'refresh-1' : null,
    )
    mocks.refresh.mockRejectedValue(new Error('fetch failed'))
    mocks.login.mockRejectedValue(new Error('fetch failed'))

    const auth = useAuthStore()
    await auth.bootstrap()
    expect(auth.status).toBe('offline')

    mocks.refresh.mockResolvedValue(sessionOf('access-new'))
    await expect(auth.recoverSession()).resolves.toBe('ok')
    expect(auth.status).toBe('authenticated')
    expect(auth.accessToken).toBe('access-new')
  })

  it('refresh token 失效但保存的密码还能登录时返回 ok', async () => {
    mocks.getSecret.mockImplementation(async (key: string) =>
      key.startsWith('refresh.')
        ? 'refresh-1'
        : JSON.stringify({ username: 'soda', password: 'secret' }),
    )
    mocks.refresh.mockRejectedValue(new Error('fetch failed'))
    mocks.login.mockRejectedValue(new Error('fetch failed'))

    const auth = useAuthStore()
    await auth.bootstrap()
    expect(auth.status).toBe('offline')

    mocks.refresh.mockRejectedValue(new ApiError('UNAUTHENTICATED', '凭证失效', 401))
    mocks.login.mockResolvedValue(sessionOf('access-relogin'))
    await expect(auth.recoverSession()).resolves.toBe('ok')
    expect(auth.status).toBe('authenticated')
    expect(auth.accessToken).toBe('access-relogin')
  })
})

/** 握手前必须拿到未过期的 token，否则 WS 一定被 4401 拒 */
describe('ensureAccessToken', () => {
  it('token 快到期时先刷新再返回', async () => {
    mocks.getSecret.mockImplementation(async (key: string) =>
      key.startsWith('refresh.') ? 'refresh-1' : null,
    )
    // expiresIn 小于 60 秒余量，视为已过期
    mocks.refresh.mockResolvedValue(sessionOf('access-1', 10))

    const auth = useAuthStore()
    await auth.bootstrap()
    expect(auth.accessToken).toBe('access-1')

    mocks.refresh.mockResolvedValue(sessionOf('access-2', 900))
    await expect(auth.ensureAccessToken()).resolves.toBe('access-2')
  })

  it('token 仍然有效时直接复用，不再发刷新请求', async () => {
    mocks.getSecret.mockImplementation(async (key: string) =>
      key.startsWith('refresh.') ? 'refresh-1' : null,
    )
    mocks.refresh.mockResolvedValue(sessionOf('access-1', 900))

    const auth = useAuthStore()
    await auth.bootstrap()
    const calls = mocks.refresh.mock.calls.length

    await expect(auth.ensureAccessToken()).resolves.toBe('access-1')
    expect(mocks.refresh.mock.calls.length).toBe(calls)
  })
})
