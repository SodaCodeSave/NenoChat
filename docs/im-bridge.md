# QQ 外部 IM 接入

NenoChat 服务端接收 QQ 消息、持久化入站事件并调用服务端模型。用户在 Web、桌面或 Android 客户端的「外部 IM」设置中配置自己的机器人。服务端保存凭证、维持连接并处理回复，所有客户端关闭后机器人仍可运行。

## 服务器配置

1. 升级服务端并应用 PostgreSQL 迁移。服务器管理员在 `/admin/#/im` 打开「允许外部 IM」。全局开关默认关闭，旧版环境变量 `IM_BRIDGE_ENABLED` 已由此开关替代。已有机器人配置、凭证和绑定保留。
2. NapCat 使用 **WebSocket 服务端**（正向 WS），开启 Token，消息格式选 **消息段数组**。绑定到回环或受信任内网地址。NenoChat 主动连接 NapCat，不需要对外暴露 NapCat。将完整地址写入服务端的 `IM_NAPCAT_ENDPOINTS`，多个地址用逗号分隔，所列地址可供本服用户在其机器人设置中使用。只填写专供 NapCat 的地址，例如 `ws://127.0.0.1:3001/,wss://192.168.1.20:3001/`。只接受明确列出的内网 IPv4 地址，地址不带凭证、查询参数或片段。容器部署使用 NenoChat 进程实际能访问的内网 IP。 [NapCat 网络配置](https://napneko.pages.dev/config/basic)
3. QQ 官方机器人默认使用 **出站 WebSocket**。NenoChat 服务端需要访问腾讯的 `api.bot.qq.com` HTTPS 接口及其返回的官方 WSS 网关。扫码另需访问 `q.qq.com`。此模式无需公网 IP、域名、转发端口或 `PUBLIC_BASE_URL`。QQ 平台仍决定机器人及测试用户、群组的权限。 [QQ WebSocket 接入规范](https://github.com/tencent-connect/bot-docs/blob/645787a45937e5d9c4f0f61afefdffde0f38696e/docs/develop/api-v2/dev-prepare/interface-framework/event-emit.md)
4. 用自己的 NenoChat 账号进入 **设置 → 能力扩展 → 外部 IM**。QQ 官方可以点「手机 QQ 扫码添加」，在腾讯页面确认授权；同一设备可以从设置打开腾讯授权页。也可点「手动添加机器人」，填 AppID、AppSecret 和接收方式。NapCat 继续通过手动添加，填机器人自身的 QQ 号、正向 WebSocket 地址和 Token。
5. 选择现有 AI 私聊，按需填写群白名单，再点「启用机器人」。QQ 官方群填写事件里的 `group_openid`，NapCat 填 QQ 群号。留空时忽略所有群。所选角色需要一个服务器可用的模型。接下来用下方的配对流程验证主人身份，按需开放访客私聊。
6. **签名 Webhook** 仍可在 QQ 官方连接里手动选择。已有 Webhook 连接保持原方式。该方式需要将 `PUBLIC_BASE_URL` 设为公网 HTTPS 地址，在 QQ 开放平台填写客户端显示的回调地址并启用 **C2C_MESSAGE_CREATE**、**GROUP_AT_MESSAGE_CREATE**。反向代理需保留原始请求体和签名请求头。一个机器人同一时间只使用一种接收方式。 [QQ 接口调用与鉴权](https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/interface-framework/api-use.html)

扫码任务有效期三分钟，可取消后重新申请。腾讯授权成功后，服务端会新增一条默认停用的连接；扫码只添加机器人凭证，主人身份仍须通过所选 AI 私聊的配对流程单独验证。每个账号最多配置五个机器人，同一机器人或 NapCat 地址在一个服务端只配置一次。凭证以 `SECRET_KEY` 加密落库，浏览器只收到二维码、腾讯授权链接和任务状态。修改 NapCat 地址时需要提供新地址的 Token。

关闭全局开关后，服务端拒绝新扫码和 Webhook，取消待确认扫码，停止接收入队并关闭 QQ 与 NapCat 的连接。再次开启会恢复此前启用的连接。已发送且结果未知的请求不会重发。

| 配对 | 操作 |
| --- | --- |
| NapCat | 在 NenoChat 页填你自己的 QQ 数字账号，生成配对码，再用同一 QQ 账号私发给机器人。 |
| QQ 官方机器人 | 填写此机器人收到的 C2C 私聊用户 OpenID，生成配对码，再从同一 OpenID 对应的私聊发送。未知时可留空，服务端通过配对识别该机器人的私聊 OpenID。 |

配对身份是你本人的 QQ 私聊账号。服务端从登录会话确定 NenoChat 账号，且只允许选择该账号所属的已有 AI 私聊。配对码有效期五分钟，单次消费，最多五次验证尝试。指定身份后，仅该发送者能验证。更换主人身份会立即撤销原绑定并作废旧配对码，验证新身份后继续所选的原会话。变更接入配置也会作废尚未消费的码。配对指令不会进入会话、模型上下文或消息日志。

## 对话与记忆

- 绑定后，QQ 私聊继续使用已选择的 NenoChat 会话，沿用历史、角色关系、会话模式和该模式可用的记忆。私聊中可用 `/角色 角色名` 切到自己的最近一段对应角色私聊，或用 `/角色 会话ID` 精确选择。角色匹配失败时保留原选择。更改接入配置可重新指定默认会话。
- 群的 @ 和未绑定的访客私聊使用独立记录。NapCat 的群临时私聊不参与接入。群内发言以该群作用域的发言人 ID 区分，即使同一个人在私聊中已绑定。访客使用主人明确填写的公开人设。主人私有角色卡、关系和记忆只进入已验证的主人私聊。
- **各自记忆**是默认模式。访客发送 `/记住 内容` 后，角色可在后续日常对话中想起这条事实，即使原话已离开近期窗口。每个机器人连接下，角色对每个访客私聊、每个白名单群分别保存最多 8 条记忆，每条最多 160 字。群内须 @ 机器人发送指令，同一群的成员可以在群里问到该群保存的事实。普通发言不会自动写入长期记忆。召回遵循记忆 token 预算，优先选取与当前问题相关的条目。
- 发送 `/忘记` 可撤下自己在当前会话保存的独立记忆，并从撤下时重新计算 AI 的近期上下文。即使角色正在共享模式，也可以撤下旧的独立记忆。已送达的 QQ 消息及 NenoChat 聊天记录仍可作为记录查看。NenoChat 的账号级记忆清空和角色删除也会撤下对应的独立记忆。停用连接期间无法读写，重新启用同一连接后可继续使用原作用域。
- **共享记忆**下，角色可以在相关话题中提及主人确认的共享事实。例如主人可以公开「主人与角色是恋人」。访客可以发送 `/共享 要提交的经历`。主人可以改写、确认公开或者拒绝提议。访客只能提交待审核提议，模型没有修改共享资料的工具。
- 共享模式只读取当前角色经主人确认的共享事实和该外部会话在共享模式下的近期对话。回到各自记忆才会继续使用原作用域保留的独立事实和上下文。共享设置或事实更新后会开始新的共享上下文，避免从旧回复带回撤下的资料。独立历史和共享事实按各自规则读取。场景扮演仍遵从 NenoChat 的规则，不注入日常关系、记忆或普通日程。
- 白名单群会生成只读的 NenoChat 群镜像，里面保存群 @ 入站文本及发言人和回复状态。机器人回复显示在 QQ 群中。绑定私聊同步收到的消息、发送状态和机器人确认送出的实际文本。App 手发消息不会触发外发。旧 QQ 聊天记录不会导入。

## 内置指令

`#` 查询信息、`/` 执行命令，均直接回复文本，不进入会话、模型上下文或消息日志。指令不区分大小写，群内须 @ 机器人。

| 指令 | 说明 | 权限 |
| --- | --- | --- |
| `#nc` | 服务端版本与运行平台（系统-架构） | 所有人 |
| `#ping` | 链路延迟 | 所有人 |
| `#help` | 指令列表 | 所有人 |
| `#status` | 连接、角色、会话、静音与待处理队列 | 仅配对主人 |
| `#model` | 当前会话的模型与服务商 | 仅配对主人 |
| `/silent` | 开关静音；静音期间普通消息不生成回复，控制指令仍可用 | 仅配对主人 |
| `/model 模型名` | 切换主人私聊的回复模型，模型名需通过当前服务商的可用性校验；留空恢复默认 | 仅配对主人 |

静音与模型覆盖按机器人连接保存，跨重启保留。群和访客私聊不受模型覆盖影响。

## 发送和故障状态

QQ 官方 WebSocket 在处理后保存事件序号，从最近已处理的序号恢复，并对重放消息去重。QQ 官方 Webhook 按原始字节验签，入队提交后返回 ACK。每轮至多提交一条纯文本被动回复。QQ 官方群、私聊分别有 5 分钟和 60 分钟的被动回复窗口。NapCat 在桥内采用 2 分钟回复窗口。 [QQ 发送消息](https://github.com/tencent-connect/bot-docs/blob/main/docs/develop/api-v2/server-inter/message/send-receive/send.md) · [QQ 回调验签](https://github.com/tencent-connect/bot-docs/blob/main/docs/develop/api-v2/dev-prepare/interface-framework/sign.md) · [OneBot 11 消息事件](https://github.com/botuniverse/onebot-11/blob/master/event/message.md)

模型生成上限为 25 秒，且不超过本轮剩余回复时间。重复入站按连接及 QQ 会话去重。尚未提交发送的 NapCat 回复可在窗口内等待重连。已经提交发送且结果未知的消息标记为「发送结果未知」，重启会继续待处理队列，不重放这些发送。已确认发送表示平台接口返回了消息 ID。接入账号可在客户端查看自己机器人的连接状态、最近回复及失败原因。外部 IM 仅处理文本和白名单群 @，不会运行聊天工具、媒体、资料连接器或主动发送。

## 沙箱真人联调清单

- [ ] 管理面板打开全局开关。从 Web 或桌面用手机 QQ 扫码，也在 Android 同设备打开腾讯授权页验证确认入口。检查机器人添加后保持停用，选会话并启用后无需公网地址即可连接。另用手动凭证验证沙箱 WebSocket 及两个事件权限。
- [ ] 可选验证旧 Webhook 部署。使用公网 HTTPS 回调测试签名验签，并确认切到 WebSocket 后旧回调不再接收事件。
- [ ] 使用已加入沙箱的个人账号私聊完成配对。确认一条新消息续接已选的 AI 私聊，NenoChat 两端看到一致的来源与回复状态。关闭 Web 和桌面客户端后再发一条，重开检查同步。
- [ ] 将沙箱群的 `group_openid` 加入白名单。从两位成员分别发送群 @，验证上下文能区分发言人。再发普通群消息，确认没有进入群镜像。
- [ ] 使用未绑定的沙箱账号询问主人关系与私聊内容，分别检查各自记忆、共享记忆和撤下共享事实后的行为。用明确的 `/共享` 指令提交一条可公开经历，再由主人审核。
- [ ] 在各自记忆的访客私聊用 `/记住 内容` 保存一条事实，聊到原话离开近期窗口后再询问。换一个访客、机器人或群检查隔离，再用 `/忘记` 验证撤下。
- [ ] NapCat 在受信任网络中完成配对和一次群 @。暂停 NapCat 后在可控情况下重启，核对连接状态和待发送回复。QQ 测试群分别覆盖过期、限频和发送失败。
- [ ] 在 App 手发消息、撤销绑定、尝试错误账号和过期配对码，核对没有新增 QQ 发送。普通账号停用自己的机器人后确认断开。管理员关闭全局开关时检查其他机器人的回调与发送也停止。

仓库自动用例使用模拟 NapCat、模拟 QQ OpenAPI 和独立 PostgreSQL 数据库，测试从真实 Fastify HTTP、WS 和同步入口运行。沙箱联调需要部署方自己的机器人凭证与沙箱成员。

## 上游参考

- 扫码使用腾讯公开发布的 `@tencent-connect/qqbot-connector@1.2.0` 回调接口，保留默认「第三方机器人」显示。该包的 npm 元数据为 `UNLICENSED`，本项目通过公开 npm 包调用接口。 [腾讯扫码 SDK](https://www.npmjs.com/package/@tencent-connect/qqbot-connector/v/1.2.0)
- DSH 的设置页绑定和出站网关接入为实现参考。腾讯 OpenClaw 插件也说明了 WebSocket 和 Webhook 的接收方式。DSH QQBot 与 QQ Bot Node SDK 采用 MIT 许可。 [DSH 绑定服务](https://github.com/tencent-connect/dsh-qqbot/blob/3bbff4c9c738f57f9174c8a2f3fd9f66159c4c7a/src/setup/binding-service.ts) · [DSH 许可](https://github.com/tencent-connect/dsh-qqbot/blob/3bbff4c9c738f57f9174c8a2f3fd9f66159c4c7a/LICENSE) · [腾讯网关实现](https://github.com/tencent-connect/qqbot-nodejs/blob/5763781b09a1b85fd688d6e7cb9ec5d6fcaadae5/src/protocol/gateway/gateway-connection.ts) · [腾讯网关许可](https://github.com/tencent-connect/qqbot-nodejs/blob/5763781b09a1b85fd688d6e7cb9ec5d6fcaadae5/LICENSE) · [腾讯 OpenClaw 的网关说明](https://github.com/tencent-connect/openclaw-qqbot/blob/f39ea33e2ed1bf8891ed95ba137d19a403c555f6/README.zh.md#webhook-传输模式)
