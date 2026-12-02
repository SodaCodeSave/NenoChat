import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { inflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'

const ICONS_DIR = fileURLToPath(new URL('../../src-tauri/icons/', import.meta.url))
const WORKFLOW = fileURLToPath(
  new URL('../../../../.github/workflows/release-build.yml', import.meta.url),
)

interface PngInfo {
  width: number
  height: number
  alphaAt: (x: number, y: number) => number
  opaqueBounds: () => { left: number; top: number; right: number; bottom: number }
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  return pb <= pc ? b : c
}

function decodePng(file: string): PngInfo {
  const buffer = readFileSync(file)
  expect([...buffer.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10])

  let offset = 8
  let width = 0
  let height = 0
  const idat: Buffer[] = []
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset)
    const type = buffer.toString('ascii', offset + 4, offset + 8)
    const data = buffer.subarray(offset + 8, offset + 8 + length)
    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      expect(data[8]).toBe(8)
      expect(data[9]).toBe(6)
      expect(data[12]).toBe(0)
    } else if (type === 'IDAT') {
      idat.push(data)
    }
    offset += 12 + length
    if (type === 'IEND') break
  }

  const stride = width * 4
  const raw = inflateSync(Buffer.concat(idat))
  const pixels = Buffer.alloc(height * stride)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]
    const rowStart = y * (stride + 1) + 1
    const outStart = y * stride
    for (let i = 0; i < stride; i++) {
      const value = raw[rowStart + i]
      const left = i >= 4 ? pixels[outStart + i - 4] : 0
      const up = y > 0 ? pixels[outStart - stride + i] : 0
      const upLeft = y > 0 && i >= 4 ? pixels[outStart - stride + i - 4] : 0
      let restored = value
      if (filter === 1) restored = value + left
      else if (filter === 2) restored = value + up
      else if (filter === 3) restored = value + ((left + up) >> 1)
      else if (filter === 4) restored = value + paeth(left, up, upLeft)
      else expect(filter).toBe(0)
      pixels[outStart + i] = restored & 0xff
    }
  }

  const alphaAt = (x: number, y: number): number => pixels[y * stride + x * 4 + 3]

  return {
    width,
    height,
    alphaAt,
    opaqueBounds: () => {
      let left = width
      let top = height
      let right = -1
      let bottom = -1
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          if (alphaAt(x, y) === 0) continue
          if (x < left) left = x
          if (x > right) right = x
          if (y < top) top = y
          if (y > bottom) bottom = y
        }
      }
      return { left, top, right, bottom }
    },
  }
}

describe('品牌图标资源', () => {
  it('清单引用完整并与 Android 背景色一致', () => {
    const manifest = JSON.parse(
      readFileSync(path.join(ICONS_DIR, 'icon-manifest.json'), 'utf8'),
    ) as Record<string, string>
    expect(manifest.default).toBe('app-icon.png')
    expect(manifest.android_fg).toBe('app-icon-android-fg.png')
    expect(manifest.bg_color).toBe('#A78BFA')
    for (const name of [manifest.default, manifest.android_fg]) {
      expect(existsSync(path.join(ICONS_DIR, name))).toBe(true)
    }
    const background = readFileSync(
      path.join(ICONS_DIR, 'android/values/ic_launcher_background.xml'),
      'utf8',
    )
    expect(background).toContain(manifest.bg_color)
  })

  it('Android 自适应图标前景保留安全区留白', () => {
    for (const density of ['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi']) {
      const png = decodePng(
        path.join(ICONS_DIR, 'android', `mipmap-${density}`, 'ic_launcher_foreground.png'),
      )
      const bounds = png.opaqueBounds()
      const ratio =
        Math.max(bounds.right - bounds.left + 1, bounds.bottom - bounds.top + 1) / png.width
      expect(ratio).toBeGreaterThan(0.55)
      expect(ratio).toBeLessThan(0.7)
    }
  })

  it('Android 启动器配置引用品牌前景与背景色', () => {
    const launcher = readFileSync(
      path.join(ICONS_DIR, 'android/mipmap-anydpi-v26/ic_launcher.xml'),
      'utf8',
    )
    expect(launcher).toContain('@mipmap/ic_launcher_foreground')
    expect(launcher).toContain('@color/ic_launcher_background')
  })

  it('桌面与 iOS 图标尺寸完整', () => {
    for (const [name, size] of [
      ['32x32.png', 32],
      ['64x64.png', 64],
      ['128x128.png', 128],
      ['128x128@2x.png', 256],
      ['icon.png', 512],
      ['ios/AppIcon-512@2x.png', 1024],
    ] as const) {
      const png = decodePng(path.join(ICONS_DIR, name))
      expect(png.width).toBe(size)
      expect(png.height).toBe(size)
    }
    expect(existsSync(path.join(ICONS_DIR, 'icon.ico'))).toBe(true)
    expect(existsSync(path.join(ICONS_DIR, 'icon.icns'))).toBe(true)
  })

  it('CI 从品牌清单生成 Android 图标', () => {
    const workflow = readFileSync(WORKFLOW, 'utf8')
    expect(workflow).toContain('tauri icon src-tauri/icons/icon-manifest.json')
    expect(workflow).not.toContain('tauri icon src-tauri/icons/icon.png')
  })
})
