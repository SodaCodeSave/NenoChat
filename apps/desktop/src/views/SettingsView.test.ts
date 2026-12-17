import { describe, expect, it } from 'vitest'
import source from './SettingsView.vue?raw'
import layoutSource from '../layouts/MainLayout.vue?raw'
import imSource from '../components/settings/ImBridgeSettings.vue?raw'
import qqScanSource from '../components/settings/QqScanSetup.vue?raw'

describe('手机端设置：分类列表 + 独立设置页', () => {
  it('未选分类时渲染列表页，选中分类后切到详情页', () => {
    expect(source).toContain('const mobileDetail = computed(')
    expect(source).toContain('v-if="ui.isMobile && !mobileDetail"')
  })

  it('列表按「账号 / 智能 / 系统与服务」分组，每项带图标、标题与说明', () => {
    expect(source).toContain('v-for="group in visibleGroups"')
    expect(source).toContain('v-for="key in group.keys"')
    expect(source).toContain('{{ metaOf(key).label }}')
    expect(source).toContain('{{ metaOf(key).description }}')
  })

  it('点击分类把 section 写进路由，而不是原地换内容', () => {
    expect(source).toContain('async function openSection(key: SectionKey): Promise<void> {')
    expect(source).toContain('await router.push(`/settings/${key}`)')
    expect(source).toContain('@click="openSection(key)"')
    // 顶部账号卡直接进账号页
    expect(source).toContain('@click="openSection(\'account\')"')
  })

  it('详情页顶部用返回箭头回列表，深链进入时退化成替换', () => {
    expect(source).toContain('function backToList(): void {')
    expect(source).toContain("if (router.options.history.state.back) router.back()")
    expect(source).toContain("void router.replace('/settings')")
    expect(source).toContain('aria-label="返回设置"')
  })

  it('不再有下拉选择框与横向锚点胶囊', () => {
    expect(source).not.toContain('chevronDown')
    expect(source).not.toContain('mobileMenuOpen')
    expect(source).not.toContain('anchors.length > 1')
  })

  it('列表页保留搜索框，按分类名与设置项名过滤', () => {
    expect(source).toContain('placeholder="搜索设置项，如 主题、通知、备份"')
    expect(source).toContain('const mobileHits = computed(')
    expect(source).toContain('v-for="hit in mobileHits"')
  })

  it('二级页保留底栏，MainLayout 不排除设置路由', () => {
    expect(layoutSource).toContain("route.name !== 'conversation-settings'")
    expect(layoutSource).not.toContain("route.name !== 'settings'")
  })
})

describe('设置侧栏图标', () => {
  it('选中的分类图标用实心，未选中保持线性', () => {
    expect(source).toContain(':filled="activeSection === key"')
  })

  it('设置页底部不再显示版本号与实时保存提示', () => {
    expect(source).not.toContain('设置即时保存')
    expect(source).not.toContain("@/version")
  })

  it('右侧本页目录每项用自己的图标，选中时实心且左边圆角为 0', () => {
    const anchorButton = source.slice(source.indexOf('本页目录'), source.indexOf('</aside>', source.indexOf('本页目录')))
    expect(anchorButton).toContain(':name="anchor.icon"')
    expect(anchorButton).not.toContain('metaOf(activeSection).icon')
    expect(anchorButton).toContain(':filled="activeAnchor === anchor.id"')
    expect(anchorButton).toContain("'rounded-l-none border-accent")
  })

  it('每个小分区都配了图标，且右侧目录内不重复', () => {
    const icons = [...source.matchAll(/id: '[^']+', label: '[^']+'[^}]*icon: '([^']+)'/g)].map((m) => m[1])
    expect(icons.length).toBeGreaterThan(30)
    expect(new Set(icons).size).toBe(icons.length)
  })
})

describe('设置页分组与统一保存反馈', () => {
  it('分组按账号 / 智能 / 能力扩展 / 系统与服务划分，服务端与手机接入归到系统组', () => {
    expect(source).toContain(
      "{ label: '账号', keys: ['account', 'mode', 'appearance', 'notification'] }",
    )
    expect(source).toContain(
      "{ label: '系统与服务', keys: ['server', 'mobile', 'storage', 'about'] }",
    )
    expect(source).not.toContain("label: '账号与通用'")
  })

  it('连接器、MCP 与图像生成收进「能力扩展」分组', () => {
    expect(source).toContain(
      "{ label: '能力扩展', keys: ['connectors', 'im', 'webSearch', 'voice', 'mcpSkill', 'imageGeneration'] }",
    )
    // 网络搜索作为独立设置区， icon 与右侧目录、卡片保持一致
    expect(source).toContain("key: 'im'")
    expect(source).toContain('im: ImBridgeSettings')
    expect(source).toContain("key: 'webSearch'")
    expect(source).toContain("webSearch: WebSearchSettings")
    // 智能组不再直接挂这三个分区
    expect(source).toContain(
      "{ label: '智能', keys: ['ai', 'usage-stats', 'persona', 'stickers', 'nenoWorld'] }",
    )
    expect(source).toContain('imageGeneration: ImageGenerationSettings')
    expect(source).toContain('voice: VoiceSettings')
  })

  it('外部 IM 配对说明区分主人 QQ 号、机器人私聊 OpenID 和当前登录账号', () => {
    expect(imSource).toContain('主人 QQ 号（你本人的 QQ 数字账号）')
    expect(imSource).toContain('主人 OpenID（此机器人的私聊用户 OpenID）')
    expect(imSource).toContain('不知道 OpenID 可留空，由配对识别')
    expect(imSource).toContain('验证后的 QQ 私聊身份代表当前登录的 NenoChat 用户，将继续上面选定的 AI 私聊')
    expect(imSource).toContain('解除当前绑定并生成配对码')
  })

  it('外部 IM 设置提供腾讯扫码、手动添加和两种官方机器人接收方式', () => {
    expect(imSource).toContain('<QqScanSetup')
    expect(imSource).toContain('手动添加机器人')
    expect(imSource).toContain('出站 WebSocket（无需公网 IP）')
    expect(imSource).toContain('签名 Webhook（需要公网 HTTPS）')
    expect(qqScanSource).toContain('手机 QQ 扫码添加')
    expect(qqScanSource).toContain('在此设备打开腾讯授权页')
    expect(qqScanSource).toContain('取消扫码')
  })

  it('关闭扮演后，角色、表情包与 NenoWorld 三个分区整体消失', () => {
    expect(source).toContain("new Set<SectionKey>(['persona', 'stickers', 'nenoWorld'])")
    expect(source).toContain('!ui.roleplayEnabled && ROLEPLAY_ONLY_SECTIONS.has(section.key)')
  })

  it('AI 分区的上下文卡片也给出锚点，否则页内目录点不到', () => {
    expect(source).toContain("{ id: 'context', label: '上下文与输入'")
  })

  it('外部 IM 分区补齐页内目录锚点，id 与设置卡片一一对应', () => {
    for (const id of ['im-connections', 'im-access', 'im-role', 'im-events']) {
      expect(source).toContain(`{ id: '${id}'`)
      expect(imSource).toContain(`id="${id}"`)
    }
    expect(source).toContain("{ id: 'im-connections'")
    expect(source).toContain("{ id: 'im-events'")
  })

  it('挂载统一保存状态条，换分区时清掉上一页遗留状态', () => {
    expect(source).toContain("import SettingsSaveBar from '@/components/ui/form/SettingsSaveBar.vue'")
    expect(source).toContain('<SettingsSaveBar />')
    expect(source).toContain('settingsStatus.reset()')
  })

  it('页内目录到 1280px 才出现，1024–1279 让宽度给正文', () => {
    // 1024px 下导航栏 236 + 目录 168 之后正文只剩 560px，比内容区上限窄太多
    expect(source).toContain('xl:block')
    expect(source).not.toContain('py-6 pr-5 lg:block')
  })

  it('内容区给状态条留出底部余量，最后一行不会被浮层压住', () => {
    expect(source).toContain('max-w-[880px] px-4 pb-14 md:px-8')
  })
})
