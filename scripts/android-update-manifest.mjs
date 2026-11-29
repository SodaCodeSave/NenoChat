#!/usr/bin/env node
// 生成 Android 端更新清单：算出 APK 的 SHA-256 与大小，连同版本号、发布说明一起写成
// latest-android.json。桌面端的清单由 updater 产物生成，两者分开可以避免桌面端解析到
// 没有签名段的安卓条目。
import { createHash } from 'node:crypto'
import { createReadStream, statSync, writeFileSync } from 'node:fs'
import { basename } from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = process.env.GITHUB_REPOSITORY || 'SodaCodeSave/NenoChat'

function parseArgs(argv) {
  const args = {}
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) {
      const key = argv[i].slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase())
      args[key] = argv[i + 1]
    }
  }
  return args
}

/** 分片计算摘要，避免把几十兆的 APK 整个读进内存 */
export async function sha256File(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

/** 组装清单对象；tag 带不带 v 都行，写进清单的版本号统一去掉 v */
export function buildAndroidManifest({ tag, name, size, sha256, notes = '', now = new Date() }) {
  const version = tag.replace(/^v/, '')
  return {
    variant: 'regular',
    version,
    pub_date: now.toISOString(),
    notes,
    apk: {
      name,
      url: `https://github.com/${REPO}/releases/download/${tag}/${encodeURIComponent(name)}`,
      sha256,
      size,
    },
  }
}

/** 拉 Release 正文作为更新说明，失败时返回空串而不是中断流水线 */
async function fetchReleaseNotes(tag, token) {
  if (!token) return ''
  try {
    const response = await fetch(
      `https://api.github.com/repos/${REPO}/releases/tags/${encodeURIComponent(tag)}`,
      {
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/vnd.github+json',
          'user-agent': 'nenochat-updater-manifests',
        },
      },
    )
    if (!response.ok) return ''
    const release = await response.json()
    return String(release.body ?? '').trim()
  } catch {
    return ''
  }
}

async function main() {
  const { tag, apk, out } = parseArgs(process.argv.slice(2))
  for (const [key, value] of Object.entries({ tag, apk, out })) {
    if (!value) {
      console.error(`缺少 --${key} 参数`)
      process.exit(1)
    }
  }

  const name = basename(apk)
  const size = statSync(apk).size
  const sha256 = await sha256File(apk)
  const notes = await fetchReleaseNotes(tag, process.env.GITHUB_TOKEN || process.env.GH_TOKEN)

  const manifest = buildAndroidManifest({ tag, name, size, sha256, notes })
  writeFileSync(out, JSON.stringify(manifest, null, 2))
  console.log(
    `[android-manifest] ${manifest.version} ${name} ${sha256.slice(0, 12)}… -> ${out}`,
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error('[android-manifest]', e instanceof Error ? e.message : e)
    process.exit(1)
  })
}
