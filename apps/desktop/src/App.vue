<script setup lang="ts">
import ErrorText from '@/components/ui/ErrorText.vue'
import ContextMenu from '@/components/ui/ContextMenu.vue'
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import MainLayout from '@/layouts/MainLayout.vue'
import BareLayout from '@/layouts/BareLayout.vue'
import LoadingScreen from '@/components/layout/LoadingScreen.vue'
import BrandLogo from '@/components/layout/BrandLogo.vue'
import { bootstrap } from '@/app/bootstrap'
import { navTransitionName } from '@/app/nav-transition'
import { firstRunGuidePath } from '@/app/first-run-guide'
import { lastConversationOf } from '@/app/last-conversation'
import { startupTargetPath } from '@/app/startup-target'
import { applyPairLink, listenPairLink, takeStartupPairLink } from '@/app/pairing'
import { scheduleStartupCheck } from '@/composables/use-updater'
import UpdateDialog from '@/components/update/UpdateDialog.vue'
import { useAuthStore } from '@/stores/auth'
import { aiApi } from '@/api/ai'
import { useConversationsStore } from '@/stores/conversations'
import { useServersStore } from '@/stores/servers'
import { useUiStore } from '@/stores/ui'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const servers = useServersStore()

const ready = ref(false)
/** 一体版内置服务端起不来时没有登录页可退，只能就地报错并允许重试 */
const fatal = ref<string | null>(null)
/** 报错页的出口：重试启动，或去手动登录（扫码配对失败时用） */
const fatalAction = ref<'retry' | 'login'>('retry')

const layout = computed(() => (route.meta.layout === 'bare' ? BareLayout : MainLayout))

/** 一级导航之间的进入方向：同一层级内（开会话、子页）留空，直接替换 */
const navTransition = ref('')
watch(
  () => route.fullPath,
  (to, from) => {
    navTransition.value = navTransitionName(from ?? '', to)
  },
)

/**
 * 上次停留的会话：设置没有指定落点时的旧行为，冷启动落回去省得从欢迎页再点一次。
 * 记录不存在（新设备、会话已删）时留在原地。
 */
async function landOnLastConversation(): Promise<boolean> {
  if (useUiStore().isMobile) return false
  if (route.name !== 'home') return false
  const id = lastConversationOf(servers.currentId ?? '')
  if (!id || !useConversationsStore().byId.get(id)) return false
  await router.replace(`/c/${id}`)
  return true
}

/**
 * 启动落点：优先按用户在设置里指定的页面或 AI 私聊进入；
 * 没有设置、设置失效（会话已删、开关关掉）时才回退到上次停留的会话。
 * 手机端保留欢迎页，避免窄屏直接落进会话看不到会话列表。
 */
async function landOnStartup(): Promise<boolean> {
  const ui = useUiStore()
  if (ui.isMobile) return false
  if (route.name !== 'home') return false

  const path = startupTargetPath(ui.startupTarget, {
    roleplayEnabled: ui.roleplayEnabled,
    nenoWorldEnabled: ui.nenoWorldEnabled,
    conversationIds: new Set(useConversationsStore().visible.map((item) => item.id)),
  })
  if (!path) return landOnLastConversation()
  if (path !== route.path) await router.replace(path)
  return true
}

/** 启动引导；重试按钮会重跑一遍，先清掉上一次的失败状态 */
async function start(): Promise<void> {
  fatal.value = null
  fatalAction.value = 'retry'
  ready.value = false

  let pairFailure: string | null = null
  const link = await takeStartupPairLink()
  if (link && !servers.integrated) {
    try {
      // 扫码接入先把服务器和会话落好，接下来的 bootstrap 就能直接恢复
      await applyPairLink(link)
    } catch (e) {
      pairFailure = e instanceof Error ? e.message : '扫码接入失败'
    }
  }

  const ok = await bootstrap()
  if (ok) {
    // 落点先定好再解除加载态，否则首页会先闪一帧再跳走
    if (auth.isOffline) {
      if (route.meta.layout === 'bare') await router.replace('/')
      await landOnStartup()
      ready.value = true
      return
    }
    await servers.refreshInfo()
    const serverId = servers.currentId ?? ''
    const userId = auth.user?.id ?? ''
    const guidePath = await firstRunGuidePath({
      serverId, userId, aiEnabled: servers.serverInfo?.features.ai,
      readSettings: async () => (await aiApi.settings()).settings,
      readManagedMode: async () => (await aiApi.balance()).enabled,
      isCurrent: () => auth.isAuthenticated && servers.currentId === serverId && auth.user?.id === userId,
    })
    if (guidePath && (route.name === 'home' || route.meta.layout === 'bare')) {
      await router.replace(guidePath)
      ready.value = true
      return
    }
    // 自动登录成功：地址栏若还停在登录/设置页，回到首页
    if (route.meta.layout === 'bare' && (route.name !== 'onboarding' || !guidePath)) await router.replace('/')
    await landOnStartup()
    ready.value = true
    return
  }

  ready.value = true

  if (pairFailure) {
    fatal.value = pairFailure
    fatalAction.value = 'login'
    return
  }

  if (servers.integrated) {
    fatal.value = auth.restoreError ?? '内置服务端启动失败'
    return
  }

  await router.replace('/setup')
}

onMounted(async () => {
  await start()
  // 桌面端启动后延迟检查更新，限频每日一次，发现新版本才弹窗
  scheduleStartupCheck()
  // 应用在前台时再扫码：接完直接重载，省去逐个 store 手动刷新
  await listenPairLink(async (target) => {
    try {
      await applyPairLink(target)
      window.location.reload()
    } catch (e) {
      fatal.value = e instanceof Error ? e.message : '扫码接入失败'
      fatalAction.value = 'login'
    }
  })
})
</script>

<template>
  <Transition name="boot-fade" mode="out-in">
    <LoadingScreen v-if="!ready" key="loading" />
    <div v-else-if="fatal" key="fatal" class="boot-error">
      <BrandLogo class="boot-error__logo" />
      <p class="boot-error__title">
        {{ fatalAction === 'login' ? '扫码接入没有成功' : '内置服务端没有启动起来' }}
      </p>
      <p class="boot-error__detail"><ErrorText :error="fatal" /></p>
      <p class="boot-error__hint">
        {{
          fatalAction === 'login'
            ? '确认电脑端已开启「允许手机接入」并保持在同一网络，然后重新扫码。'
            : '启动日志在应用日志目录的 integrated-server.log。'
        }}
      </p>
      <button
        v-if="fatalAction === 'login'"
        type="button"
        class="boot-error__retry"
        @click="router.replace('/setup')"
      >
        手动登录
      </button>
      <button v-else type="button" class="boot-error__retry" @click="start">重试</button>
    </div>
    <component :is="layout" v-else key="main">
      <RouterView v-slot="{ Component, route: viewRoute }">
        <!-- 裸页面（选服务器 ↔ 登录）渐隐渐出；一级导航之间按层级方向滑入，子页面直切。
             out-in 保证旧页面先卸载，新旧两页不会同时占文档流把新页顶到下方 -->
        <Transition
          :name="viewRoute.meta.layout === 'bare' ? 'page-fade' : navTransition"
          mode="out-in"
        >
          <component
            :is="Component"
            :key="viewRoute.meta.layout === 'bare' ? viewRoute.path : undefined"
          />
        </Transition>
      </RouterView>
    </component>
  </Transition>
  <UpdateDialog />
  <ContextMenu />
</template>

<style scoped>
/* 裸页面（选服务器 ↔ 登录）之间的渐入渐出 */
.page-fade-enter-active,
.page-fade-leave-active {
  transition: opacity 0.18s ease;
}

.page-fade-enter-from,
.page-fade-leave-to {
  opacity: 0;
}

.boot-error {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 32px;
  text-align: center;
  background: var(--surface);
}

.boot-error__logo {
  height: 26px;
  margin-bottom: 12px;
  color: var(--text-strong);
}

.boot-error__title {
  font-size: 15px;
  font-weight: 600;
  color: var(--text-strong);
}

.boot-error__detail {
  max-width: 520px;
  font-size: 13px;
  line-height: 1.6;
  color: var(--text);
}

.boot-error__hint {
  font-size: 12px;
  color: var(--muted);
}

.boot-error__retry {
  margin-top: 10px;
  padding: 7px 18px;
  font-size: 13px;
  font-weight: 500;
  color: #fff;
  background: var(--accent);
  border-radius: 8px;
  transition: opacity 0.15s ease;
}

.boot-error__retry:hover {
  opacity: 0.88;
}
</style>
