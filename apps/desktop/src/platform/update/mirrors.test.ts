import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BUILTIN_MIRRORS,
  DEFAULT_SOURCE_CONFIG,
  allPrefixes,
  apiCandidates,
  applyMirror,
  bestProbe,
  isUsablePrefix,
  loadSourceConfig,
  mirrorCandidates,
  normalizePrefix,
  resolveConfig,
  saveSourceConfig,
  sortProbes,
  type UpdateSourceConfig,
} from './mirrors'

function config(partial: Partial<UpdateSourceConfig> = {}): UpdateSourceConfig {
  return { ...DEFAULT_SOURCE_CONFIG, ...partial }
}

describe('normalizePrefix', () => {
  it('补齐协议与结尾斜杠', () => {
    expect(normalizePrefix('gh-proxy.com')).toBe('https://gh-proxy.com/')
    expect(normalizePrefix('https://ghfast.top')).toBe('https://ghfast.top/')
    expect(normalizePrefix('  https://ghproxy.net//  ')).toBe('https://ghproxy.net/')
  })

  it('空输入返回空串', () => {
    expect(normalizePrefix('')).toBe('')
    expect(normalizePrefix('   ')).toBe('')
  })

  it('保留非 http 协议以便后续判定为非法', () => {
    expect(normalizePrefix('ftp://example.com')).toBe('ftp://example.com/')
    expect(isUsablePrefix(normalizePrefix('ftp://example.com'))).toBe(false)
  })
})

describe('applyMirror', () => {
  const raw = 'https://github.com/o/r/releases/download/v1/app.exe'

  it('空前缀表示直连', () => {
    expect(applyMirror('', raw)).toBe(raw)
  })

  it('拼接前缀', () => {
    expect(applyMirror('https://gh-proxy.com/', raw)).toBe(
      `https://gh-proxy.com/${raw}`,
    )
  })

  it('已经带前缀的地址不重复拼接', () => {
    const once = applyMirror('https://gh-proxy.com/', raw)
    expect(applyMirror('https://gh-proxy.com/', once)).toBe(once)
  })
})

describe('allPrefixes', () => {
  it('自定义排在预设之前并去重', () => {
    const list = allPrefixes(
      config({ custom: ['https://my.mirror', 'https://gh-proxy.com/'] }),
    )
    expect(list[0]).toBe('https://my.mirror/')
    expect(list.filter((prefix) => prefix === 'https://gh-proxy.com/')).toHaveLength(1)
    expect(list).toContain('https://ghfast.top/')
  })

  it('过滤非法前缀', () => {
    const list = allPrefixes(config({ custom: ['ftp://bad.host', 'not a url'] }))
    expect(list).not.toContain('ftp://bad.host/')
    expect(list).toHaveLength(BUILTIN_MIRRORS.length)
  })
})

describe('mirrorCandidates', () => {
  it('直连模式只给直连', () => {
    expect(mirrorCandidates(config({ mode: 'direct' }))).toEqual([''])
  })

  it('固定模式优先选中项并以直连兜底', () => {
    expect(
      mirrorCandidates(config({ mode: 'fixed', selected: 'https://ghfast.top' })),
    ).toEqual(['https://ghfast.top/', ''])
  })

  it('固定项非法时退回直连', () => {
    expect(mirrorCandidates(config({ mode: 'fixed', selected: 'ftp://bad' }))).toEqual([''])
  })

  it('自动模式按测速结果排序，未测速的按原顺序补齐，直连始终最后', () => {
    const candidates = mirrorCandidates(
      config({ mode: 'auto', custom: ['https://my.mirror'] }),
      ['https://ghfast.top/', 'https://my.mirror/'],
    )
    expect(candidates.slice(0, 2)).toEqual(['https://ghfast.top/', 'https://my.mirror/'])
    expect(candidates.at(-1)).toBe('')
    expect(candidates).not.toContain(undefined)
  })

  it('测速结果里已删除的前缀会被丢掉', () => {
    const candidates = mirrorCandidates(config({ mode: 'auto' }), [
      'https://gone.mirror/',
      'https://ghfast.top/',
    ])
    expect(candidates[0]).toBe('https://ghfast.top/')
    expect(candidates).not.toContain('https://gone.mirror/')
  })
})

describe('probe 排序', () => {
  const probes = [
    { prefix: 'https://slow/', ms: 900 },
    { prefix: 'https://dead/', ms: null },
    { prefix: 'https://fast/', ms: 120 },
  ]

  it('按延迟升序，失败项排最后', () => {
    expect(sortProbes(probes).map((item) => item.prefix)).toEqual([
      'https://fast/',
      'https://slow/',
      'https://dead/',
    ])
  })

  it('最快项忽略失败项', () => {
    expect(bestProbe(probes)?.prefix).toBe('https://fast/')
    expect(bestProbe([{ prefix: 'https://dead/', ms: null }])).toBeNull()
  })
})

describe('apiCandidates', () => {
  it('自动模式把已知支持 api 转发的镜像排在最前', () => {
    const list = apiCandidates(config({ mode: 'auto' }))
    expect(list[0]).toBe('https://gh-proxy.com/')
    expect(list).not.toContain('')
  })

  it('固定镜像时只给选中的那一个', () => {
    expect(apiCandidates(config({ mode: 'fixed', selected: 'https://ghfast.top' }))).toEqual([
      'https://ghfast.top/',
    ])
  })

  it('直连模式没有镜像可用', () => {
    expect(apiCandidates(config({ mode: 'direct' }))).toEqual([])
  })
})

describe('配置读写', () => {
  beforeEach(() => {
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key),
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('没有记录时给默认配置', () => {
    expect(loadSourceConfig()).toEqual(DEFAULT_SOURCE_CONFIG)
  })

  it('写入后能读回，前缀会被规范化', () => {
    saveSourceConfig({ mode: 'fixed', selected: 'ghfast.top', custom: ['my.mirror'] })
    const loaded = loadSourceConfig()
    expect(loaded.mode).toBe('fixed')
    expect(loaded.selected).toBe('https://ghfast.top/')
    expect(loaded.custom).toEqual(['https://my.mirror/'])
  })

  it('损坏的 JSON 回落默认值', () => {
    localStorage.setItem('nenochat.update.source', '{oops')
    expect(loadSourceConfig()).toEqual(DEFAULT_SOURCE_CONFIG)
  })

  it('非法字段被纠正', () => {
    expect(resolveConfig({ mode: 'bogus', custom: ['ftp://x', 42], selected: '' })).toEqual({
      mode: 'auto',
      selected: DEFAULT_SOURCE_CONFIG.selected,
      custom: [],
    })
  })
})
