import { describe, expect, it } from 'vitest'
import {
  ManifestError,
  apkFileName,
  desktopManifestUrl,
  desktopTarget,
  mirrorAndroidApk,
  mirrorDesktopManifest,
  parseAndroidManifest,
  parseDesktopManifest,
} from './manifest'

const SHA = 'a'.repeat(64)

const desktopRaw = {
  version: 'v0.3.0',
  notes: '修复若干问题',
  pub_date: '2026-11-29T00:00:00Z',
  platforms: {
    'windows-x86_64': { url: 'https://github.com/o/r/releases/download/v0.3.0/app.exe', signature: 'sig-win' },
    'linux-x86_64': { url: 'https://github.com/o/r/releases/download/v0.3.0/app.AppImage', signature: 'sig-linux' },
  },
}

describe('desktopTarget', () => {
  it('按平台与架构映射 updater 目标键', () => {
    expect(desktopTarget('win32', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe(
      'windows-x86_64',
    )
    expect(desktopTarget('linux', 'Mozilla/5.0 (X11; Linux x86_64)')).toBe('linux-x86_64')
    expect(desktopTarget('linux', 'Mozilla/5.0 (X11; Linux aarch64)')).toBe('linux-aarch64')
    expect(desktopTarget('darwin', 'Mozilla/5.0 (Macintosh; arm64)')).toBe('darwin-aarch64')
  })

  it('未知平台返回 null', () => {
    expect(desktopTarget('android', '')).toBeNull()
    expect(desktopTarget('web', '')).toBeNull()
  })
})

describe('desktopManifestUrl', () => {
  it('一体版走独立清单', () => {
    expect(desktopManifestUrl(true)).toContain('latest-integrated.json')
    expect(desktopManifestUrl(false)).toContain('latest.json')
    expect(desktopManifestUrl(false)).not.toContain('integrated')
  })
})

describe('parseDesktopManifest', () => {
  it('解析版本、说明与平台条目', () => {
    const manifest = parseDesktopManifest(desktopRaw)
    expect(manifest.version).toBe('0.3.0')
    expect(manifest.notes).toBe('修复若干问题')
    expect(manifest.platforms['windows-x86_64'].signature).toBe('sig-win')
  })

  it('跳过缺少 url 的平台条目', () => {
    const manifest = parseDesktopManifest({
      version: '1.0.0',
      platforms: {
        'windows-x86_64': { url: '', signature: 'x' },
        'linux-x86_64': { url: 'https://e/x', signature: 'y' },
      },
    })
    expect(Object.keys(manifest.platforms)).toEqual(['linux-x86_64'])
  })

  it('缺版本号或没有任何平台时抛错', () => {
    expect(() => parseDesktopManifest({ platforms: { a: { url: 'u' } } })).toThrow(ManifestError)
    expect(() => parseDesktopManifest({ version: '1.0.0', platforms: {} })).toThrow(ManifestError)
    expect(() => parseDesktopManifest('nope')).toThrow(ManifestError)
  })
})

describe('mirrorDesktopManifest', () => {
  it('把所有下载地址改写到镜像前缀', () => {
    const manifest = mirrorDesktopManifest(parseDesktopManifest(desktopRaw), 'https://ghfast.top/')
    expect(manifest.platforms['windows-x86_64'].url).toBe(
      'https://ghfast.top/https://github.com/o/r/releases/download/v0.3.0/app.exe',
    )
    expect(manifest.platforms['windows-x86_64'].signature).toBe('sig-win')
  })

  it('直连时保持原样', () => {
    const manifest = mirrorDesktopManifest(parseDesktopManifest(desktopRaw), '')
    expect(manifest.platforms['linux-x86_64'].url).toContain('github.com')
    expect(manifest.platforms['linux-x86_64'].url).not.toContain('ghfast')
  })
})

describe('parseAndroidManifest', () => {
  const raw = {
    version: '0.3.0',
    notes: '安卓端首次支持自动更新',
    apk: {
      name: 'NenoChat-v0.3.0-android-arm64.apk',
      url: 'https://github.com/o/r/releases/download/v0.3.0/NenoChat.apk',
      sha256: SHA,
      size: 12345678,
    },
  }

  it('解析安装包信息', () => {
    const manifest = parseAndroidManifest(raw)
    expect(manifest.version).toBe('0.3.0')
    expect(manifest.apk.sha256).toBe(SHA)
    expect(manifest.apk.size).toBe(12345678)
  })

  it('校验值非法时抛错', () => {
    expect(() =>
      parseAndroidManifest({ ...raw, apk: { ...raw.apk, sha256: 'abc' } }),
    ).toThrow(ManifestError)
  })

  it('缺少下载地址时抛错', () => {
    expect(() => parseAndroidManifest({ version: '1.0.0', apk: { sha256: SHA } })).toThrow(
      ManifestError,
    )
  })

  it('大小非法时忽略该字段', () => {
    const manifest = parseAndroidManifest({ ...raw, apk: { ...raw.apk, size: -1 } })
    expect(manifest.apk.size).toBeUndefined()
  })
})

describe('安卓安装包改写与命名', () => {
  const apk = {
    url: 'https://github.com/o/r/releases/download/v1/app.apk',
    sha256: SHA,
  }

  it('走镜像前缀', () => {
    expect(mirrorAndroidApk(apk, 'https://gh-proxy.com/').url).toBe(
      `https://gh-proxy.com/${apk.url}`,
    )
  })

  it('缺文件名时按版本兜底', () => {
    expect(apkFileName(apk, '0.3.0')).toBe('NenoChat-0.3.0-android.apk')
    expect(apkFileName({ ...apk, name: 'x.apk' }, '0.3.0')).toBe('x.apk')
  })
})
