import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import {
  ACCESS_TOKEN_TTL_MS,
  type NotificationSettings,
  type User,
  type UserSettings,
} from '@nenochat/shared'
import { authApi, notificationSettingsApi, pairingApi } from '@/api/endpoints'
import { ApiError, configureHttp, setAccessToken } from '@/api/http'
import { deleteSecret, getSecret, setSecret } from '@/platform/secure-store'
import { deviceId, deviceName, platformName } from '@/platform/device'
import { hasLocalDb } from '@/platform/db'
import { localServerInfo } from '@/platform/local-server'
import { ensureLocalNetworkAccess } from '@/platform/local-network'
import { CLIENT_VERSION } from '@/version'
import { useServersStore } from './servers'
import { useUiStore } from './ui'

export type AuthStatus = 'idle' | 'restoring' | 'authenticated' | 'offline' | 'anonymous'
/** 自动登录恢复失败的原因：auth 表示凭证失效需重登，其余可重试 */
export type RestoreFailure = 'network' | 'server' | 'auth' | null
/** 凭证恢复结果：ok 已换到新 token；retry 网络故障等下次重试；auth 凭证确实失效 */
export type SessionRecovery = 'ok' | 'retry' | 'auth'

export interface LastUser {
  id: string
  username: string
  displayName: string
  avatarUrl: string | null
}

const refreshKey = (serverId: string): string => `refresh.${serverId}`
/** 保存的账号密码，供 token 失效时静默重登，按服务器隔离 */
const passwordKey = (serverId: string): string => `password.${serverId}`

interface SavedCredentials {
  username: string
  password: string
}
const lastUserKey = (serverId: string): string => `nenochat.lastUser.${serverId}`

/** 读取上次登录的用户，供登录页展示与用户名预填 */
export function readLastUser(serverId: string | null): LastUser | null {
  if (!serverId) return null
  try {
    const raw = localStorage.getItem(lastUserKey(serverId))
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<LastUser>
    if (!parsed.id || !parsed.username) return null
    return {
      id: parsed.id,
      username: parsed.username,
      displayName: parsed.displayName || parsed.username,
      avatarUrl: parsed.avatarUrl ?? null,
    }
  } catch {
    return null
  }
}

function saveLastUser(serverId: string, user: User): void {
  try {
    localStorage.setItem(
      lastUserKey(serverId),
      JSON.stringify({
        id: user.id,
        username: user.username,
        displayName: user.displayName,
        avatarUrl: user.avatarUrl ?? null,
      }),
    )
  } catch {
    /* 隐私模式下可能不可用 */
  }
}

/** 离线态用的用户：只用缓存的展示字段补齐出完整的 User 结构 */
function readCachedUser(serverId: string | null): User | null {
  const last = readLastUser(serverId)
  if (!last) return null
  return {
    id: last.id,
    username: last.username,
    displayName: last.displayName,
    avatarUrl: last.avatarUrl,
    status: 'active',
    isAdmin: false,
    createdAt: 0,
    updatedAt: 0,
  }
}

/** 只有 401 说明凭证真的失效；网络错误和 5xx 都要保留凭证等待下次重试 */
function classifyFailure(e: unknown): Exclude<RestoreFailure, null> {
  if (e instanceof ApiError) return e.status === 401 ? 'auth' : 'server'
  return 'network'
}

/**
 * 登录态管理。
 * access token 只放内存（15 分钟过期由 http 层静默刷新），
 * refresh token 存系统钥匙串，按服务器隔离。
 */
export const useAuthStore = defineStore('auth', () => {
  const user = ref<User | null>(null)
  const sessionServerId = ref<string | null>(null)
  const status = ref<AuthStatus>('idle')
  const settings = ref<UserSettings | null>(null)
  const notificationSettings = ref<NotificationSettings | null>(null)
  const accessToken = ref<string | null>(null)
  /** access token 的本地到期时间戳，供握手前判断是否需要先刷新 */
  const accessExpiresAt = ref(0)
  const error = ref<string | null>(null)
  /** 自动登录恢复失败时的提示，供登录页展示与重试 */
  const restoreError = ref<string | null>(null)
  const restoreFailure = ref<RestoreFailure>(null)
  const hasStoredCredential = ref(false)

  let refreshToken = ''
  let refreshInFlight: Promise<string | null> | null = null
  let lastFailure: RestoreFailure = null

  const isAuthenticated = computed(() => status.value === 'authenticated' && user.value !== null)
  /** 离线态：凭证没能恢复但本地镜像可用，允许只读浏览，后台继续自动重试 */
  const isOffline = computed(() => status.value === 'offline' && user.value !== null)
  const currentServerId = computed(() => useServersStore().currentId)
  const draftOwner = computed<readonly [string, string] | null>(() => {
    const serverId = sessionServerId.value
    if (!serverId || serverId !== currentServerId.value || !user.value || (!isAuthenticated.value && !isOffline.value)) return null
    return [serverId, user.value.id]
  })

  const devicePayload = () => ({
    id: deviceId(),
    name: deviceName(),
    platform: platformName(),
    appVersion: CLIENT_VERSION,
  })

  function bindServer(): void {
    const servers = useServersStore()
    configureHttp({
      baseUrl: servers.current?.baseUrl ?? '',
      deviceId: deviceId(),
      refresh: () => refreshSession(),
      onAuthLost: () => {
        // 网络或服务端故障不代表凭证失效，保留下来下次启动才能继续自动登录
        if (lastFailure === 'network' || lastFailure === 'server') return
        void clearSession()
      },
    })
  }

  async function applySession(payload: {
    user: User
    tokens: { accessToken: string; refreshToken: string; expiresIn?: number }
  }, credentials?: SavedCredentials): Promise<void> {
    const serverId = currentServerId.value
    sessionServerId.value = serverId
    user.value = payload.user
    accessToken.value = payload.tokens.accessToken
    accessExpiresAt.value =
      Date.now() + (payload.tokens.expiresIn ?? ACCESS_TOKEN_TTL_MS / 1000) * 1000
    refreshToken = payload.tokens.refreshToken
    setAccessToken(payload.tokens.accessToken)
    status.value = 'authenticated'
    lastFailure = null
    restoreFailure.value = null
    restoreError.value = null

    if (serverId) {
      try {
        await setSecret(refreshKey(serverId), refreshToken)
        hasStoredCredential.value = true
      } catch (e) {
        // 钥匙串不可用（如移动端）时本次登录仍然有效，只是下次需要重新输入密码
        hasStoredCredential.value = false
        console.error('[auth] 无法保存自动登录凭证', e)
      }
      if (credentials) {
        try {
          await setSecret(passwordKey(serverId), JSON.stringify(credentials))
        } catch (e) {
          console.error('[auth] 无法保存密码', e)
        }
      }
      await useServersStore().rememberUser(serverId, payload.user.id)
      saveLastUser(serverId, payload.user)
    }
  }

  /** 连局域网服务器前确认本地网络权限，缺权限时顺手弹一次系统授权框 */
  async function ensureServerAccess(): Promise<void> {
    const server = useServersStore().current
    if (!server) return
    await ensureLocalNetworkAccess(server.baseUrl, { interactive: true })
  }

  async function login(username: string, password: string): Promise<void> {
    error.value = null
    try {
      await ensureServerAccess()
    } catch (e) {
      error.value = e instanceof Error ? e.message : '登录失败'
      throw e
    }
    bindServer()
    try {
      const result = await authApi.login({ username, password, device: devicePayload() })
      await applySession(result, { username, password })
      await loadProfile()
    } catch (e) {
      error.value = e instanceof Error ? e.message : '登录失败'
      throw e
    }
  }

  async function register(input: {
    username: string
    password: string
    displayName: string
    inviteCode?: string
  }): Promise<void> {
    error.value = null
    try {
      await ensureServerAccess()
    } catch (e) {
      error.value = e instanceof Error ? e.message : '注册失败'
      throw e
    }
    bindServer()
    try {
      const result = await authApi.register({ ...input, device: devicePayload() })
      await applySession(result, { username: input.username, password: input.password })
      await loadProfile()
    } catch (e) {
      error.value = e instanceof Error ? e.message : '注册失败'
      throw e
    }
  }

  /** 一体化版免密登录：拿客户端进程注入的握手令牌直接换会话 */
  async function loginLocal(): Promise<void> {
    error.value = null
    const local = await localServerInfo()
    if (!local) throw new Error('未找到内置服务端')
    bindServer()
    try {
      const result = await authApi.local({ device: devicePayload() }, local.token)
      await applySession(result)
      await loadProfile()
    } catch (e) {
      error.value = e instanceof Error ? e.message : '登录失败'
      throw e
    }
  }

  /** 手机扫码接入：用电脑生成的配对码换一份会话 */
  async function pairWithCode(code: string): Promise<void> {
    error.value = null
    bindServer()
    try {
      const result = await pairingApi.pair({ code, device: devicePayload() })
      await applySession(result)
      await loadProfile()
    } catch (e) {
      error.value = e instanceof Error ? e.message : '配对失败'
      throw e
    }
  }

  async function loadProfile(): Promise<void> {
    const me = await authApi.me()
    if (me.user) user.value = me.user
    if (me.settings) {
      settings.value = me.settings
      // 外观偏好与聊天背景都跟账号走：登录后以服务端值为准覆盖本地镜像
      const ui = useUiStore()
      ui.applyServerSettings(me.settings)
      ui.applyServerBackground(me.settings)
    }
    if (me.notificationSettings) notificationSettings.value = me.notificationSettings
  }

  /** 通知设置沿用服务端既有设置表，保存后回填本地，供通知判定即时使用 */
  async function updateNotificationSettings(
    patch: Partial<NotificationSettings>,
  ): Promise<NotificationSettings> {
    const result = await notificationSettingsApi.update(patch)
    notificationSettings.value = result.notificationSettings
    return result.notificationSettings
  }

  /** 用 refresh token 换新的 access token；并发调用共享同一次请求 */
  async function refreshSession(): Promise<string | null> {
    if (refreshInFlight) return refreshInFlight
    const serverId = currentServerId.value
    if (!serverId) return null

    refreshInFlight = (async () => {
      try {
        if (!refreshToken) refreshToken = await getSecret(refreshKey(serverId))
        if (!refreshToken) {
          lastFailure = 'auth'
          restoreFailure.value = 'auth'
          restoreError.value = '登录状态已失效，请重新登录'
          return null
        }

        const result = await authApi.refresh(refreshToken, deviceId())
        await applySession(result)
        lastFailure = null
        restoreFailure.value = null
        restoreError.value = null
        return result.tokens.accessToken
      } catch (e) {
        const failure = classifyFailure(e)
        // 只有确认凭证失效才删除钥匙串记录；断网或服务端故障保留凭证
        if (failure === 'auth') await clearSession()
        // clearSession 会重置失败标记，这里补回本次失败原因
        lastFailure = failure
        restoreFailure.value = failure
        restoreError.value =
          failure === 'auth'
            ? '登录状态已失效，请重新登录'
            : failure === 'network'
              ? '无法连接服务器，请检查网络后重试'
              : e instanceof Error
                ? e.message
                : '恢复登录状态失败'
        return null
      } finally {
        refreshInFlight = null
      }
    })()

    return refreshInFlight
  }

  /**
   * 建立 WS 连接前取一个可用的 access token。
   * token 快到期就先刷新，避免拿过期凭证握手被服务端以 4401 拒绝。
   */
  async function ensureAccessToken(): Promise<string | null> {
    const token = accessToken.value
    // 留 60 秒余量，长连接握手期间的抖动也不会撞上到期时刻
    if (token && accessExpiresAt.value - 60_000 > Date.now()) return token
    if (!token && !refreshToken && !hasStoredCredential.value) return null
    if (await refreshSession()) return accessToken.value
    return null
  }

  /**
   * 凭证被拒时的统一恢复入口：先刷新，refresh token 真失效再用保存的密码静默重登。
   * 网络/服务端故障返回 retry —— 这种情况不清会话，由上层按退避继续重连。
   */
  async function recoverSession(): Promise<SessionRecovery> {
    if (await refreshSession()) return 'ok'
    if (lastFailure !== 'auth') return 'retry'
    if (await reloginWithStoredPassword()) return 'ok'
    return 'auth'
  }

  /**
   * 进入离线态：只读本地镜像，输入与网络动作交给上层禁用。
   * 没有本地库或没有缓存用户时无法降级，返回 false 由调用方回登录页。
   */
  function enterOffline(failure: RestoreFailure = 'network'): boolean {
    const serverId = currentServerId.value
    const cached = readCachedUser(serverId)
    if (!serverId || !hasLocalDb() || !cached) return false

    sessionServerId.value = currentServerId.value
    user.value = cached
    accessToken.value = null
    accessExpiresAt.value = 0
    setAccessToken(null)
    status.value = 'offline'
    lastFailure = failure
    restoreFailure.value = failure
    restoreError.value =
      failure === 'network' ? '无法连接服务器，正在自动重试' : '服务器暂时不可用，正在自动重试'
    return true
  }

  /** 服务端确认凭证失效：清会话并把原因留给登录页展示 */
  async function expireSession(message = '登录状态已失效，请重新登录'): Promise<void> {
    await clearSession()
    lastFailure = 'auth'
    restoreFailure.value = 'auth'
    restoreError.value = message
  }

  /** 用户主动从离线态去登录页：保留钥匙串凭证，重登成功后仍可继续自动登录 */
  function leaveOffline(): void {
    sessionServerId.value = null
    user.value = null
    accessToken.value = null
    accessExpiresAt.value = 0
    setAccessToken(null)
    status.value = 'anonymous'
    lastFailure = null
  }

  /**
   * 一体化版启动：优先复用钥匙串里的 refresh token，
   * 内置服务端重建过数据库或令牌失效时，退回本机握手令牌重新换会话。
   */
  async function bootstrapLocal(serverId: string): Promise<boolean> {
    status.value = 'restoring'
    restoreError.value = null
    restoreFailure.value = null
    lastFailure = null

    refreshToken = await getSecret(refreshKey(serverId))
    hasStoredCredential.value = Boolean(refreshToken)
    if (refreshToken && (await refreshSession())) {
      try {
        await loadProfile()
      } catch {
        // refresh 响应已带用户信息，档案接口抖动不影响进首页
      }
      return true
    }

    try {
      await loginLocal()
      return true
    } catch (e) {
      status.value = 'anonymous'
      restoreFailure.value = 'server'
      restoreError.value = e instanceof Error ? e.message : '内置服务端启动失败'
      return false
    }
  }

  /**
   * token 缺失或失效时，用保存的账号密码静默重登。
   * 服务端确认凭证无效（401）才删除保存的密码，网络问题保留待下次重试。
   */
  async function reloginWithStoredPassword(): Promise<boolean> {
    const serverId = currentServerId.value
    if (!serverId) return false

    let raw = ''
    try {
      raw = await getSecret(passwordKey(serverId))
    } catch {
      return false
    }
    if (!raw) return false

    let credentials: SavedCredentials | null = null
    try {
      const parsed = JSON.parse(raw) as Partial<SavedCredentials>
      if (parsed.username && parsed.password) {
        credentials = { username: parsed.username, password: parsed.password }
      }
    } catch {
      return false
    }
    if (!credentials) return false
    // 有可用的静默重登凭证时保留重试入口，网络恢复后可一键重试
    hasStoredCredential.value = true

    try {
      const result = await authApi.login({ ...credentials, device: devicePayload() })
      await applySession(result)
      await loadProfile()
      return true
    } catch (e) {
      const failure = classifyFailure(e)
      if (failure === 'auth') await deleteSecret(passwordKey(serverId))
      lastFailure = failure
      restoreFailure.value = failure
      restoreError.value =
        failure === 'auth'
          ? '登录状态已失效，请重新登录'
          : failure === 'network'
            ? '无法连接服务器，请检查网络后重试'
            : e instanceof Error
              ? e.message
              : '恢复登录状态失败'
      return false
    }
  }

  /** 启动时恢复登录态：有 refresh token 就静默续期，否则等用户手动登录 */
  async function bootstrap(): Promise<boolean> {
    bindServer()
    const serverId = currentServerId.value
    if (!serverId) {
      status.value = 'anonymous'
      return false
    }

    if (useServersStore().integrated) return bootstrapLocal(serverId)

    status.value = 'restoring'
    restoreError.value = null
    restoreFailure.value = null
    lastFailure = null
    refreshToken = await getSecret(refreshKey(serverId))
    hasStoredCredential.value = Boolean(refreshToken)
    if (refreshToken) {
      const token = await refreshSession()
      if (token) {
        try {
          await loadProfile()
        } catch {
          // 档案接口失败多为网络抖动，refresh 响应已带用户信息，不阻断自动登录
        }
        return true
      }
    }

    // token 缺失或失效：用保存的密码兜底静默重登
    if (await reloginWithStoredPassword()) return true
    // 网络/服务端故障不等于凭证失效：本地有镜像就先进离线态，后台继续重试
    if (lastFailure !== 'auth' && enterOffline(lastFailure ?? 'network')) return true
    status.value = 'anonymous'
    return false
  }

  async function clearSession(): Promise<void> {
    const serverId = currentServerId.value
    sessionServerId.value = null
    user.value = null
    accessToken.value = null
    accessExpiresAt.value = 0
    refreshToken = ''
    settings.value = null
    notificationSettings.value = null
    // 背景属于账号，登出/会话失效时一并清掉，避免下一账号首屏串台
    useUiStore().clearServerBackground()
    setAccessToken(null)
    status.value = 'anonymous'
    hasStoredCredential.value = false
    restoreError.value = null
    restoreFailure.value = null
    lastFailure = null
    if (serverId) await deleteSecret(refreshKey(serverId))
  }

  async function logout(): Promise<void> {
    try {
      await authApi.logout(refreshToken)
    } catch {
      /* 网络不可用时也要清本地凭证 */
    }
    await clearSession()
    // 主动登出意味着不再自动登录，保存的密码一并清除
    const serverId = currentServerId.value
    if (serverId) await deleteSecret(passwordKey(serverId))
  }

  return {
    user,
    status,
    settings,
    notificationSettings,
    accessToken,
    error,
    restoreError,
    restoreFailure,
    hasStoredCredential,
    isAuthenticated,
    isOffline,
    draftOwner,
    bindServer,
    login,
    loginLocal,
    pairWithCode,
    register,
    registerDevice: devicePayload,
    loadProfile,
    updateNotificationSettings,
    refreshSession,
    ensureAccessToken,
    recoverSession,
    enterOffline,
    expireSession,
    leaveOffline,
    bootstrap,
    clearSession,
    logout,
    devicePayload,
  }
})
