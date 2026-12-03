/**
 * 沙箱子进程的源码。
 *
 * 这段代码不是被 TypeScript 编译的模块，而是一段会被写到 `<DATA_DIR>/connectors/.runner/`
 * 下、由 Node 以 `--permission` 方式启动的纯 JS。之所以用字符串常量：
 * 服务端在生产环境被 esbuild 打成单文件 server.cjs，独立脚本得额外随包分发，
 * 而运行时落盘可以让开发与发布走完全相同的路径。
 *
 * 约定：本文件内不要出现反引号与 `${`，避免和 TS 模板字符串打架。
 */
export const RUNNER_SOURCE = String.raw`import module from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

/** 结果帧标记：宿主按这个前缀取最后一段 JSON，插件往 stdout 打印什么都不影响解析 */
const RESULT_MARK = '@@NENO_CONNECTOR_RESULT@@'
const BUILTIN_MODULES = new Set(module.builtinModules)
const MAX_LOG_CHARS = 500

function emit(payload) {
  let text
  try {
    text = JSON.stringify(payload)
  } catch (e) {
    text = JSON.stringify({ ok: false, message: '插件返回值无法序列化' })
  }
  process.stdout.write(RESULT_MARK + text + '\n')
}

function readStdin() {
  return new Promise(function (resolve, reject) {
    const chunks = []
    process.stdin.on('data', function (chunk) {
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
    })
    process.stdin.on('end', function () {
      resolve(Buffer.concat(chunks).toString('utf8'))
    })
    process.stdin.on('error', reject)
  })
}

function redirectConsole() {
  const make = function (level) {
    return function () {
      const parts = []
      for (let i = 0; i < arguments.length; i++) parts.push(String(arguments[i]))
      process.stderr.write('[connector] ' + level + ' ' + parts.join(' ').slice(0, MAX_LOG_CHARS) + '\n')
    }
  }
  console.log = make('log')
  console.info = make('info')
  console.warn = make('warn')
  console.error = make('error')
  console.debug = make('debug')
}

/** 封死 node: 内建模块：--permission 已经拦住了实际文件操作，这一层是为了给出准确的报错 */
function blockBuiltinImports() {
  if (typeof module.registerHooks !== 'function') return
  module.registerHooks({
    resolve(specifier, context, nextResolve) {
      const bare = specifier.startsWith('node:') ? specifier.slice(5) : specifier
      if (specifier.startsWith('node:') || BUILTIN_MODULES.has(bare)) {
        throw new Error('外部连接器不允许加载 Node 内建模块：' + specifier)
      }
      return nextResolve(specifier, context)
    },
  })
}

function hostAllowed(host, rules) {
  const target = String(host).toLowerCase()
  const list = Array.isArray(rules) ? rules : []
  for (let i = 0; i < list.length; i++) {
    const rule = String(list[i]).toLowerCase()
    if (rule === '*') return true
    if (rule.slice(0, 2) === '*.') {
      const suffix = rule.slice(1)
      if (target.length > suffix.length && target.slice(-suffix.length) === suffix) return true
      continue
    }
    if (target === rule) return true
  }
  return false
}

function createGuardedFetch(nativeFetch, manifest) {
  if (typeof nativeFetch !== 'function') {
    return async function () {
      throw new Error('当前运行时没有可用的网络能力')
    }
  }
  const rules = (manifest.permissions && manifest.permissions.network) || []
  const limits = manifest.limits || {}
  const maxTimeout = limits.timeoutMs || 15000
  const maxBytes = limits.maxResponseBytes || 2097152

  return async function guardedFetch(rawUrl, init) {
    const options = init || {}
    let url
    try {
      url = new URL(String(rawUrl))
    } catch (e) {
      throw new Error('请求地址不合法：' + String(rawUrl))
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      throw new Error('只允许 http/https 请求')
    }
    if (!hostAllowed(url.hostname, rules)) {
      throw new Error('没有访问 ' + url.hostname + ' 的网络权限，请在清单 permissions.network 里声明')
    }

    const timeoutMs = Math.min(maxTimeout, Math.max(1000, Number(options.timeoutMs) || maxTimeout))
    const limit = Math.min(maxBytes, Math.max(1024, Number(options.maxBytes) || maxBytes))
    const controller = new AbortController()
    const timer = setTimeout(function () {
      controller.abort()
    }, timeoutMs)

    let response
    try {
      response = await nativeFetch(url.toString(), {
        method: options.method,
        headers: options.headers,
        body: options.body,
        signal: controller.signal,
      })
    } catch (e) {
      if (e && e.name === 'AbortError') throw new Error('请求超时')
      throw new Error('无法连接到上游服务')
    } finally {
      clearTimeout(timer)
    }

    const headers = {}
    response.headers.forEach(function (value, key) {
      headers[key] = value
    })

    let cached = null
    async function bodyText() {
      if (cached !== null) return cached
      if (!response.body) {
        cached = ''
        return cached
      }
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let received = 0
      let text = ''
      for (;;) {
        const step = await reader.read()
        if (step.done) break
        received += step.value.byteLength
        if (received > limit) {
          try {
            await reader.cancel()
          } catch (e) {
            /* 取消失败不影响报错 */
          }
          throw new Error('上游响应过大')
        }
        text += decoder.decode(step.value, { stream: true })
      }
      text += decoder.decode()
      cached = text
      return cached
    }

    return {
      ok: response.ok,
      status: response.status,
      headers: headers,
      text: bodyText,
      json: async function () {
        const text = await bodyText()
        try {
          return JSON.parse(text)
        } catch (e) {
          throw new Error('上游返回了无法解析的 JSON')
        }
      },
    }
  }
}

function neutralizeGlobals() {
  // 插件只能通过 ctx.fetch 出网，避免用全局 fetch 绕过主机白名单
  try {
    delete globalThis.fetch
  } catch (e) {
    globalThis.fetch = undefined
  }
  // 信号能打到宿主进程上，直接封掉
  try {
    Object.defineProperty(process, 'kill', {
      value: function () {
        throw new Error('外部连接器不允许向进程发送信号')
      },
      writable: false,
      configurable: false,
    })
  } catch (e) {
    /* 已有只读定义时忽略 */
  }
}

function buildContext(req, nativeFetch) {
  const declared = {}
  const secrets = req.manifest.secrets || []
  for (let i = 0; i < secrets.length; i++) declared[secrets[i].key] = true

  return {
    plugin: { id: req.manifest.id, version: req.manifest.version },
    config: Object.freeze(Object.assign({}, req.config || {})),
    secret: function (key) {
      if (!declared[key]) return null
      const value = (req.secret || {})[key]
      return value && value.length > 0 ? value : null
    },
    fetch: createGuardedFetch(nativeFetch, req.manifest),
    log: function (level, message) {
      const safe = level === 'warn' || level === 'error' || level === 'debug' ? level : 'info'
      process.stderr.write(
        '[connector:' + req.manifest.id + '] ' + safe + ' ' + String(message).slice(0, MAX_LOG_CHARS) + '\n',
      )
    },
  }
}

async function main() {
  const raw = await readStdin()
  let req
  try {
    req = JSON.parse(raw)
  } catch (e) {
    emit({ ok: false, message: '沙箱请求不合法' })
    return
  }

  // 先留下原生 fetch，再清理全局与内建模块，顺序不能反
  const nativeFetch = globalThis.fetch
  neutralizeGlobals()
  redirectConsole()
  blockBuiltinImports()

  const ctx = buildContext(req, nativeFetch)

  let namespace
  try {
    namespace = await import(pathToFileURL(path.join(req.pluginDir, req.entry)).href)
  } catch (e) {
    emit({ ok: false, message: '入口模块加载失败：' + ((e && e.message) || String(e)) })
    return
  }

  const impl = namespace && namespace.default ? namespace.default : namespace
  if (!impl || typeof impl !== 'object') {
    emit({ ok: false, message: '入口模块必须 default 导出一个对象' })
    return
  }

  if (req.action === 'probe') {
    emit({
      ok: true,
      value: {
        callTool: typeof impl.callTool === 'function',
        keyword: typeof impl.keyword === 'function',
        test: typeof impl.test === 'function',
      },
    })
    return
  }

  try {
    let value = null
    if (req.action === 'test') {
      if (typeof impl.test === 'function') value = await impl.test(ctx)
    } else if (req.action === 'tool') {
      if (typeof impl.callTool !== 'function') throw new Error('该连接器没有实现 callTool')
      value = await impl.callTool(ctx, { name: req.toolName, args: req.args || {} })
    } else if (req.action === 'keyword') {
      if (typeof impl.keyword === 'function') value = await impl.keyword(ctx, { text: req.text })
    } else {
      throw new Error('未知的沙箱动作：' + String(req.action))
    }
    emit({ ok: true, value: value === undefined ? null : value })
  } catch (e) {
    emit({ ok: false, message: (e && e.message) || String(e) })
  }
}

main().catch(function (e) {
  emit({ ok: false, message: (e && e.message) || String(e) })
})
`
