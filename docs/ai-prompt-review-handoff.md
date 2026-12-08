# AI 系统提示词审查交接单

日期：2026-12-08
范围：`packages/shared/src/ai/prompt.ts`、`packages/shared/src/ai/sticker-markers.ts`、`packages/shared/src/ai/voice-markers.ts`、`packages/shared/src/constants.ts`、`apps/server/src/services/ai-service.ts`、`apps/server/src/services/group-ai-service.ts`、`apps/server/src/services/reply-suggestion-service.ts`
状态：**只完成审查，未改任何代码**。本文件是给下一个 agent 的施工说明，自包含，不依赖任何历史对话。

---

## 零、施工前必读的约束

1. `AGENTS.md` 规定：**每次改动完成后必须创建一个对应的 Git commit**；**每次改动后必须编写或更新相关测试，交付前所有测试与验证全部通过**。建议一个任务一个 commit，不要合并。
2. 注释只写「这段代码是干什么的」，**不要把「本次改动」「修复了 XX 问题」写进注释**。
3. 源码是 **CRLF**。测试里做源码文本断言（`?raw`）时不要写死 `\n`。
4. **前缀缓存不变式**：`prompt.ts` 的块顺序是刻意的——稳定块（规则 / 人设 / 示例 / 画像 / 摘要 / 常驻记忆 / 表情包 / 日程）必须在历史之前，易变块（历史后指令 / 相关记忆 / 连接器资料 / 网页正文 / 【此刻】）必须在整个请求最末尾。任何改动不要破坏 `prompt.test.ts` 里「连续两轮提示词前缀字节级一致」的回归测试。
5. **不要改已发布的数据库迁移**；本单所有任务都不涉及 schema 变更（序号化方案若需落库映射，优先做成请求内映射，见 P1-1）。
6. 工作区里 `package.json`（含 `test:website`）与 `website/` 是用户预存的未提交内容，**不要纳入提交、不要还原**。
7. 表情包授权有两条口径必须保持一致：`aiStickerOptionsForPersona`（提示词清单）与 `aiEnabledStickerIds`（落库校验）。改清单结构时两处一起改，否则会出现「模型能看见但落库被判无效」。

---

## 一、审查结论摘要

| # | 问题 | 级别 | 定位 |
|---|---|---|---|
| 1 | 历史里的表情消息被渲染成「（发了一个表情包）」正文，污染模型输出 | P0 | `prompt.ts:244-247` + `prompt.ts:702-708` |
| 2 | `replace` 模式下「对方叫什么」随全局提示词一起消失 | P1 | `prompt.ts:217-219`、`prompt.ts:571-576` |
| 3 | 语音块 / 技能目录被追加在【此刻】之后，永不进前缀缓存 | P1 | `ai-service.ts:1978`、`ai-service.ts:1984` |
| 4 | 表情包块无 token 预算、无截断、不计入 `parts`，最坏 7.4k token | P1 | `sticker-markers.ts:71-92`、`constants.ts:160-180` |
| 5 | 预览（`parts`）与真实请求不一致 | P1 | `prompt.ts:806`、`ai-service.ts:954-961` |
| 6 | persona 子预算 0.68 + 0.39 = 1.07 > 1.0，尾部被静默截断 | P2 | `constants.ts:167-168`、`prompt.ts:592` |
| 7 | `{{date}}` 用服务端时区，与 `localTime` 可能差一天 | P2 | `prompt.ts:977 / 1110 / 1254 / 1305` |
| 8 | 广场提示词缺时间基准 | P2 | `buildMomentCommentPrompt` / `buildMomentPostPrompt` |
| 9 | 「不要 Markdown」重复三次；时间基准 216 token 可瘦身 | P2 | `prompt.ts:142 / 1017 / 1155`、`prompt.ts:151-159` |
| 10 | 记忆压缩提示词的 JSON 模板不是合法 JSON | P2 | `prompt.ts:906` |
| 11 | 群聊历史里表情消息变成空行 | P2 | `group-ai-service.ts:381` |
| 12 | `renderPersonaMessage` 里 `fillPlaceholders` 重复计算两次 | P2 | `prompt.ts:455-461` |
| 13 | `stickerNoteOf` / `historyImageNote` 零测试覆盖 | P0 | `prompt.test.ts` |

---

## 二、现状速查（关键代码原文）

### 2.1 表情包系统块（`packages/shared/src/ai/sticker-markers.ts:71-92`）

```ts
/** 提示词里最多列多少个表情，防止清单挤占对话上下文 */
const MAX_STICKER_OPTIONS = 60

export function renderStickerBlock(options: StickerOption[]): string {
  if (options.length === 0) return ''
  const lines = options
    .slice(0, MAX_STICKER_OPTIONS)
    .map((option) => `- [[sticker:${option.id}]]：${option.tags.join('、')}`)
  return [
    '【表情包】',
    '你可以发下面这些表情包，每个表情有一个编号：',
    ...lines,
    '使用规则：',
    '- 想发表情包时，把它的标记原样写在回复里，系统会自动转成表情消息。',
    '- 一条回复最多写一个标记，多余的会被忽略。',
    '- 只在情绪真的很合适时才发，大多数回复不需要表情包。',
    '- 不要编造清单里没有的编号，不要解释你在发表情，标记前后的文字照常写。',
  ].join('\n')
}
```

清单为空时返回空串，**系统提示词侧没有残留**。

### 2.2 历史注记（`packages/shared/src/ai/prompt.ts:244-247`）—— P0 问题源

```ts
function stickerNoteOf(message: Message): string | null {
  if (message.type !== 'sticker') return null
  return message.content.trim() ? `（发了表情包：${message.content.trim()}）` : '（发了一个表情包）'
}
```

调用点 `prompt.ts:702-708`，对历史里每一条消息无条件调用，**不判断表情包是否授权**。

### 2.3 图片注记（`prompt.ts:253-263`）—— 同类风险

`historyImageNote` 产出 `（发送了一张图片）` / `（这条消息带了图片：…）`，同样可能被模型模仿成文本。

### 2.4 表情消息的 content 恒为空

- AI 发的表情：`apps/server/src/services/ai-service.ts:1264-1273`，`content: ''`
- 用户手动发的表情：`apps/desktop/src/views/ConversationView.vue:461-467`，`content: ''`

所以历史里表情消息一律走 `（发了一个表情包）` 分支。

### 2.5 污染链路

1. AI 自己的表情消息在历史里变成一条 `role: 'assistant'`、正文恰好是「（发了一个表情包）」的消息 → 等于给模型一个 few-shot 示范。
2. 用户手动发的表情走同一分支。
3. 模型一旦把这句话当文本输出，它按普通文字消息落库，下一轮原样回灌 → 自增强。
4. **关掉「允许 AI 使用」、删掉表情包都清不掉**，只有等它滑出历史窗口。
5. 授权开关（`aiStickerOptionsForPersona` / `aiEnabledStickerIds`，`ai-service.ts:2608-2622`）只影响清单块和 `extractStickerMarker` 的落库解析，**对历史注记毫无约束**。

### 2.6 其它占位符

| 位置 | 注入文本 |
|---|---|
| `ai-service.ts:1815` | `[语音]（暂无转写）` |
| `reply-suggestion-service.ts:56` | `[图片]` / `[表情]` |
| `packages/shared/src/notifications/rules.ts:121` | `[表情]` |

---

## 三、任务清单

### P0-1 助手自己的表情消息不进历史

- **现状**：AI 表情消息作为 assistant 轮次进历史，正文是「（发了一个表情包）」。
- **目标**：`composeChatPrompt` 的历史循环里，`senderType === 'ai' && type === 'sticker'` 的消息直接跳过（它不含任何文本信息）。
- **涉及**：`prompt.ts:702-708`。
- **验收**：历史含 AI 表情消息时，`messages` 里不出现该 assistant 轮次；历史条数预算不受影响。
- **风险**：跳过后历史首条可能变成 user 轮次，注意不要产生连续两个 user 轮次导致的格式问题（现有多轮结构已存在 user/assistant 交替假设的地方要一并检查）。

### P0-2 对方表情改用不可模仿的标签

- **现状**：`（发了一个表情包）` 是自然语言描写，模型会当成合法输出格式。
- **目标**：
  - 对方（用户）发的表情改成 `[表情]`，与通知、快捷回复口径一致；
  - 只在该角色**当前有表情授权**时才注记；没有授权时按 P0-1 的思路直接跳过或保留中性标签（实现时二选一，但要在测试里固定下来）。
- **涉及**：`prompt.ts:244-247`（`stickerNoteOf`）、`prompt.ts:702-708`（需要把「是否有表情授权」传进 `composeChatPrompt`，当前只有 `stickers` 清单可判断——`input.stickers` 非空即视为有授权）。
- **验收**：`stickerNoteOf` 不再产出任何全角括号自然语言描写；`input.stickers` 为空时历史里不出现表情相关文本。

### P0-3 平台规则补负向约束

- **现状**：`PLATFORM_RULES`（`prompt.ts:139-145`）没有任何禁止括号动作描写的条款；快捷回复提示词（`suggestions.ts:45`）反而有「不要旁白、动作描写、括号提示」。
- **目标**：在 `PLATFORM_RULES` 加一条，例如「不要用括号描写动作，也不要写「（发了一个表情包）」这类文字来假装发表情或发图。」
- **涉及**：`prompt.ts:139-145`。注意该常量被聊天、群聊、主动消息、广场共用，加了之后所有场景都生效（这是期望行为）。
- **验收**：新增断言 `PLATFORM_RULES` 含该约束。

### P0-4 落库前清洗同形括号描写

- **现状**：`appendAiSegment`（`ai-service.ts:1284+`）只剥 `[[sticker:]]` / `[[voice]]` / `[[topic:]]` 标记，不剥占位符同形文本。
- **目标**：在落库前把与已知占位符同形的全角括号描写剥掉（如 `（发了一个表情包）`、`（发了表情包：…）`、`（发送了一张图片）`、`（这条消息带了图片：…）`），防止第一次污染后自我复制。
- **涉及**：`ai-service.ts` 的 `appendAiSegment` 与 `group-ai-service.ts` 的 `appendGroupSegmentCore`（两处都要）。
- **验收**：模型输出这些字符串时，落库正文不含它们；正常正文不受影响（注意不要误伤用户真的在打的括号内容，规则要精确匹配已知占位符文案）。
- **风险**：客户端流式气泡（`ai-service.ts:2243` 附近的 `stripStickerMarkers`）也要同步剥，否则用户会先看到再消失。

### P0-5 补测试

`prompt.test.ts` 目前**搜不到任何 `stickerNoteOf` / `发了一个表情包` 相关断言**。至少补：

1. 历史含 AI 表情消息 → assistant 轮次里不出现该字符串。
2. 历史含用户表情消息 → 注入文本是 `[表情]`（或实现选定的中性标签），不是全角括号描写。
3. `input.stickers` 为空 → 不注入表情清单块，也不注入表情注记。
4. `appendAiSegment` 收到 `（发了一个表情包）` → 落库正文被剥干净。

### P1-1 表情包块加预算 + 序号化

- **现状**：
  - `deriveContextBudget`（`constants.ts:160-180`）没有表情包预算项，`renderStickerBlock` 也不走 `truncateByToken`，唯一闸门是 `MAX_STICKER_OPTIONS = 60`。
  - 每条用 26 位 ULID，模型要逐字复制，抄错就静默丢弃。
- **目标**：
  1. 在 `ContextBudget` 里加 `stickers` 预算（建议按 `personaTokens` 的固定比例，例如 12%，或独立常量），`renderStickerBlock` 按预算截断条数与单条标签数。
  2. 清单改成 `1..N` 序号，服务端在**本次请求内**维护序号 → id 映射；`extractStickerMarker` 的 `validIds` 相应改成序号集合，落库时再映射回真实 id。**不要新增数据库表或迁移**。
  3. 关键词上限：`schemas/sticker.ts` 允许每张最多 10 个 24 字标签，提示词里建议每条最多渲染 3~5 个。
- **涉及**：`sticker-markers.ts`、`constants.ts`、`prompt.ts:697-700`、`ai-service.ts:2608-2622`、`group-ai-service.ts:430`、`ai-service.ts:1317-1322`。
- **验收**：60 张 × 10 个 24 字标签的最坏情况下，表情块 token 不超过预算；序号标记能被正确解析成表情消息；`prompt.test.ts` 的前缀缓存回归仍然通过。
- **风险**：序号是**每轮请求内**的映射，前缀缓存要求同一会话连续两轮清单字节一致——映射必须稳定（按 `listAiStickers` 的固定排序，不要引入随机或时间因素）。

### P1-2 语音块 / 技能目录挪回稳定区

- **现状**：`ai-service.ts:1978` 与 `1984` 在 `buildChatMessages` 返回之后 push，落在每分钟都变的【此刻】之后，**永远进不了前缀缓存**。
- **目标**：把语音块与技能目录作为参数传进 `composeChatPrompt`，插在表情包块附近（稳定区尾部、历史之前）。语音块仍只在「关键词模式」注入（`ai-service.ts:1970-1979` 的判定逻辑不变）。
- **涉及**：`prompt.ts`（`BuildContextInput` + `composeChatPrompt`）、`ai-service.ts:1969-1985`、`prompt.test.ts`。
- **验收**：连续两轮请求里，语音块与技能目录位于历史之前且字节一致；`【此刻】` 仍是最后一块。
- **风险**：`composeChatPrompt` 被预览接口共用，改签名后 `previewPersonaPrompt`（`ai-service.ts:954-961`）要同步。

### P1-3 `parts` 补全，让预览可信

- **现状**：`composeChatPrompt` 的 `parts` 只记了 global / timeRules / persona / example / postHistory 五类；记忆三块、表情包、日程、连接器、网页正文、【此刻】都不记。`previewPersonaPrompt` 也不传 stickers，且看不到语音块 / 技能目录 / 连接器。
- **目标**：`parts.push` 覆盖所有注入块；预览接口传入 stickers（以及 P1-2 之后的语音 / 技能参数）。
- **涉及**：`prompt.ts:806` 附近、`ai-service.ts:924-976`。
- **验收**：预览返回的 `parts` token 之和与实际 `messages` 的 token 估算基本对齐（允许误差，说明清楚口径）。

### P1-4 `replace` 模式保住对方称呼

- **现状**：`defaultGlobalSystemPrompt`（`prompt.ts:217-219`）把平台规则和 `正在对话的人叫「X」。` 绑在同一条；角色用 `systemPromptMode='replace'` 或 `{{original}}` 时整条消失，模型不再知道用户名字。时间基准有单独成条的保护（`prompt.ts:581`），称呼没有。
- **目标**：把称呼拆成独立的固定 system 条，不受 `replace` / `placeholder` 影响。
- **涉及**：`prompt.ts:217-219`、`prompt.ts:554-582`、`prompt.test.ts`（现有 `replace` / `placeholder` / `none` 用例要更新）。
- **验收**：`systemPromptMode='replace'` 时 `messages` 里仍含用户称呼。

### P2 任务（逐条独立 commit）

| # | 任务 | 定位 | 验收 |
|---|---|---|---|
| P2-1 | persona 子预算 0.68 + 0.39 = 1.07 > 1.0，`prompt.ts:592` 会从尾部静默砍掉【兴趣】行。改成 0.62 / 0.38，或让关系块与兴趣行不参与这次截断 | `constants.ts:167-168`、`prompt.ts:592` | 两块都写满时不再丢尾部 |
| P2-2 | `{{date}}` 用服务端 `Date.now()`，与按 `tzOffsetMinutes` 算出的 `localTime` 可能差一天。统一从 `localTime` 派生 date | `prompt.ts:977 / 1110 / 1254 / 1305` | 跨时区 / 跨零点用例下 date 与 time 同日 |
| P2-3 | 广场提示词缺 `TIME_AWARENESS_RULES`，但 user 行有 `renderLocalTimeLine`。补上，或在注释里写清「广场故意不要时间纪律」 | `buildMomentCommentPrompt` / `buildMomentPostPrompt` | 二选一，注释说明 |
| P2-4 | 「不要 Markdown」说了三遍；`PLATFORM_RULES` 用 `''` 拼接而其它块用 `'\n'`。合并到 `PLATFORM_RULES`，其余删除，拼接统一 | `prompt.ts:142 / 145 / 1017 / 1155` | 全文只出现一次 |
| P2-5 | 记忆压缩提示词的 JSON 模板写了 `"importance":0.0-1.0`，不是合法 JSON，模型可能照抄。改成示例值 + 规则里说明「0~1 的小数」 | `prompt.ts:906` | 模板可被 `JSON.parse` |
| P2-6 | 群聊历史里表情消息 `content` 为空，转录出现 `某人：` 空行。和私聊统一加注记 | `group-ai-service.ts:381` | 群聊转录无空行 |
| P2-7 | `renderPersonaMessage` 里 `fillPlaceholders((persona.speechStyle ?? '').trim(), vars)` 算了两遍 | `prompt.ts:455-461` | 只算一次 |
| P2-8 | `BuildContextInput.globalSystemPrompt`（`prompt.ts:113`）是死参数：服务端 `ai-service.ts:1942` 与预览 `ai-service.ts:954` 都不传，实际恒为内置默认值。确认无外部调用方后删除，或补上真实配置入口（二选一，先和用户确认） | `prompt.ts:113 / 554`、`ai-service.ts` | 死参数消失或真正生效 |

---

## 四、token 基线（供回归对比）

估算口径用项目自带 `packages/shared/src/ai/tokens.ts` 的 `estimateTokens`：中文 0.65 token/字，其它非空白字符 0.25 token/字符。

| 块 | token |
|---|---|
| `PLATFORM_RULES` | 62 |
| `TIME_AWARENESS_RULES` | 216 |
| `PROACTIVE_RULES` | 176 |
| 默认全局提示词（含称呼） | 68 |
| 语音块 `renderVoiceBlock()` | 110 |
| 表情包块固定块头（157 字符） | 88 |
| 表情包单条，典型（3 个短标签） | 15 |
| 表情包单条，最坏（10 个 24 字标签） | 123 |
| 表情块 10 / 30 / 60 条（典型） | 238 / 538 / 988 |
| 表情块 60 条（最坏） | 7468 |
| 历史里单条表情注记 | 6~7 |

均衡档（`AI_CONTEXT_LIMITS.balanced`）预算：persona 1600（instructions 1088 / definition 624 / example 400 / postHistory 288）、memory 420（profile 105 / summary 84 / memories 231）、schedule 420、recent 2200、connector 1000、connectorFetch 750；加上固定规则约 284，**总输入约 5.9k token**。

结论：典型 60 张表情占 17%；最坏 60 张占 126%，会把历史和记忆挤空。表情块被放在历史之前，改一个关键词就会让整段历史的前缀缓存失效。

---

## 五、验证命令

```bash
pnpm typecheck                                   # 全仓类型检查
pnpm --filter @nenochat/shared test              # prompt.ts / sticker-markers.ts 的测试都在这里
pnpm --filter @nenochat/server test              # ai-service / group-ai-service / reply-suggestion 相关
pnpm --filter @nenochat/desktop test             # 只在动了 ConversationView.vue 时需要
pnpm test                                        # 全量，交付前跑一次
```

新增测试文件放在 `packages/shared/src/ai/`（`prompt.test.ts` 已有大量前缀缓存回归用例，注意别改坏它们）；服务端测试在 `apps/server/test/`，每个文件一个独立 embedded-postgres 库，新文件先确认 `test/global-pg.ts` 的派生规则不冲突。

---

## 六、已知坑

1. **前缀缓存回归测试很脆**：`prompt.test.ts` 里有「连续两轮提示词前缀字节级一致」「历史之前的稳定头部逐条字节级一致」等断言。任何块顺序调整都要跑一遍。
2. **历史淘汰对齐**：`AI_HISTORY_EVICT_ALIGN = 10`，淘汰点向上取整到它的倍数。不要顺手改成别的值。
3. **流式气泡会先露出原始标记**：`ai-service.ts:2243` 附近用 `stripVoiceMarkers(stripStickerMarkers(ready[i]))` 兜底。P0-4 的清洗要同步到这条路径。
4. **表情消息可能已被删除**：`appendStickerMessage`（`ai-service.ts:1232`）在表情/附件缺失时返回 `null`，调用方要能只发文字。
5. **群聊与私聊两套落库**：`appendAiSegment` 与 `appendGroupSegmentCore` 逻辑高度重复但独立，任何标记协议改动两处都要改。
6. **不要引入 pgvector / 新迁移**，本单所有改动都应在应用层完成。
