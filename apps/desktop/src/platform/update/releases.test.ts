import { describe, expect, it } from 'vitest'
import {
  ReleaseError,
  buildKernelPayload,
  desktopTarget,
  findInstaller,
  findSignature,
  formatSize,
  parseRelease,
  planUpdate,
  smallestAsset,
  stripDownloadTable,
  type DesktopPlan,
} from './releases'

const SHA = 'a'.repeat(64)

/** 形状取自真实 Releases API 响应，保留客户端会用到的字段 */
function apiResponse(overrides: Record<string, unknown> = {}) {
  return {
    tag_name: 'v1.5.0',
    draft: false,
    prerelease: false,
    body: '## 变更\n- 修了一些问题',
    published_at: '2026-11-29T00:00:00Z',
    assets: [
      {
        name: 'NenoChat_1.5.0_x64-setup.exe',
        size: 3_700_000,
        digest: `sha256:${SHA}`,
        browser_download_url: 'https://github.com/o/r/releases/download/v1.5.0/NenoChat_1.5.0_x64-setup.exe',
      },
      {
        name: 'NenoChat_1.5.0_x64-setup.exe.sig',
        size: 800,
        digest: `sha256:${'b'.repeat(64)}`,
        browser_download_url: 'https://github.com/o/r/releases/download/v1.5.0/NenoChat_1.5.0_x64-setup.exe.sig',
      },
      {
        name: 'NenoChat-Integrated_1.5.0_x64-setup.exe',
        size: 52_000_000,
        digest: `sha256:${'c'.repeat(64)}`,
        browser_download_url: 'https://github.com/o/r/releases/download/v1.5.0/NenoChat-Integrated_1.5.0_x64-setup.exe',
      },
      {
        name: 'NenoChat_1.5.0_amd64.AppImage',
        size: 84_000_000,
        digest: `sha256:${'d'.repeat(64)}`,
        browser_download_url: 'https://github.com/o/r/releases/download/v1.5.0/NenoChat_1.5.0_amd64.AppImage',
      },
      {
        name: 'NenoChat-v1.5.0-android-arm64.apk',
        size: 9_800_000,
        digest: `sha256:${'e'.repeat(64)}`,
        browser_download_url: 'https://github.com/o/r/releases/download/v1.5.0/NenoChat-v1.5.0-android-arm64.apk',
      },
    ],
    ...overrides,
  }
}

describe('parseRelease', () => {
  it('去掉 tag 的 v 前缀并解析资产摘要', () => {
    const release = parseRelease(apiResponse())
    expect(release.version).toBe('1.5.0')
    expect(release.tag).toBe('v1.5.0')
    expect(release.notes).toContain('修了一些问题')
    expect(release.assets).toHaveLength(5)
    expect(release.assets[0].sha256).toBe(SHA)
  })

  it('忽略没有名称或下载地址的资产', () => {
    const release = parseRelease(
      apiResponse({
        assets: [
          { name: 'x.exe', size: 1 },
          { browser_download_url: 'https://e/y' },
          { name: 'ok.exe', size: 2, browser_download_url: 'https://e/z' },
        ],
      }),
    )
    expect(release.assets.map((asset) => asset.name)).toEqual(['ok.exe'])
  })

  it('摘要格式不对时留空而不是报错', () => {
    const release = parseRelease(
      apiResponse({
        assets: [{ name: 'a.exe', size: 1, digest: 'md5:abc', browser_download_url: 'https://e/a' }],
      }),
    )
    expect(release.assets[0].sha256).toBe('')
  })

  it('草稿版本、缺 tag 或没有资产时抛错', () => {
    expect(() => parseRelease(apiResponse({ draft: true }))).toThrow(ReleaseError)
    expect(() => parseRelease(apiResponse({ tag_name: '' }))).toThrow(ReleaseError)
    expect(() => parseRelease(apiResponse({ assets: [] }))).toThrow(ReleaseError)
    expect(() => parseRelease('nope')).toThrow(ReleaseError)
  })
})

describe('资产挑选', () => {
  const release = parseRelease(apiResponse())

  it('按变体挑安装包，联网版不会误选一体版', () => {
    expect(findInstaller(release, 'regular', 'win32')?.name).toBe('NenoChat_1.5.0_x64-setup.exe')
    expect(findInstaller(release, 'integrated', 'win32')?.name).toBe(
      'NenoChat-Integrated_1.5.0_x64-setup.exe',
    )
    expect(findInstaller(release, 'regular', 'linux')?.name).toBe('NenoChat_1.5.0_amd64.AppImage')
  })

  it('没有对应平台的安装包时返回 null', () => {
    expect(findInstaller(release, 'regular', 'darwin')).toBeNull()
    expect(findInstaller(release, 'integrated', 'linux')).toBeNull()
  })

  it('签名按安装包名加 .sig 匹配', () => {
    const installer = findInstaller(release, 'regular', 'win32')!
    expect(findSignature(release.assets, installer)?.name).toBe(
      'NenoChat_1.5.0_x64-setup.exe.sig',
    )
    // 一体版这次没有上传签名
    const integrated = findInstaller(release, 'integrated', 'win32')!
    expect(findSignature(release.assets, integrated)).toBeNull()
  })

  it('测速靶子取体积最小的资产', () => {
    expect(smallestAsset(release)?.name).toBe('NenoChat_1.5.0_x64-setup.exe.sig')
  })
})

describe('desktopTarget', () => {
  it('按平台与架构映射目标键', () => {
    expect(desktopTarget('win32', 'Windows NT 10.0; Win64; x64')).toBe('windows-x86_64')
    expect(desktopTarget('linux', 'X11; Linux aarch64')).toBe('linux-aarch64')
    expect(desktopTarget('darwin', 'Macintosh; arm64')).toBe('darwin-aarch64')
    expect(desktopTarget('android', '')).toBeNull()
  })
})

describe('planUpdate', () => {
  it('桌面端返回安装包与签名', () => {
    const plan = planUpdate(parseRelease(apiResponse()), {
      variant: 'regular',
      platform: 'win32',
      userAgent: 'Windows NT 10.0; Win64; x64',
    })
    expect(plan.kind).toBe('desktop')
    if (plan.kind !== 'desktop') return
    expect(plan.target).toBe('windows-x86_64')
    expect(plan.installer.name).toBe('NenoChat_1.5.0_x64-setup.exe')
  })

  it('缺少签名时拒绝安装', () => {
    expect(() =>
      planUpdate(parseRelease(apiResponse()), {
        variant: 'integrated',
        platform: 'win32',
        userAgent: 'Windows NT 10.0; Win64; x64',
      }),
    ).toThrow(/缺少签名文件/)
  })

  it('安卓挑 apk，不关心签名', () => {
    const plan = planUpdate(parseRelease(apiResponse()), {
      variant: 'regular',
      platform: 'android',
      userAgent: 'Android',
    })
    expect(plan.kind).toBe('android')
    if (plan.kind !== 'android') return
    expect(plan.apk.name).toBe('NenoChat-v1.5.0-android-arm64.apk')
    expect(plan.apk.sha256).toHaveLength(64)
  })

  it('没有发布产物的平台直接报错', () => {
    expect(() =>
      planUpdate(parseRelease(apiResponse()), {
        variant: 'regular',
        platform: 'darwin',
        userAgent: 'Macintosh; arm64',
      }),
    ).toThrow(/没有当前平台的安装包/)
  })
})

describe('buildKernelPayload', () => {
  const release = parseRelease(apiResponse())
  const plan = planUpdate(release, {
    variant: 'regular',
    platform: 'win32',
    userAgent: 'Windows NT 10.0; Win64; x64',
  }) as DesktopPlan

  it('下载地址按镜像改写，签名原样带入', () => {
    const payload = buildKernelPayload(release, plan, '  base64sig\n', 'https://gh-proxy.com/')
    expect(payload.version).toBe('1.5.0')
    expect(payload.platforms['windows-x86_64'].url).toBe(
      `https://gh-proxy.com/${plan.installer.url}`,
    )
    expect(payload.platforms['windows-x86_64'].signature).toBe('base64sig')
  })

  it('直连时地址不变', () => {
    const payload = buildKernelPayload(release, plan, 'sig', '')
    expect(payload.platforms['windows-x86_64'].url).toBe(plan.installer.url)
  })
})

describe('formatSize', () => {
  it('按量级切换单位', () => {
    expect(formatSize(900)).toBe('1 KB')
    expect(formatSize(9_800_000)).toBe('9.3 MB')
    expect(formatSize(0)).toBe('-')
  })
})

describe('stripDownloadTable', () => {
  it('剔掉 CI 生成的下载表格，保留变更日志', () => {
    const notes = [
      '<!-- downloads:start -->',
      '## 下载',
      '| 平台 | 文件 |',
      '<!-- downloads:end -->',
      '',
      '## 变更',
      '- 修了 A',
    ].join('\n')
    const cleaned = stripDownloadTable(notes)
    expect(cleaned).not.toContain('下载')
    expect(cleaned).toContain('## 变更')
    expect(cleaned).toContain('- 修了 A')
  })

  it('没有表格时原样返回', () => {
    expect(stripDownloadTable('## 变更\n- x')).toBe('## 变更\n- x')
  })
})
