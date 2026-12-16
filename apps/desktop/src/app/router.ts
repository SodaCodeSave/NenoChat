import { createRouter, createWebHashHistory, type RouteRecordRaw } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
import { useServersStore } from '@/stores/servers'
import { useUiStore } from '@/stores/ui'

const routes: RouteRecordRaw[] = [
  {
    path: '/setup',
    name: 'setup',
    component: () => import('@/views/SetupView.vue'),
    meta: { layout: 'bare' },
  },
  {
    path: '/login',
    name: 'login',
    component: () => import('@/views/LoginView.vue'),
    meta: { layout: 'bare' },
  },
  {
    path: '/',
    name: 'home',
    component: () => import('@/views/HomeView.vue'),
    meta: { layout: 'main' },
  },
  {
    path: '/c/:conversationId',
    name: 'conversation',
    component: () => import('@/views/ConversationView.vue'),
    meta: { layout: 'main' },
  },
  {
    path: '/world',
    name: 'world-hub',
    component: () => import('@/views/WorldHubView.vue'),
    meta: { layout: 'main' },
  },
  {
    path: '/onboarding',
    name: 'onboarding',
    component: () => import('@/views/FirstRunView.vue'),
    meta: { layout: 'bare' },
  },
  // 必须排在 /world/:worldId 之前，否则 /world/new 会被当成一个世界 id
  {
    path: '/world/new',
    name: 'world-create',
    component: () => import('@/views/WorldCreateView.vue'),
    meta: { layout: 'main' },
  },
  {
    path: '/world/:worldId',
    name: 'world',
    component: () => import('@/views/WorldMapView.vue'),
    meta: { layout: 'main' },
  },
  {
    path: '/world/:worldId/edit',
    name: 'world-edit',
    component: () => import('@/views/WorldEditView.vue'),
    meta: { layout: 'main' },
  },
  {
    path: '/contacts',
    name: 'contacts',
    component: () => import('@/views/ContactsView.vue'),
    meta: { layout: 'main', section: 'contacts' },
  },
  {
    path: '/moments',
    name: 'moments',
    component: () => import('@/views/MomentsView.vue'),
    meta: { layout: 'main', section: 'moments' },
  },
  {
    path: '/persona/new',
    name: 'persona-new',
    component: () => import('@/views/PersonaEditorView.vue'),
    meta: { layout: 'main', section: 'settings' },
  },
  {
    path: '/persona/:personaId',
    name: 'persona-editor',
    component: () => import('@/views/PersonaEditorView.vue'),
    meta: { layout: 'main', section: 'settings' },
  },
  {
    path: '/settings/conversation/:conversationId',
    name: 'conversation-settings',
    component: () => import('@/views/ConversationSettingsView.vue'),
    meta: { layout: 'main', section: 'settings' },
  },
  {
    path: '/settings/:section?',
    name: 'settings',
    component: () => import('@/views/SettingsView.vue'),
    meta: { layout: 'main', section: 'settings' },
  },
  { path: '/:pathMatch(.*)*', redirect: '/' },
]

export const router = createRouter({
  // hash 模式在 Tauri 的自定义协议与静态托管下都不会出现刷新 404
  history: createWebHashHistory(),
  routes,
})

const publicRoutes = new Set(['login', 'setup'])

/**
 * 登录守卫：已登录不再停留在登录页，未登录也不允许直接进主界面。
 * 启动恢复期间放行，由 App.vue 在 bootstrap 结束后决定首屏。
 * 离线态（凭证没恢复但本地镜像可用）允许进主界面只读浏览。
 */
router.beforeEach((to) => {
  const auth = useAuthStore()
  const isPublic = publicRoutes.has(String(to.name))
  if (to.name === 'onboarding' && auth.isOffline) return { name: 'home' }

  // NenoWorld 被彻底关掉时，/world 开头的路由不该还能手输地址进来
  const ui = useUiStore()
  if (!ui.nenoWorldEnabled && (to.path === '/world' || to.path.startsWith('/world/'))) {
    return { name: 'home' }
  }

  // 角色扮演关掉后，角色编辑器与动态页都不该还能手输地址进来。
  // 会话设置不进这里：它还要管普通会话的免打扰等项。
  // 通讯录是「好友」入口，Agent 模式下主界面只有对话，同样挡掉。
  if (
    !ui.roleplayEnabled &&
    (to.path === '/moments' || to.path.startsWith('/persona') || to.path.startsWith('/contacts'))
  ) {
    return { name: 'home' }
  }

  // 一体化版没有服务器选择与登录页，任何裸页面都直接回首页
  if (useServersStore().integrated) return isPublic ? { name: 'home' } : true

  if (auth.status === 'idle' || auth.status === 'restoring') return true

  if (auth.isAuthenticated || auth.isOffline) return isPublic ? { name: 'home' } : true
  if (isPublic) return true

  // 未登录统一进服务器页，左侧选服务器、右侧登录
  return { name: 'setup' }
})
