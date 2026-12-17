# DESIGN.md

界面审美规则。改完界面先对照这里自查；用户纠正过的写进来，同一件事不说第二遍。

## 排版密度

- **小字号保留 11px 密度**（2026-11 用户确认）：聊天气泡时间戳、徽标、侧栏标签等元信息可以用 10–11.5px，不强制提到 12px。这是刻意做的 Discord/QQ 式原生聊天密度，不要"统一最小 12px"。
  - 原因：信息密度是本项目的视觉取向，全部放大反而破坏原生聊天 App 的观感。
  - 新文字仍要克制：同一屏内别引入新的字号档位，优先复用现有的 11 / 12 / 13 / 13.5px。
- **字号只有这些档**（2026-12 收敛）：元信息 10 / 11，次要 12，正文 13 / 13.5，放大正文 15，页面标题 16 / 18 / 19 / 21，展示数字 24 / 28。
  - 不存在 11.5px 与 12.5px：半个像素的差异肉眼分辨不出，只会让层级变成噪音。要更小用 11，要更大用 13。
  - body 基准是 14px，但正文字号一律显式写 13 或 13.5；14 只留给确实需要压过正文一档的场合。


## 文案

- 说明小字删掉不少信息的就删：不用写「点击开始聊天」这类把交互方式念出来的填充句。
- 标题下的描述行（如「账号与通用 / 管理个人资料、账号信息与登录状态」）不要复述下方卡片标题；描述数据可以保留给设置搜索用，但不渲染。
- 同一件事只说一遍：设置项的行标签、说明和右侧按钮不要三重重复（「退出登录」出现一次就够）。
- 空态提示里不放装饰符号（✦、✨），说清动作即可。

## 色彩与组件

- 以黑白灰为底，颜色留给内容、强调色和危险操作；不加渐变、毛玻璃装饰、霓虹边（移动端底栏滚动穿透的轻微 blur 属功能性，可保留）。
- **不画边框**：层级只靠 1%–3% 的明度差分。浅色 `#fcfcfb` 画布 / `#f5f5f3` 次级面 / `#eceae5` 控件底 / `#efedea` 侧栏；暗色 `#151515` / `#1a1a19` / `#20201e`，侧栏 `#0b0b0a`。底色不用纯黑与纯白，只有输入框这类前景面用纯白（`--field-bg`），靠软投影浮起来；`--border` 只留一条几乎看不见的分界给旧的 `border-line` 兜底。
- **卡片靠底色差区分，不靠描边**（2026-12 定）：一级卡片（页面底 `--surface` 上）就是 `rounded-xl bg-surface-2` + 无描边，参照 `components/ui/form/SettingsCard.vue`。整组列表同理，用「一个 `bg-surface-2` 容器 + 项间 `border-t border-line`」做分组，不要每项各画一圈。
  - `border border-line` 配 `bg-surface` 等于什么都没画：两者只差 1%，卡片边界实际不可见。这种写法已经清掉，不要写回去。
  - 卡片悬停用 `bg-surface-3`（或明度提亮），不要 `hover:border-accent`。只有「等用户处理」这类需要抢注意力的块才允许 `bg-accent-soft` / `border-accent/30`。
  - **往上一层的子卡用 `bg-raised`，不要用 `bg-surface`**：`--surface` 和 `--surface-2` 的明暗方向在浅色和暗色下是相反的（浅色里 `surface` 更亮，暗色里更暗），拿它当「提亮一档」在暗色下会变成凹陷。`--raised` 是专为此设的前景面（浅色纯白 / 暗色 `#20201e`），两套主题都是浮起方向。例：`AiSettings` 里 `SettingsCard` 内部的子卡。

- **浅色底跟着主题色染色**：彩度压到 1% 上下，只换色相不换明度阶梯（`surface` 0.99 → `selected` 0.89），所以层级差与正文对比度都不变。Claude 与背景图取色失败时落在上面那套中性暖灰；暗色一律不染色，深底叠色相会发浑。
- 输入框聚焦不加 outline，套一圈灰环（`--field-ring`）并把投影加重一档（`--field-shadow-focus`）；手写 input/textarea 一律套 `.field-shell`，不要再写 `focus:border-accent`。
- 暗色下整套字重降 40（`.dark` 覆盖 `--font-weight-*`：360 / 460 / 560 / 660），浅色字压在深底上会发胖。
- **动效分层**（2026-12 放宽）：高频微反馈克制，结构转场与列表重排允许明显的物理过渡；仍不加漂浮、循环等纯装饰动画。
  - 微反馈（spinner、骨架屏、轻提示）：100–180ms，位移不超过 4px，只动 `opacity` / `transform`，不动宽高与布局。
  - 结构转场：一级导航之间走 `nav-forward` / `nav-back`（180ms、位移 8px、方向按导航层级），设置分区切换走 `section-swap`（160ms、位移 4px）。曲线统一 `--ease-page`（`cubic-bezier(0.22, 1, 0.36, 1)`）；只做进入动画，离开直接替换，不让两整页同时在屏上。
  - 列表重排：会话置顶 / 新消息上移走 FLIP（WAAPI 只动 `transform`，`--dur-reorder` 260ms，同一条 `--ease-page`），不走回弹，避免多行同时晃；侧栏与底栏的选中指示器用独立高亮块滑动（`--ease-spring-firm`）。
  - 交互反馈：消息收发入场走 iMessage / WhatsApp 风格（发出从右侧 60px 滑入、收到从左侧 60px 滑入，整行 480ms `--ease-msg-spring`；正文容器以底角为锚点用 `--ease-spring-soft` 从 0.84/0.86 弹到 1）；回到底部按钮 `float-pop`；输入框发送按钮四态用 `send-slot` 叠在同一格里交叉淡入（缩小旋出 → 弹入）；附件 `attach-pop`；未读徽标 `badge-bump`。
  - 手机端：小屏页面转场位移放宽到 28px / 200ms；底栏选中位有 `.tab-pill` 滑动高亮底，图标选中抬起、按下收缩；底栏随页面切换 `tabbar-drop` 整条滑入滑出，主内容底部留白同步过渡；成员抽屉收起 `translate-x-full`、长按面板 `translate-y-full` 下滑，面板条目 `.sheet-item` 依次浮起；会话条目、搜索结果、成员列表等触控目标按下轻微缩放。
  - 列表滑动选中：会话列表激活项用 `.conv-indicator` 独立高亮层，按激活项矩形 `translate3d` 滑动（配色跟随「会话选中样式」设置）；角色编辑左侧目录、设置页左侧目录共用同款指示块；切换后激活行不再自带底色，由指示块承担。
  - 桌面端导航与补全：会话头部对话模式切换用 `.mode-thumb` 滑动高亮底；侧栏与设置导航、通讯录操作按钮加 `press`；设置搜索结果错峰入场；通讯录备注输入、服务器信息块 `animate-rise-in`；账号保存状态 `fade` 切换；网络搜索、外部 IM、MCP 技能/服务器卡片 `stagger-rise`；表情/贴纸面板切换浮入，格子 `tile-tap` 悬停放大、按下回缩。
  - 桌面设置与细节：会话筛选高亮底 `.filter-thumb` 滑动，会话置顶按钮悬停渐显；模型选择器与手填输入 `field-swap` 切换；表单错误 `animate-rise-in`；连接器、贴纸、模式说明、语音服务商、存储分类列表 `stagger-rise`；扫码面板、手机配对二维码与更新结果 `animate-rise-in`；调试行展开用行高过渡、箭头旋转、复制 `.copy-pop`，上下文水位条宽度过渡。
  - 设置与控件：统计柱状图 `.bar-grow` 从底部长出并按列错峰；窗口档位滑杆填充 `.slider-fill` 换档 320ms `--ease-page` 缓动，白色圆钮 `.preset-thumb` 位置缓动、悬停与按下轻弹，档位节点 `.preset-dot` 点亮时弹簧放大；换档文字 `animate-rise-in`；基础 / 高级切换用 `.segmented-thumb` 滑动底块；复制成功 `.copy-pop` 轻弹；保存状态条与浮层用弹簧缓出。
  - 服务商卡片切换：网络搜索与语音生成/识别的服务商卡片用 `.pick-indicator` 独立高亮层（强调色边框 + 半透明底色），按选中卡片矩形 `translate3d` 滑动，点击不再缩放弹一下；两者共用 `useSlidingIndicator`。
  - 列表与结果：搜索面板结果、转发目标、统计榜单按 `--i` 错峰 `stagger-rise`；引导步骤、截图结果、成员资料入场 `animate-rise-in`；上传遮罩 `fade`，错误提示 `animate-shake`。
  - 会话周边：引用 / 编辑 / 上传 / 录音提示条用 `.composer-bar-in` 从输入区升起；录音按钮 `rec-pulse` 外圈涟漪；会话标题切换 `title-swap`、普通头部与多选条切换 `header-swap`；会话内搜索 `search-drop`；桌面成员栏 `panel-slide` 挤出 / 收起宽度；点赞成功 `like-bump` 弹一下，置顶列表 `stagger-rise` 错峰。
  - 浮层与控件：对话框 / 右键菜单 / 下拉面板统一 `pop-in`（`--dur-pop` 170ms，`scale 0.96→1`，菜单以光标或锚点位置作 `transform-origin`；Select 与全局模型选择器的下拉内容挂 `pop-state` 并按 reka 暴露的 content 原点缩放，触发器箭头随展开旋转）；开关滑块用 `--ease-spring-soft` 过渡；Tabs 下划线走 `.tabs-indicator`、Segmented 选中块走 `.segmented-thumb`，按按钮实际矩形滑动；侧栏展开收起时内容用 `.sidebar-slide` 平移淡出，不硬裁切。
  - 页面与列表入场：卡片与分区挂 `.enter-rise`（`--dur-list` 220ms 上浮 6px 淡入）；列表项挂 `.stagger-rise` 并用 `--i` 错峰（`--stagger-list` 28ms，封顶 6 项），首页入口与最近会话、通讯录、动态、世界列表、设置卡片、记忆与日程条目、地图地点块都走这套。首次运行步骤、登录/注册切换走 `animate-rise-in` / `section-swap`，表单报错 `animate-shake`。
  - 通用按下反馈：按钮统一挂 `.press`（`:active` 收缩到 0.96，松手回位）。
  - 条件区块与细节补全：生图触发词与外显策略、免打扰时段、主动消息预览与启用区、角色旧版格式提示与迁移条等 `v-if` 区块挂 `animate-rise-in`，兴趣标签 `stagger-rise`，调试行与链接标题 `animate-fade-in`，输入框密码切换按钮加 `press`，引导页背景光晕 `.bare-glow` 缓慢漂移。
  - 提示与横幅：会话轻提示 `toast-pop`（淡入 + 上移 8px + scale 0.94），离线横幅 `banner-drop` 展开 / 收起 `max-height`，不让整条栏瞬间顶下来。
  - 主题切换：`setTheme` / `setAccent` / `setDensity` / `setFontScale` 走 View Transitions API 整页交叉淡变（`::view-transition-old/new(root)` 240ms `--ease-page`）；浏览器不支持或减少动效时直接切，取色器连续拖动不套淡变。
  - 图片预览：点开时用 WAAPI 从缩略图矩形放大到预览尺寸（FLIP 式缩放平移，`--dur-reorder` 260ms），关闭反向缩回；缩放拖拽仍交给 `useImageZoom`。
  - 消息互动：hover 操作条上浮淡入；代码块复制成功按钮轻弹并变成功色；引用跳转落点用 `.msg-flash` 从强调色淡回透明。
  - World 地图：人物圆点用 `transform` 260ms 平移（`map-dot`），新出现的圆点 `map-dot-in` 弹性 pop，地点描边 `map-location` 只做颜色与 hover 轻微放大，营业状态 `map-status` 只做颜色过渡；点击地点时 `.map-camera` 整组以 `--dur-camera` 420ms 平移到该地点，侧栏卡片用 `panel-stagger` 错峰入场（每项 30ms，封顶 150ms）。
  - 例外是带物理感的点击反馈：拖拽遮罩用过阻尼弹簧（1200/80，零回弹），点赞与对勾用欠阻尼（380/18，收尾微弹一次）。曲线是 `index.css` 里的 `--ease-spring-firm` / `--ease-spring-soft`，改参数要重新采样 `linear()`，不要手调 cubic-bezier。
  - 统一用 `index.css` 里现成的类（`animate-fade-in` / `animate-rise-in` / `animate-sheet-up` / `animate-sheet-side` 及上列各类）；不要再写裸 keyframes 或内联 animation。
  - 新消息入场分收发两套：自己发出的挂 `.msg-enter-send`（从右侧 60px 飞入），别人发来的挂 `.msg-enter-receive`（从左侧 60px 飞入），480ms `--ease-msg-spring`（欠阻尼，峰值约 1.068），淡入压到 120–130ms 让滑入过程看得见；正文容器 `[data-message-content]` 再叠一层 `scale(0.84/0.86→1)`，锚点贴自己一侧的底角，走 `--ease-spring-soft` 回弹。流式气泡逐字演过的消息落库后（`consumeStreamedMessage`）不重播整行入场，只有整句一次到货才播。消息列表是虚拟滚动，动画只能按「新到的行」临时触发（`MessageList` 的 `freshKeys`，640ms 后清掉），挂整行上会随滚动反复重播；自己发的行用 `clientNonce` 作稳定标识，乐观行转正换 id 时不重播。
  - 图片（头像、附件、贴纸、链接封面）统一 `.img-fade` + `data-loaded`，加载完淡入；不要留占位跳动。
  - 首屏加载用骨架屏（`Skeleton.vue` + `.skeleton`），不做扫光渐变。
  - 所有动效必须能被「减少动效」开关关掉。CSS 之外的滚动（`scrollTo` / `scrollIntoView` 的 `smooth`）CSS 拦不住，要用 `composables/motion.ts` 判断。
- 图标统一走 `Icon` 组件一套，正文和按钮里不放 emoji。

## 布局

- **聊天区有阅读列宽**：消息列与输入框共用 `--chat-col`（820px，`max-w-[var(--chat-col)]` + 居中）。气泡用的是百分比宽度，列宽不收窄时，2560px 屏上一段正文能横跨 1900px，读不下去。改列宽只改 `index.css` 的 `--chat-col`，两处自动跟着走。
- **断点按内容能不能站住来定，不按设备种类**：两栏布局（动态页左右分栏）从 `lg`（1024）起，`md`（768）区间保持单栏；三栏布局（设置页导航 + 正文 + 页内目录）的第三栏从 `xl`（1280）起，1024–1279 让宽度给正文。
  - 判据：剩下的正文宽度不能低于内容区上限的 70%。设置页 1024px 上三栏只剩 560px，比 `max-w-[880px]` 窄掉三分之一，所以目录必须等宽屏。
- **冷启动落回上次的会话**（`app/last-conversation.ts`）：桌面端有记录就直接进 `/c/:id`，没记录才留在首页空态。手机端不跳——那边首页就是会话列表，跳过去等于跳过列表。落点必须在解除加载态之前定好，否则首页会先闪一帧再跳走。

## 输入框

两种外观并存，按场景分工，**不要互相迁移**（2026-12 用户确认）。

- **扁平描边**：`border border-line bg-surface-2` + `focus:border-accent`。嵌在内容流里的一行输入用它——搜索框、内联改名、评论框、连接地址。
  - 例：`ContactsView` 的联系人搜索与备注、`ConversationSettingsView` 的字段、`MomentsView` 的评论框、`SetupView` 的服务器地址与账号。
- **软投影浮起**：套 `.field-shell`，前景底色 + `--field-shadow`，聚焦时换成 `--field-ring` 灰环并加重投影。表单主体与聊天输入用它。
  - 例：设置页的 `TextInput` / `Textarea` 组件、消息输入框、会话搜索。

判断标准只有一条：**这个输入框是不是这一块的主体**。是主体就浮起来，只是内容流里的一行就扁平描边。新写输入框先选一种，不要引入第三种写法。`.field-shell` 的阴影、焦点环全在 `index.css`，调参只改那一处。

## 排版细节

- 流式出字：单字 260ms 从 `blur(10px)` 经中间挡落到清晰（45% 处仍是 `blur(5px)`、`opacity .78`），缓动 `cubic-bezier(0.2, 0.6, 0.3, 1)`，相邻字错开 24ms，总错开时长封顶 160ms。只给新出的字和仍在淡入的字播动画，已经稳定的字不重播；拉丁单词整体成块，不要拆到字母。
  - 生成中**不画闪烁光标**，模糊出字本身就是生成中的反馈；加光标会在快速输出时被看成「光标打字」。
  - Markdown 路径每帧用 `v-html` 整段重建，仍在淡入的字必须原样重新包回来并用负的 `animation-delay` 续播（`stream-reveal.ts` 的 pending 队列）。只包这一帧新增的字，模糊会被下一帧重写清掉，输出越快越看不到模糊。
- 行内图标 `vertical-align: -0.125em`（`.inline-icon`，`Icon` 组件已内置）；数字统一 `tabular-nums`（`body` 上已设），流式输出与计时不会左右抖。
- 正文 `text-wrap: pretty`，段落收尾不留孤字。
- 折叠一律 `grid-template-rows: 0fr → 1fr` 过渡，不要用 JS 量高度。
- 复制类反馈带对勾，2.5s 后自动淡出恢复；其它轻提示 1.8s。
