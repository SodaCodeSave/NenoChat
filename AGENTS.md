## 注意事项
- 每次改动完成后，都必须创建一个对应的 Git commit，以便后续追踪和回滚。
- 每次改动后，都必须编写或更新相关测试，并在交付给用户前，确保所有测试和验证全部通过。

## AI 记忆系统
- 记忆是**条目化**的（`ai_memory_items`），不是扁平 KV：每条带 `scope`（global 用户全局 / persona 角色私有 / conversation 会话内 / actor 世界 NPC）、`kind`、`importance`、`valid_from/valid_to`、`use_count`。
- **永远不物理删除记忆**。更新用「旧条目写 valid_to + 新条目插入」，忘记用 `status='rejected'` + valid_to；检索一律 `status='active' AND valid_to IS NULL`。
- 检索在 `services/memory-service.ts` 的 `loadMemory`：候选少于 `MEMORY_RETRIEVAL.inlineAllBelow` 时全量注入，超过才做 trgm + 向量召回，按 `相关度 0.55 / 时间衰减 0.25 / 重要度 0.2` 打分。置顶（importance=1）是硬优先级，排序时压过一切分数。
- prompt 里记忆分两个区：**常驻块**（profile + 近期摘要 + 高权重条目）放历史之前享受前缀缓存，**相关块**（按本轮话题检索）必须放在本次输入之后，不能挪进稳定前缀。
- 摘要分层：`kind='rolling'` 保留最近 `MEMORY_SUMMARY.rollingKeep` 条提供细节，`kind='profile'` 只留一条做长期画像；旧的只标 `superseded_by`，不删。
- 写入走 `consolidateMemory`：一次模型调用同时产出 summary / profile / items（op 为 add|update|drop）。**update 必须带已有记忆的 id**，靠它做冲突仲裁，不要新增重复条目。
- 向量是可选加分项：没配 `embeddingModel` 时整条链路退回关键词 + 权重，不要引入 pgvector（embedded-postgres 装不上）。向量存 JSONB/TEXT，进程内算余弦，只有 `embedding_model` 与当前模型一致才参与比较。
- 群聊记忆靠 `ai_memory_cursors` 记整理进度（群聊没有 `ai_sessions`），只沉淀条目、不产出会话摘要。

## 对话模式（日常 / 场景扮演）
- 模式的唯一真相是 `ai_sessions.chat_mode`；`ai_personas.default_chat_mode` 只在新会话创建时复制一次，改角色不会回头改已有会话。
- 两套平台规则**互斥**：`PLATFORM_RULES`（禁止动作描写）与 `PLATFORM_RULES_ROLEPLAY`（要求星号动作）。`composeChatPrompt` 按 `chatMode` 二选一，绝不叠加，否则模型会在「像真人聊天」和「演一段戏」之间摇摆。
- roleplay 下整块跳过记忆、关系与日程。**例外是接入了 World 的会话**：仍跳过 AI 现编的现实日程（`schedule-service` 在 World 会话停用，排班以 World 表为准），但必须注入 World 状态块（地点 / 活动 / 当班 / 余额）与完整时间，`【此刻】` 用 `renderTimeLine` 而不是 `ROLEPLAY_TIME_ANCHOR`。没接 World 的会话保持原样：无时间戳、不注入。
- roleplay 会话不沉淀**主角色**记忆（`compactMemoryAfterGeneration` 把水位直接推到最新，不产出摘要）。**actor 作用域（NPC）的记忆必须沉淀**，两路分开走，不能一刀切跳过；否则 NPC 永远记不住刚才发生了什么。
- roleplay 会话默认不发主动消息（`proactive-service` 在占配额之前就跳过）。**接了 World 的会话恢复主动消息**，但只发世界事件类（上班、交易、营业变动），不发闲聊。
- 分段器跳过落在 `*动作*` 内部的切点（`splitter.ts` 的 `splitsAction`），流式下未闭合的星号同样保护；否则斜体标记会被切成两半，渲染成半截星号。
- 模式只能按会话切换，**群聊不支持**：多角色剧情编排会把 `group-ai-rules.ts` 整个推翻重写。
- **角色扮演总开关**（`user_settings.roleplay_enabled`，前端 `ui.roleplayEnabled`）压过会话的 `chat_mode`：关掉后生成一律按 daily 组装、`/ai/sessions` 报 daily、切回 roleplay 的请求直接 403，但 `ai_sessions.chat_mode` **一行都不改**，重新打开就原样回到那段扮演。联动关掉 NenoWorld，并隐藏角色 / 表情包 / 动态 / 世界入口；两种模式的会话列表互不串台（关闭时只留通用助手会话，开着时反过来隐藏通用助手会话，数据不删）。

## Agent 模式（关闭扮演后的形态）
- 关掉扮演后不再选角色：`openConversation` 忽略 `personaId`，所有 AI 对话都落在通用会话上，承载者是 `ai_personas.is_assistant=1` 的容器角色（`services/assistant-service.ts`）。
- **「新对话」要真的能多开**：`openConversation({ fresh: true })` 才建新会话，不带 `fresh` 仍然复用（首页「开始新对话」与列表按钮都该带）。新建前先看最近一条是不是还没人说过话（`findEmptyAssistantConversation`），是就复用，否则连点几次会堆一串空会话。
- 新会话先用占位标题 `新对话`，首轮生成时由 `nameNewConversation` 换成用户的第一句话——列表里全叫「新对话」就挑不出东西。改名走 `conversationsRepo.update` + `writeChange` + `emitConversationUpdated`，别只改库不广播。
- 关闭扮演后主界面就是一个 Agent 客户端：导航只剩「对话」（`NavRail` 的 `items` 按模式切换，手机底栏同理），会话列表顶部是全宽「新对话」，通讯录 / 动态 / 世界整组退场，`/contacts` 也由路由守卫挡掉。
- **不要复用 `is_system=1` 的 Neno 助手当容器**：那套身份绑着禁止分段、禁止流式、只认白名单动作、不沉淀记忆，四件事都会让 Agent 模式不像对话客户端。`is_assistant` 单独一列就是为了和它解耦。
- 通用助手 `in_contacts=0`：不进通讯录、不被主动消息选中（`proactive-service` 的查询按 `in_contacts=1` 过滤），这正是「关闭扮演后不该还有角色找上门」的实现方式。
- 记忆写入在关闭扮演时走 `consolidateMemory` 的 `globalScopeOnly`：新增与 update 都落到 `scope='global'`。旧的角色私有记忆原样留着不动——读取本来就带 global，不迁移也不会丢；反过来把剧情设定复制成「用户的事实」正是 AGENTS.md 上面警告的污染。通用助手无论开关状态都只写全局记忆，不参与关系系统。
- **两种模式彻底隔离**：`GET /conversations` 在扮演开着时也要过滤掉通用助手的会话，否则它的占位标题「新对话」会混进角色列表；客户端 `conversations` store 再按 `assistantPersonaIds` 兜一层，WS 推送与本地镜像都不会串台。通用助手不接日程、表情包、GalGame 候选，`updatePersona` / `deletePersona` 直接 403，避免它被当成角色改坏。
- 通用助手创建时写 `ai_persona` change_log，客户端本地 `ai_personas` 镜像（Tauri 迁移 `0013_ai_persona_flags`）保留 `is_system / is_assistant` 两列，断网/冷启动也能按模式过滤会话；发消息前缺角色时 `resolvePersona` 会强制重拉角色表。
- 扮演开着但 `openConversation` 没带 `personaId`（切换开关的 PATCH 竞态、Agent 入口）一律兜底到通用助手，不再回「角色不存在」；关闭扮演后旧会话指向已删角色时，生成前也会兜底修回通用助手，避免 Agent 模式因为历史角色被删而聊不了。

## Neno City（World）
- 定位是**观察层 + 状态供给层**，不是第二个入口。聊天永远是主界面；场景会话可选接入 World（`ai_sessions.world_id` + `actor_id` 可空），不接的会话行为与改造前逐字一致。
- 时间与现实 **1:1**，服务端 UTC 是权威，World 存 IANA 时区（`worlds.tz`），换算走 `Intl.DateTimeFormat`。世界时间不落库、按时间戳推导，只有班次与结算落记录。
- 客观状态（价格 / 余额 / 库存 / 营业 / 成交）只由服务端决定。模型只能读工具返回，**禁止**用文本编造交易结果。
- 经济写入一律走 `world-service` 的原子事务，`world_transactions.idempotency_key` 唯一约束兜底幂等；同一次购买重放返回同一笔交易，不得二次扣款。
- 排班以 World 表为准，`schedule-service` 的 LLM 现编日程在 World 会话停用——现编作息不能当工资依据。
- 工时按**在岗区间累计**，离开工作地点暂停计时，不做惩罚性扣款；一份班次一天只算一次，防止进出刷工资。
- 排班在 `world_shifts`，当班记录在 `world_shift_sessions`（`UNIQUE(shift_id, day_key)`）。到点由 `reconcileActorShifts` 自动带人到岗并开计时，离开或窗口结束就封账，工资走 `world_transactions` 的 `wage` 流水，幂等键 `wage:{shiftId}:{dayKey}`。读路径（地图、上下文）与每分钟的 `world-scheduler` 都会触发对齐；**不要**改成逐 tick 模拟。
- World Action 走 `services/world-tools.ts` 的独立 toolset，在 `runToolLoop` 与连接器工具集合并；**不受连接器开关影响**（连接器可插拔，World 是核心功能）。上下文是 `worldId / conversationId / actorId`，不是 `ownerId`。
- NPC 是独立实体（`world_npcs`），不复用 `ai_personas`，避免污染角色选择器与记忆作用域。NPC 只能用自己的人设说话，模型走 World 级默认服务商。
- NPC 顾客是**规则**，不是模型：`runNpcCustomers` 每个 10 分钟槽最多卖一件，幂等键 `npc-sale:{businessId}:{dayKey}:{slot}`。不要给它加 LLM 调用——世界在没人看着的时候也要能跑。
- 跨会话传播靠 `world_events` + `world_event_witnesses`，**不要**拿 messages 表当传播介质。远处 NPC 没有 witness 记录就不知道发生过什么。
- World 上下文**分两块，别混**：`buildWorldAtlas` 出「城镇概览」（地方 / 店铺卖什么 / 居民与归属），世界内不随时间变，插在世界状态之前吃前缀缓存；`buildWorldContext` 出「世界状态」（你此刻在哪、在做什么、余额、在场的人、最近事件），每轮都变，放请求末尾。**地名与人名只能来自概览**——把地点清单塞进状态块会让前缀每轮失效，只塞状态又会让角色连"河岸咖啡"都没见过（这正是早期版本的病根）。
- 聊天里「去某地」必须走工具：`move_to_location` → `moveWithCompanion`。同行者只有**移动前就在同一地点、且没在上班**时才一起过去；当班的角色留在岗位上。工具描述里写死"用户表示要前往某处时必须调用，不要只用文字假装到了"。
- **位置不能只靠模型**：`applyMoveIntent`（`shared/src/world/intent.ts` 的 `detectMoveTarget`）在生成上下文之前用规则判一次去意，命中就直接移动。判据是「动词 + 地名/口语简称」，且前面不能是否定词；「回家」是唯一允许的单字别名。模型愿意调工具仍优先，两边撞车靠 `moveWithCompanion` 的「已在该地点就跳过」保持幂等。**不要**把它改回「只在模型调工具时才移动」——实测模型会嘴上答应但不动位置。
- 场景里用户本人的 Actor 身份标成「和你聊天的人」，不要写成「镇上的住客」——角色得先认出对面是谁。
- 主角色不因为"主聊天对象"就获得全 World 信息；一轮里被 @ 的 NPC 先应答，参与者数量有硬上限，不允许 NPC 之间无限对话。


## 服务端数据库（PostgreSQL）
- 服务端主库是 PostgreSQL（pg 驱动 + Pool），连接串走 `DATABASE_URL`；repo/service 层全部异步，事务用 `withTx(db, async (tx) => ...)`，**闭包内查询必须传 tx**，传外层 Pool 会脱离事务导致并发数据错乱。
- SQL 保持 `?` 占位符写法，由 db/index.ts 的 all/one/run helper 自动转 `$n`；不要手写 `$1`。
- 全文搜索不用 PG 原生 tsvector，走 `pg_trgm` GIN 索引加速的 `ILIKE`（迁移 0007）；用户可见的搜索一律 ILIKE，不用 LIKE。
- 测试用 embedded-postgres（test/global-pg.ts，端口 54329）拉起内嵌 PG，每个测试文件一个独立数据库；新测试文件建库前先在 test 目录放好，命名冲突时改 global-pg 的派生规则。
- 历史数据迁移脚本：`apps/server/scripts/migrate-sqlite-to-pg.mjs`（旧 SQLite 库 → 新 PG 库，只对空库跑一次）。
- `INTEGER` 列在 PG 里是 32 位，毫秒时间戳必须用 `BIGINT`；pg 的 int8 已在 db/index.ts 统一解析回 number。
- 迁移按文件名排序执行，`schema_migrations.version` 存的是完整文件名（去掉 `.sql`）：新增迁移必须取一个未被占用的四位编号，编号重复只会在启动时打告警，实际先后取决于文件名后缀，不能依赖。已发布过的迁移不要改名——改名等于换 version，会在老库上重跑一遍，SQL 必须写成幂等（`IF NOT EXISTS`）才能扛住。

## AI 服务商多 Key
- 密钥只存在 `ai_provider_keys` 表，`ai_providers.api_key_enc` 已由迁移 0051 置空，只作旧数据兜底读取。别再往服务商行上写密钥。
- 每把 Key 有自己的 `models_json` 绑定列表与 `priority`：显式绑定该模型的 Key 排在兜底 Key（绑定为空）之前，组内按 `priority` 升序、`last_used_at` 升序（同优先级就是轮转）。
- 选 Key 的唯一入口是 `resolveProviderApiKeys(db, provider, model)`；发起请求一律用 `withProviderKey(db, provider, model, run)`，它在 401/403/408/425/429 与 5xx 时自动换下一把。不要绕过去直接读密钥。
- 流式调用换 Key 前必须确认还没吐过字（`runToolLoop` 里的 `emitted`），否则用户会看到两遍开头。
- `models_json` 为空数组代表兜底全部模型；Ollama 这类无密钥端点会拿到一个空密钥候选，不要因为「没有 Key」阻断请求。
- 按 Key 拉模型列表走 `POST /ai/providers/:id/keys/:keyId/models`（admin 同名接口在 `/admin` 下）：拉到什么就写进这把 Key 的绑定，拉不到保留原绑定。
- 设置页与服务商保存用整体替换语义：`keys` 传数组即替换全部 Key，带 `id` 的更新、没有 `id` 的新建、不在数组里的软删；`apiKey` 留空表示沿用旧密文。

## 安卓工程
- `apps/desktop/src-tauri/gen/android` 大部分由 Tauri 生成后忽略，只有五个文件手工维护并纳入版本管理：`app/build.gradle.kts`、`app/src/main/AndroidManifest.xml`、`app/src/main/java/com/nenochat/app/MainActivity.kt`、`app/src/main/java/com/nenochat/app/MobileNotifications.kt`、`app/src/main/java/com/nenochat/app/UpdateInstaller.kt`（后四个因位于被忽略的深层目录，用 `git add -f` 跟踪）。
- 任何 `tauri android init` 都会重建整个工程并覆盖上面五个文件，执行后必须从 git 还原，否则会丢掉局域网权限声明、权限桥、边到边布局、通知渠道、后台保活服务与应用内更新能力。`release-build.yml` 里的还原清单要同步更新。
- `tauri android init` 还会写入 Tauri 默认启动图标：还原五个文件后必须运行 `tauri icon src-tauri/icons/icon-manifest.json` 重新生成 mipmap，并删除 `res/drawable/ic_launcher_background.xml` 与 `res/drawable-v24/ic_launcher_foreground.xml`，否则安装后显示默认机器人图标。品牌源图在 `icons/brand-source.jpg`，改动后用 `python apps/desktop/scripts/generate-icon-assets.py` 更新清单资源。
- 手机端通知不走 `tauri-plugin-notification`：插件建的是低重要性渠道（无横幅、无声音），拿不到角标，也无法自定义渠道。通知一律经 `NenoNotify` 桥交给 `MobileNotifications` 用 NotificationCompat 发；JS 侧在 `platform/system-notification.ts` 里按 `NenoNotify` 是否存在分流，桌面端仍走插件。
- 后台保活是 `NotificationKeepAliveService`（`foregroundServiceType="specialUse"`）。用 specialUse 而不是 dataSync，是因为 Android 15 给 dataSync 加了每天 6 小时的配额；本应用不上 Play，无需审核理由。
- 前台/后台判定必须看 Activity 生命周期（`onResume`/`onPause` 推给 `window.__nenoAppState`），不能信 WebView 的 `isFocused()`：退到后台它仍可能返回 true，会把后台消息误判成「正在看」而吞掉通知。

## 应用内更新
- 版本检测**不读任何清单文件**：直接请求 `https://api.github.com/repos/SodaCodeSave/NenoChat/releases/latest`，从 `tag_name` 拿版本、`body` 拿说明、`assets` 挑安装包，`digest` 就是 Android 的 sha256。解析在 `platform/update/releases.ts`，镜像测速与 URL 改写在同一目录的 `mirrors.ts`。
- 桌面端的签名校验与安装仍交给 `tauri-plugin-updater`：客户端下载同名 `<安装包>.sig` 资产，把版本、说明、镜像化后的下载地址和签名内容拼成 `restore_update` 需要的对象。这个对象只在内存里存在，不落盘。
- 镜像形如 `https://gh-proxy.com/`，拼接在原始 GitHub 地址前面，**只作用于安装包与 .sig 下载**；`api.github.com` 大多不被镜像代理（`ghfast.top` 直接 403，`gh-proxy.com` 可以），所以检测永远先直连，失败才逐个试镜像。
- 所有网络请求走原生侧（Rust `update_fetch` / Android `HttpURLConnection`）：GitHub 的 `release-assets.githubusercontent.com` 不带 `Access-Control-Allow-Origin`，WebView fetch 会挂。**不要改成前端 fetch**。
- CI 必须把 `*.exe.sig` / `*.AppImage.sig` 一起上传，否则新版客户端会因为「缺少签名文件」拒绝安装。
- `latest.json` / `latest-integrated.json` 现在是老客户端的兼容产物，新客户端不读；删掉之前先确认线上版本都已升级。
- Android 覆盖安装依赖签名一致：CI 必须配好 `ANDROID_KEY_*` secrets，否则 debug key 每次构建都变，新包装不上去。
- 新增的镜像要在 `mirrors.ts` 的 `BUILTIN_MIRRORS` 里登记，测速失败会自动回退直连，直连永远排在候选最后。

## RSS 素材池
- 定位是**话题供给**，不是消息源：抓到的内容全躺在 `rss_items`，只有 `proactive-service` 组装提示词时读出来，以「标题 + 摘要」塞进 user 尾行。**任何时候都不许把源名、链接、原文写进消息正文**。
- 模型靠回复末尾的 `[[topic:N]]` 记账，服务端用 `extractTopicMarker` 剥掉再分段，缺失时按第一条算。不要在正文里保留任何 `[[topic:]]` 痕迹。
- 模型被判「都不合适」时回 `SKIP`，这次开口记成 `skipped/no_topic_fit`：不消耗素材（仍为 `new`），只作废当天的这一格配额。宁可少说一句也不要尬聊。
- 首拉入库的条目状态是 `baseline`，永远不参与挑选——否则刚加完源就会拿旧闻开口。只有后续新条目才是 `new`。
- 保鲜窗口 24 小时（`RSS_DEFAULTS.topicFreshHours`），超窗的条目标 `expired` 并在 72 小时后删除。候选按发布时间倒序，一次最多给 3 条。
- RSS 连接器是整套功能的**总开关**：`listDueFeeds` 与 `pickTopicItems` 都带 `EXISTS (connectors … type='rsshub' AND enabled=1)`，停用连接器后既不抓也不再供话题。别只在前端隐藏。
- 轮询是「一个全局 cron（5 分钟）+ 每源 `next_due_at`」，不要改成每源一个定时器。失败按 2 的幂退避，最多 8 倍间隔。
- 解析器要同时吃 RSS 2.0 / Atom / RDF，去重键按 `guid → link → 标题时间哈希` 三级兜底。别自己写正则解析 XML。

## 连接器插件
- 连接器已经插件化：内置 4 个（`bilibili` / `heweather` / `mimo` / `rsshub`）与外部导入的插件走同一套 `ConnectorRuntime` 接口，定义在 `apps/server/src/connectors/types.ts`。新增类型**不要**再往 `connector-service` 里加 `if (type === ...)` 分支，写一个运行时注册进 `connectors/registry`。
- 网页搜索**不属于连接器**：单独一张 `web_search_settings`（按 ownerId 一行，单选一家服务商），三家 DeepSeek / Tavily / SearXNG 走 `services/web-search-service.ts`，迁移见 `0075_web_search.sql`。AI 侧的工具名沿用 `connector_web_search` / `connector_open_webpage`，由 `web-search-bridge.ts` 并进 `connector-tools` / `connector-context`，不要改工具名。
- 内置实现留在 `services/connector-builtins.ts`，只做「现有 service 函数的薄封装」，保证行为逐字不变；配置归一化与凭据校验也放在适配器里，不要上移到核心。
- 外部插件**必须跑在沙箱子进程**里，不允许再退回进程内 `import()`：`connectors/sandbox.ts` 用 `node --permission --allow-fs-read=<插件目录>` 启动，文件读写、`child_process`、`worker_threads`、`process.binding`、原生插件全部在运行时层被拒；runner 里再叠一层模块解析钩子封 `node:*`、删 `globalThis.fetch`、覆盖 `process.kill`。要加能力只能通过 ctx，别开 `--allow-fs-write`。
- 关闭开关必须同时停止加载与执行，不能只拦导入接口。
- 磁盘是清单的唯一真相：`<DATA_DIR>/connectors/<id>/connector.json` + 入口文件；`connector_plugins` 表只是索引（列目录与记录 `last_error`），不要在表里存代码或凭据。
- 清单校验统一走 `packages/shared/src/connectors/spec.ts` 的 `ConnectorManifestSchema`：`apiVersion` 必须精确匹配，关键词模式必须声明 `readMessage`，配置键与凭据键不能重名（否则密钥会明文下发客户端）。
- 外部插件的工具名一律带命名空间 `connector_<插件 id>_<工具名>`，历史工具名（`connector_web_search` / `connector_open_webpage` 等）不能改动，动了下游模型侧的工具调用全废。
- 插件加载失败只记录 `status=error` + `last_error`，绝不允许让 `initConnectorRuntime` 抛出中断启动。
- 每次插件调用都是一个一次性子进程：模块级状态不跨调用保留，`dispose` 不会被调用。runner 源码以字符串常量放在 `connectors/sandbox/runner-source.ts`，启动时写到 `<DATA_DIR>/connectors/.runner/`——**不要改成独立文件打进包里**，那样 esbuild 单文件产物会找不到它。
- 新增配置项时同步 `spec.ts` 的字段表与 `docs/connector-plugins.md`，那份文档是插件作者的唯一依据。
