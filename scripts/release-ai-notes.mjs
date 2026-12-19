#!/usr/bin/env node
// 归纳两个版本之间的提交与 PR，生成面向用户的中文更新说明。
import { rm, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

export const SYSTEM_PROMPT = `你是 NenoChat 的发版说明撰写者。把给定的提交与合并 PR 归纳成面向普通用户的中文更新说明，风格参考正规软件产品的官方更新日志。

严格遵守：
1. 只输出 Markdown 正文，不要代码块包裹，不要解释，不要寒暄。
2. 按下面的顺序组织内容，除标题与概述外，没有对应内容的区块整节省略：
   第一行写一级标题，用本次实际版本替换示例中的版本号，例如“# v1.2.0 更新说明”。
   标题下写一句总体概述，概括本次版本的整体方向，不要罗列具体条目。
   ## 重大更新
   - 从所有变更里挑出最重要、最值得用户关注的一项，单独放在这里重点说明。
   - 用具体、用户能理解的语言写清楚这项更新是什么、对用户有什么意义。
   - 只有确实存在值得强调的重要更新时才输出这一节，否则整节省略。
   ## 新增功能
   - 除重大更新外，能明确看出新增了什么功能时逐条列出，每条写清楚加了什么，例如“添加了应用内更新功能，可直接在设置中检查并安装新版本”。
   - 同一功能在本版本内先新增、后优化或修 bug 的，合并成这一节里的一条，只写最终成型的样子，不要在体验优化或问题修复里再重复这条功能。
   ## 问题修复
   - 全部 bug 修复归到这一节，逐条写清楚修复了什么，让用户知道哪些问题已解决。
   - 多个提交修复同一处问题的，合并成一条，不要拆开重复。
   ## 体验优化
   - 性能优化、界面调整、体验改进归到这一节，逐条写清楚优化了哪里的体验。
   - 多个提交优化同一处的，合并成一条，不要拆开重复；不同功能或不同地方的仍分开写。
3. 以下改动与用户无关，一律不要写进任何一节：CI 与构建流水线、.gitignore、README 与其他文档、依赖升级、测试代码、版本号同步、内部重构与代码整理。
4. 每一节内的条目都用“- ”开头逐条列出，不要把所有内容压成一句话。
5. 尽量简洁：同一处改动只留一条，表述精炼，不堆砌重复的修饰词；但合并后的条目仍要写清楚改了什么。
6. 禁止出现提交哈希、PR 编号、文件名、模块名、开发者名字或 commit 原文。
7. 语气专业克制，像正规软件产品的官方更新日志。
8. 全部使用中文。`

/** Release 列表按创建时间倒序，取当前版本之后最近的一个正式版本 */
export function pickPreviousRelease(releases, currentTag) {
  const list = Array.isArray(releases) ? releases : []
  const index = list.findIndex((item) => item?.tag_name === currentTag)
  if (index < 0) return null
  for (let i = index + 1; i < list.length; i += 1) {
    const item = list[i]
    if (item && !item.draft && item.tag_name !== currentTag) return item
  }
  return null
}

/** 把变更数据整理成给模型的输入 */
export function buildUserPrompt({ repo, tag, previousTag, commits, prs }) {
  return [
    `仓库：${repo}`,
    `版本：${previousTag} → ${tag}`,
    '',
    '提交记录：',
    ...(commits.length ? commits.map((line) => `- ${line}`) : ['（无）']),
    '',
    '合并的 Pull Request：',
    ...(prs.length ? prs.map((pr) => `- #${pr.number} ${pr.title}`) : ['（无）']),
  ].join('\n')
}

/** 去掉模型偶尔套上的 markdown 代码围栏 */
export function cleanNotes(text) {
  let out = String(text ?? '').trim()
  const fenced = out.match(/^```(?:markdown|md)?\s*\r?\n([\s\S]*?)\r?\n```\s*$/i)
  if (fenced) out = fenced[1].trim()
  return out
}

async function github(token, path, init = {}) {
  const response = await fetch(`https://api.github.com${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/vnd.github+json',
      'content-type': 'application/json',
      'user-agent': 'nenochat-release-ai-notes',
      ...(init.headers ?? {}),
    },
  })
  if (!response.ok) {
    throw new Error(`GitHub API ${path} 返回 ${response.status}：${await response.text()}`)
  }
  return response.json()
}

/** 调用 OpenAI 兼容的 chat/completions 接口 */
export async function requestNotes({ baseURL, apiKey, model, messages, fetchImpl = fetch }) {
  const url = `${String(baseURL).replace(/\/+$/, '')}/chat/completions`
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${apiKey}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ model, messages, temperature: 0.3 }),
  })
  if (!response.ok) {
    throw new Error(`AI 接口返回 ${response.status}：${await response.text()}`)
  }
  const data = await response.json()
  const content = data?.choices?.[0]?.message?.content
  if (typeof content !== 'string' || !content.trim()) throw new Error('AI 接口未返回说明内容')
  return cleanNotes(content)
}

function isoDate(value) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10)
}

async function main() {
  const repo = process.env.GITHUB_REPOSITORY
  const tag = process.env.GITHUB_REF_NAME
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN
  const baseURL = process.env.RELEASE_AI_BASE_URL
  const apiKey = process.env.RELEASE_AI_API_KEY
  const model = process.env.RELEASE_AI_MODEL
  const output = process.env.RELEASE_AI_NOTES_FILE || '.release-ai-notes.md'

  // 先清掉旧文件，避免本次生成失败时误用上一次的说明
  await rm(output, { force: true })

  if (!baseURL || !apiKey || !model) {
    console.log('未配置 RELEASE_AI_*，跳过 AI 更新说明')
    return
  }
  if (!repo || !tag || !token) {
    throw new Error('缺少 GITHUB_REPOSITORY / GITHUB_REF_NAME / GITHUB_TOKEN')
  }

  const releases = await github(token, `/repos/${repo}/releases?per_page=100`)
  const current = releases.find((item) => item?.tag_name === tag)
  if (!current) throw new Error(`未在 release 列表中找到 ${tag}`)
  const previous = pickPreviousRelease(releases, tag)
  if (!previous) throw new Error('找不到上一个 release，无法确定变更范围')

  const compare = await github(
    token,
    `/repos/${repo}/compare/${encodeURIComponent(previous.tag_name)}...${encodeURIComponent(tag)}`,
  )
  const commits = (compare.commits ?? [])
    .map((item) => String(item?.commit?.message ?? '').split('\n')[0].trim())
    .filter(Boolean)

  const from = isoDate(previous.published_at ?? previous.created_at)
  const to = isoDate(current.published_at ?? current.created_at)
  let prs = []
  if (from && to) {
    const query = `repo:${repo} is:pr is:merged merged:${from}..${to}`
    const found = await github(
      token,
      `/search/issues?q=${encodeURIComponent(query)}&per_page=100&sort=created&order=asc`,
    )
    prs = (found.items ?? [])
      .filter((item) => item?.number && item?.title)
      .map((item) => ({ number: item.number, title: item.title }))
  }

  if (commits.length === 0 && prs.length === 0) {
    throw new Error('本次版本没有可归纳的提交或 PR')
  }

  const messages = [
    { role: 'system', content: SYSTEM_PROMPT },
    {
      role: 'user',
      content: buildUserPrompt({ repo, tag, previousTag: previous.tag_name, commits, prs }),
    },
  ]
  const notes = await requestNotes({ baseURL, apiKey, model, messages })
  await writeFile(output, notes, 'utf8')
  console.log(`已生成 AI 更新说明 → ${output}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    // AI 只是增强项，失败时回退到 GitHub 原生说明，不阻断发版
    console.warn(`[release-ai-notes] 跳过 AI 更新说明：${e instanceof Error ? e.message : e}`)
  })
}
