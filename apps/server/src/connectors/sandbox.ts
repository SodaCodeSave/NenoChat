import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import type { ConnectorManifest } from '@nenochat/shared'
import { dataDir } from '../db'
import { RUNNER_SOURCE } from './sandbox/runner-source'

/**
 * 外部连接器沙箱。
 *
 * 每次调用都起一个独立的 Node 子进程，带 `--permission`：
 * 文件读写、child_process、worker_threads、原生插件加载全部由 Node 运行时在
 * C++ 层拒绝，只放行「读插件自己的目录」这一条。子进程里再封掉 `node:*` 内建
 * 模块导入、全局 fetch 与 process.kill，插件只能通过 ctx 拿到受控能力。
 *
 * 代价是每次调用多一次进程启动（Windows 上约 300ms），换来的是插件即使
 * 主动作恶也碰不到服务器的任何文件与进程。
 */

/** 外部连接器实现违反契约时抛出的错误，文案面向插件作者 */
export class ConnectorPluginError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ConnectorPluginError'
  }
}

export type SandboxAction = 'probe' | 'test' | 'tool' | 'keyword'

export interface SandboxRequest {
  pluginDir: string
  entry: string
  manifest: ConnectorManifest
  action: SandboxAction
  config?: Record<string, unknown>
  secret?: Record<string, string>
  toolName?: string
  args?: Record<string, unknown>
  text?: string
  timeoutMs?: number
}

export interface SandboxProbe {
  callTool: boolean
  keyword: boolean
  test: boolean
}

const RESULT_MARK = '@@NENO_CONNECTOR_RESULT@@'
const MAX_OUTPUT_BYTES = 64 * 1024
/** 子进程启动 + 权限模型初始化的宽限，执行超时在这之上另算 */
const STARTUP_GRACE_MS = 8_000
/** 同时存活的外接进程上限，防止一次闲聊拉起几十个进程 */
const MAX_CONCURRENT = 8

let active = 0
let runnerPath: string | null = null

function ensureRunner(): string {
  if (runnerPath && fs.existsSync(runnerPath)) return runnerPath
  const dir = path.join(dataDir(), 'connectors', '.runner')
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'runner.mjs')
  const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
  if (current !== RUNNER_SOURCE) fs.writeFileSync(file, RUNNER_SOURCE, 'utf8')
  runnerPath = file
  return file
}

/** 权限模型的启动参数：Node 22.5 起是正式 flag，20/21 走实验名 */
export function permissionFlag(): string | null {
  const [majorRaw, minorRaw] = process.versions.node.split('.')
  const major = Number(majorRaw)
  const minor = Number(minorRaw)
  if (!Number.isFinite(major)) return null
  if (major > 22) return '--permission'
  if (major === 22) return minor >= 5 ? '--permission' : '--experimental-permission'
  if (major === 21 || (major === 20 && minor >= 0)) return '--experimental-permission'
  return null
}

export function sandboxSupported(): boolean {
  return permissionFlag() !== null
}

interface RawResult {
  ok: boolean
  value?: unknown
  message?: string
}

/**
 * 在沙箱里执行一次插件调用。
 * 超时或进程异常退出都以 ConnectorPluginError 抛出，调用方按普通失败处理。
 */
export async function runSandbox(request: SandboxRequest): Promise<unknown> {
  const flag = permissionFlag()
  if (!flag) {
    throw new ConnectorPluginError(
      `当前 Node 版本（${process.versions.node}）不支持权限模型，无法安全运行外部连接器；请升级到 Node 20.11 以上`,
    )
  }
  if (active >= MAX_CONCURRENT) {
    throw new ConnectorPluginError('连接器调用过于频繁，请稍后再试')
  }

  const runner = ensureRunner()
  const timeoutMs = request.timeoutMs ?? request.manifest.limits?.timeoutMs ?? 15_000
  const totalTimeout = timeoutMs + STARTUP_GRACE_MS

  const env: NodeJS.ProcessEnv = { ...process.env }
  // 宿主注入的 NODE_OPTIONS 可能带 --require 预加载脚本，权限模型下会直接拒绝启动
  delete env.NODE_OPTIONS

  const args = [
    flag,
    '--no-warnings',
    `--allow-fs-read=${request.pluginDir}`,
    `--allow-fs-read=${runner}`,
    runner,
  ]

  active += 1

  return await new Promise<unknown>((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env,
      windowsHide: true,
    })

    let stdout = ''
    let stderr = ''
    let settled = false

    const finish = (action: () => void): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        child.kill('SIGKILL')
      } catch {
        /* 已退出 */
      }
      active = Math.max(0, active - 1)
      action()
    }

    const timer = setTimeout(() => {
      finish(() => reject(new ConnectorPluginError(`连接器执行超过 ${Math.round(totalTimeout / 1000)} 秒，已中止`)))
    }, totalTimeout)

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
      if (stdout.length > MAX_OUTPUT_BYTES) {
        finish(() => reject(new ConnectorPluginError('连接器输出过长，已中止')))
        return
      }
      const index = stdout.lastIndexOf(RESULT_MARK)
      if (index < 0) return
      const rest = stdout.slice(index + RESULT_MARK.length)
      const newline = rest.indexOf('\n')
      if (newline < 0) return
      let parsed: RawResult
      try {
        parsed = JSON.parse(rest.slice(0, newline)) as RawResult
      } catch {
        finish(() => reject(new ConnectorPluginError('连接器返回了无法解析的结果')))
        return
      }
      if (parsed.ok) {
        finish(() => resolve(parsed.value ?? null))
      } else {
        finish(() => reject(new ConnectorPluginError(parsed.message || '连接器执行失败')))
      }
    })

    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < MAX_OUTPUT_BYTES) stderr += chunk.toString('utf8')
    })

    child.on('error', (e) => {
      finish(() => reject(new ConnectorPluginError(`无法启动连接器沙箱：${e.message}`)))
    })

    child.on('close', (code) => {
      if (settled) return
      const detail = stderr.trim().split('\n').slice(-3).join(' ').slice(0, 300)
      finish(() =>
        reject(
          new ConnectorPluginError(
            detail
              ? `连接器进程异常退出（code ${code}）：${detail}`
              : `连接器进程异常退出（code ${code}）`,
          ),
        ),
      )
    })

    const payload = JSON.stringify({
      pluginDir: request.pluginDir,
      entry: request.entry,
      manifest: request.manifest,
      action: request.action,
      config: request.config ?? {},
      secret: request.secret ?? {},
      toolName: request.toolName,
      args: request.args ?? {},
      text: request.text ?? '',
    })
    child.stdin.end(payload, 'utf8')
  })
}

/** 加载时探一次：确认入口能 import、该有的钩子都在 */
export async function probeSandbox(
  pluginDir: string,
  entry: string,
  manifest: ConnectorManifest,
): Promise<SandboxProbe> {
  const raw = await runSandbox({ pluginDir, entry, manifest, action: 'probe' })
  const value = (raw ?? {}) as Partial<SandboxProbe>
  const probe: SandboxProbe = {
    callTool: value.callTool === true,
    keyword: value.keyword === true,
    test: value.test === true,
  }
  if (manifest.modes.includes('tool') && !probe.callTool) {
    throw new ConnectorPluginError('清单声明了工具模式，但入口模块没有导出 callTool')
  }
  if (manifest.modes.includes('keyword') && !probe.keyword) {
    throw new ConnectorPluginError('清单声明了关键词模式，但入口模块没有导出 keyword')
  }
  return probe
}
