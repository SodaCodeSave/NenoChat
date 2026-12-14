# 外部连接器规范（v1）

面向想给 NenoChat 写连接器的开发者。读完这份文档，你应该能独立产出一个可被服务端加载、被模型调用、被界面正确渲染的连接器包。

> **先读这一句**：外部连接器跑在**独立的 Node 子进程**里，带 `--permission` 启动。文件读写、`child_process`、`worker_threads`、原生插件在运行时层被直接拒绝，只能读自己目录里的文件。出网只能走带主机白名单的 `ctx.fetch`。

---

## 1. 它是怎么跑起来的

```
插件包 (zip)
  ├── connector.json     清单：声明身份、配置、凭据、权限、工具
  └── index.mjs          入口：导出 test / callTool / keyword
        │
        ▼  导入（管理员 + 服务端开关打开）
<DATA_DIR>/connectors/<id>/       落盘
        │
        ▼  加载（启动时 / 开关切换时 / 导入后立即）
   沙箱探针：子进程 import 一次，确认该有的钩子都在
        │
        ▼
注册表 ConnectorRuntime          与内置连接器同一套接口
        │
        ├── tool 模式   → 注册成 function calling 工具，模型按需调用
        └── keyword 模式 → 服务端在组装提示词时调用，产出资料块
                │
                ▼  每次调用
       node --permission → 一次性子进程 → 传 ctx → 收回 JSON 结果 → 进程退出
```

关键点：

- **磁盘是唯一真相**。`connector.json` 决定一切，数据库里的 `connector_plugins` 只是索引（用于列目录、记录上次失败原因）。
- **每次调用一个进程**。进程之间不共享内存，模块级变量不会跨调用保留；插件崩溃只会死掉那一次调用。
- **单个插件加载失败不影响其他插件**，更不会影响服务启动。
- 内置连接器（B 站 / 和风天气 / MiMo 语音 / RSS）走同一套接口，只是实现留在服务端代码里。它们是新接口的参照实现。网页搜索已经独立成「网络搜索」设置区（`web_search_settings` 表 + `web-search-service`），不再属于连接器。

---

## 2. 包结构

```
my-connector/
├── connector.json     必需，文件名固定
├── index.mjs          必需（也接受 index.js）
└── icon.svg           可选，清单 icon 字段引用
```

约束：

- 文件数 ≤ 40，解压后总大小 ≤ 2MB。
- 路径只允许 `[A-Za-z0-9._-]` 与单层子目录，禁止 `..` 与绝对路径。
- 如果整个包被套在一个顶层文件夹里（`my-connector/connector.json`），导入时会自动剥掉这层。

---

## 3. connector.json

```json
{
  "id": "demo_echo",
  "name": "示例回声",
  "version": "1.0.0",
  "apiVersion": 1,
  "description": "把输入加前缀返回",
  "author": "you",
  "homepage": "https://example.com",
  "icon": "icon.svg",
  "modes": ["tool", "keyword"],
  "permissions": {
    "network": ["api.example.com", "*.example.com"],
    "readMessage": true
  },
  "config": [
    { "key": "prefix", "label": "前缀", "type": "string", "default": "回声：" },
    { "key": "times", "label": "重复次数", "type": "number", "default": 1, "min": 1, "max": 3 }
  ],
  "secrets": [{ "key": "token", "label": "Token", "required": true }],
  "tools": [
    {
      "name": "echo",
      "description": "把用户给的一段文字回显出来",
      "parameters": {
        "type": "object",
        "properties": { "text": { "type": "string", "description": "要回显的文字" } },
        "required": ["text"]
      }
    }
  ],
  "limits": { "timeoutMs": 15000, "maxResponseBytes": 2097152 },
  "keyword": { "priority": 500 }
}
```

### 字段说明

| 字段 | 必需 | 说明 |
| --- | --- | --- |
| `id` | 是 | `^[a-z][a-z0-9_]{2,47}$`。同时是数据库 `connectors.type`，装好不能再改，否则旧实例全部失联。不能占用内置 id。 |
| `name` | 是 | 界面显示名，≤ 64 字。 |
| `version` | 是 | `x.y.z`，用于展示与升级判断。同 id 重复导入按升级处理。 |
| `apiVersion` | 是 | 必须等于服务端 `CONNECTOR_API_VERSION`（当前为 `1`），否则拒绝加载。 |
| `description` | 否 | ≤ 200 字，显示在卡片上。 |
| `icon` | 否 | 包内相对路径或 `data:image/...`。≤ 128KB，支持 svg/png/jpg/webp。缺省用通用图标。 |
| `modes` | 是 | `tool` / `keyword`，至少一个。 |
| `permissions.network` | 否 | 允许访问的主机。精确主机、`*.example.com`（不含 example.com 本身）、`*`（全部放行，慎用）。空数组 = 不允许任何外部请求。 |
| `permissions.readMessage` | 否 | 关键词模式**必须**为 `true`，否则清单校验失败——读不到用户消息的 keyword 钩子没有意义。 |
| `config` | 否 | 非敏感配置项，明文存库并下发客户端。 |
| `secrets` | 否 | 敏感凭据，加密存库，客户端只见掩码。键名不能与 `config` 重名。 |
| `tools` | tool 模式必需 | 最多 8 个。`name` 需匹配 `^[a-z][a-z0-9_]{1,39}$`。 |
| `limits` | 否 | `timeoutMs`（1s–120s，默认 15s）、`maxResponseBytes`（1KB–16MB，默认 2MB）。同时是 `ctx.fetch` 的上限。 |
| `keyword.priority` | 否 | 关键词钩子执行顺序，小的先跑。内置优先级：天气 10、B 站 20、搜索 30；外部缺省 500。 |

### 配置项（config）

```json
{ "key": "mode", "label": "模式", "type": "enum", "options": [{"value":"a","label":"A"}], "default": "a" }
```

| 字段 | 说明 |
| --- | --- |
| `type` | `string` / `text` / `number` / `boolean` / `url` / `enum` |
| `required` | 保存时为空直接拒绝 |
| `default` | 创建实例时用来补值 |
| `min` / `max` | 数字裁剪范围 |
| `maxLength` | 字符串截断长度 |
| `options` | `enum` 必填 |
| `hint` / `placeholder` | 界面提示 |

服务端在保存时只保留**清单声明过的键**，其余一律丢弃——避免客户端往 config 里塞凭据。

---

## 4. 入口模块

```js
export default {
  /** 自检：测试连接按钮调用 */
  async test(ctx) {
    const res = await ctx.fetch(`${ctx.config.baseUrl}/ping`)
    return res.ok ? { ok: true, message: '连接正常' } : { ok: false, message: `上游返回 ${res.status}` }
  },

  /** 工具调用：name 是清单里声明的工具名（不是带命名空间的全名） */
  async callTool(ctx, { name, args }) {
    if (name !== 'echo') throw new Error(`未知工具 ${name}`)
    return `${ctx.config.prefix}${args.text}`
  },

  /** 关键词模式：返回资料块则注入提示词，返回 null 表示这次不参与 */
  async keyword(ctx, { text }) {
    if (!text.includes('天气')) return null
    return { context: '要注入的资料', detail: '显示在消息上的简述' }
  },

}
```

### ctx 提供什么

| 成员 | 说明 |
| --- | --- |
| `ctx.plugin` | `{ id, version }` |
| `ctx.config` | 已按清单补齐默认值的配置，**只读** |
| `ctx.secret(key)` | 取凭据明文；未在清单声明的键一律返回 `null` |
| `ctx.fetch(url, init?)` | 受权限与限额约束的 HTTP 请求 |
| `ctx.log(level, message)` | `debug` / `info` / `warn` / `error`，落到服务端日志 |

`ctx.fetch` 的 `init`：`method`、`headers`、`body`、`timeoutMs`、`maxBytes`（都只能往小调，不能超过 `limits`）。返回 `{ ok, status, headers, text(), json() }`。

被拒绝的情况：非 http(s) 协议、主机不在白名单、超出超时或体积上限。错误信息是给人看的，可以直接透出。

### 返回值约定

**callTool** 必须返回字符串。服务端会 `trim` 并截断到 12000 字符，然后原样塞回给模型。抛异常会被包装成「工具执行失败：…」，模型看得到，但不会中断本轮生成。

**keyword** 可以返回：

- `null` / `undefined`：这次不参与；
- 字符串：等价于 `{ context: 字符串 }`；
- 对象：`{ context?, fetchContext?, detail?, kind? }`。
  - `context`：追加到系统提示的资料块；
  - `fetchContext`：网页摘要，走独立 token 预算；
  - `detail`：消息上展示的动作说明；
  - `kind`：`web_search` / `fetch` / `weather` / `bilibili`，缺省 `web_search`。

**test** 可以返回 `boolean`、`{ ok, message }` 或 `void`（视为通过）。未实现 `test` 时，测试按钮只回「已加载，未实现自检接口」。

---

## 5. 生命周期

```
导入 → 落盘 → 校验清单 → 沙箱探针（子进程 import 一次） → 注册 → ready
                              └─ 失败：删目录、记录 last_error，导入接口返回 400

服务启动 → 读索引表 → 逐个探针并注册（开关关闭则整体跳过）
          └─ 单个失败：status=error，last_error 记原因，其余插件照常

运行期 → 每次调用起一个全新子进程，传入 ctx，收回 JSON 结果后退出
      → 进程之间不共享内存，模块级变量不跨调用保留
      → 需要跨调用缓存请落到插件自己的目录（可读可写，但写不出去）

开关关闭 → 所有外部运行时移出注册表，文件与配置保留
开关打开 → 全量重新探针并加载

卸载 → 移出注册表 → 删目录 → 删索引
```

**没有 `dispose`**：进程在调用结束时就没了，不需要也不该在插件里挂清理逻辑。定时器、长连接在子进程退出时自然消失——反过来说，**别指望后台常驻任务**，插件只在被调用的那几百毫秒里存在。

---

## 6. 注册与使用

导入需要**管理员**，并且服务端开关必须是打开的。

```bash
# 方式一：zip 包（base64），界面上的「导入 .zip」走这条
curl -X POST "$BASE/api/v1/connectors/plugins/import" \
  -H "authorization: Bearer $ADMIN_TOKEN" \
  -H 'content-type: application/json' \
  -d "{\"package\":\"$(base64 -w0 my-connector.zip)\"}"

# 方式二：清单 + 入口源码，适合脚本一步到位
curl -X POST "$BASE/api/v1/connectors/plugins/import" \
  -H "authorization: Bearer $ADMIN_TOKEN" \
  -H 'content-type: application/json' \
  -d @bundle.json     # { "manifest": {...}, "entry": "export default {...}" }

# 查看目录（含内置与外部的状态）
curl "$BASE/api/v1/connectors/plugins" -H "authorization: Bearer $TOKEN"

# 卸载
curl -X DELETE "$BASE/api/v1/connectors/plugins/demo_echo" -H "authorization: Bearer $ADMIN_TOKEN"
```

服务端开关（后台「服务器设置 → 外部连接器」，或直接调接口）：

```bash
curl -X PATCH "$BASE/api/v1/admin/settings/external-connectors" \
  -H "authorization: Bearer $ADMIN_TOKEN" \
  -H 'content-type: application/json' \
  -d '{"enabled":true}'
```

关闭后：

- `POST /connectors/plugins/import` 返回 `403`，提示「服务端已关闭外部连接器导入，请先在后台「服务器设置」里开启」；
- 已安装的插件**停止加载执行**（`status=disabled`），文件与实例配置保留；
- `/server/info` 的 `features.externalConnectors` 变为 `false`，客户端据此禁用导入入口。

导入成功后，客户端设置页出现对应卡片，配置表单按清单的 `config` / `secrets` 自动生成，无需改前端代码。

---

## 7. 错误处理

| 阶段 | 失败后果 |
| --- | --- |
| 清单校验 | 导入接口 400，带具体字段与原因 |
| 入口 import / 形状校验 | 导入接口 400，目录回滚 |
| 启动加载 | 该插件 `status=error`，`last_error` 落库，服务照常启动 |
| `callTool` 抛错 | 返回「工具执行失败：…」给模型，本轮继续 |
| `keyword` 抛错 | 该连接器本轮跳过，其余来源照常注入 |
| `test` 抛错 | 测试按钮回失败文案，写进 `last_test_*` |

建议把所有可预期的失败都转成一句人话再抛，别依赖服务端的兜底文案。

---

## 8. 版本兼容

- `apiVersion` 是硬门槛：不相等直接拒绝。破坏性变更时服务端提升版本号，老插件会明确报错而不是行为诡异。
- 服务端只向前兼容**新增**字段：`v1` 内新增的可选字段，老插件不写也不受影响。
- 插件自身 `version` 遵循 semver，仅用于展示与升级判断；升级就是同 id 再导入一次，实例与凭据保留。
- `config` 字段**不要改名或改类型**：实例里存的是键值对，改名等于把所有用户配置清空。需要迁移就在 `normalizeConfig` 侧兼容旧键（v1 暂不开放自定义迁移钩子）。

---

## 9. 安全约束（请认真读）

### 运行时被禁掉的能力

子进程以 `--permission --allow-fs-read=<插件目录> --allow-fs-read=<runner>` 启动，下面这些**在 Node 运行时层面**直接失败，不是靠自觉：

| 能力 | 结果 |
| --- | --- |
| `fs.readFileSync` / `writeFile` / 任何文件读写 | `ERR_ACCESS_DENIED`，只能访问插件自己的目录 |
| `child_process` / `exec` / `spawn` | `ERR_ACCESS_DENIED` |
| `worker_threads` 新建线程 | `ERR_ACCESS_DENIED` |
| 原生插件 `.node` 加载 | 拒绝（未开启 `--allow-addons`） |
| `process.binding(...)` 绕过 | `ERR_ACCESS_DENIED` |
| `import('node:*')` / 任何内建模块 | 模块解析钩子直接抛错 |
| `globalThis.fetch` | 已删除 |
| `process.kill` | 已覆盖为抛错，不能给宿主发信号 |

唯一被允许的对外通道是 `ctx.fetch`，它只放行 `permissions.network` 里声明过的主机。

### 还有哪些边界取决于服务端

1. **开关默认关闭**。关掉时插件不加载、不执行，文件还在。关掉才安全这句话现在只对「不装」成立——装了但关掉，插件不会被启动。
2. **导入需要管理员**。接口层已鉴权，但别给不可信的人管理员账号。
3. `secrets` 加密落库，客户端只拿到掩码；`ctx.secret()` 拿到明文，别写进日志、别返回给模型、别拼进 URL。
4. `config` 明文且下发客户端，**敏感信息必须放 `secrets`**。配置键与凭据键重名会被清单校验直接拒绝。
5. 工具返回值会进模型上下文，属于不可信输入。不要在返回值里伪造系统指令。
6. 插件目录内文件可读**也可写**（自己的目录），所以别把服务端数据往插件目录里放。

### 性能代价

每次调用都会起一个 Node 进程，Windows 上约 300ms、Linux 上约 60ms。工具调用本身有模型延迟，这点开销可以忽略；但**关键词模式的插件会给每条消息增加一次进程启动**，装太多会拖慢聊天。

---

## 10. 完整示例

`connector.json`

```json
{
  "id": "demo_echo",
  "name": "示例回声",
  "version": "1.0.0",
  "apiVersion": 1,
  "description": "把输入加前缀返回，演示工具与关键词两种模式",
  "modes": ["tool", "keyword"],
  "permissions": { "network": [], "readMessage": true },
  "config": [
    { "key": "prefix", "label": "前缀", "type": "string", "default": "回声：" },
    { "key": "times", "label": "重复次数", "type": "number", "default": 1, "min": 1, "max": 3 }
  ],
  "secrets": [{ "key": "token", "label": "Token" }],
  "tools": [
    {
      "name": "echo",
      "description": "把用户给的一段文字回显出来",
      "parameters": {
        "type": "object",
        "properties": { "text": { "type": "string" } },
        "required": ["text"]
      }
    }
  ]
}
```

`index.mjs`

```js
export default {
  async test(ctx) {
    const token = ctx.secret('token')
    return { ok: true, message: token ? '凭据已配置' : '未配置凭据，仍可使用' }
  },

  async callTool(ctx, { name, args }) {
    if (name !== 'echo') throw new Error(`未知工具 ${name}`)
    const times = Math.max(1, Math.min(3, Number(ctx.config.times) || 1))
    return String(ctx.config.prefix ?? '') + String(args.text ?? '').repeat(times)
  },

  async keyword(ctx, { text }) {
    if (!text.includes('回声')) return null
    return { context: `【回声插件】${ctx.config.prefix}${text}`, detail: 'echo' }
  },

  async dispose() {},
}
```

打包后从客户端设置页导入，或在设置页点「配置」填前缀，然后在聊天里让 AI 调 `echo` 工具。

---

## 11. 相关文件

| 位置 | 作用 |
| --- | --- |
| `packages/shared/src/connectors/spec.ts` | 清单 schema、权限判定、工具命名，前后端共用 |
| `apps/server/src/connectors/manifest.ts` | 清单校验 |
| `apps/server/src/connectors/sandbox.ts` | 子进程启动、IPC 协议、超时与并发控制 |
| `apps/server/src/connectors/sandbox/runner-source.ts` | 沙箱内运行的 runner 源码（含 ctx 构造） |
| `apps/server/src/connectors/loader.ts` | 解包、落盘、加载、卸载、目录视图 |
| `apps/server/src/connectors/registry.ts` | 运行时注册表 |
| `apps/server/src/services/connector-builtins.ts` | 4 个内置连接器的适配实现（最好的参照） |
| `apps/server/test/connector-plugins.test.ts` | 端到端行为基准 |
