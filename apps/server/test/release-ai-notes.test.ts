import { describe, expect, it, vi } from 'vitest'
import {
  SYSTEM_PROMPT,
  buildUserPrompt,
  cleanNotes,
  pickPreviousRelease,
  requestNotes,
} from '../../../scripts/release-ai-notes.mjs'

describe('pickPreviousRelease', () => {
  const releases = [
    { tag_name: 'v1.2.0' },
    { tag_name: 'v1.1.5', draft: true },
    { tag_name: 'v1.1.0' },
  ]

  it('跳过草稿版本，取当前版本之后最近的正式版本', () => {
    expect(pickPreviousRelease(releases, 'v1.2.0')?.tag_name).toBe('v1.1.0')
  })

  it('找不到当前版本时返回 null', () => {
    expect(pickPreviousRelease(releases, 'v9.9.9')).toBeNull()
  })

  it('没有上一个版本时返回 null', () => {
    expect(pickPreviousRelease([releases[0]], 'v1.2.0')).toBeNull()
  })
})

describe('buildUserPrompt', () => {
  it('包含版本范围和两类变更', () => {
    const prompt = buildUserPrompt({
      repo: 'o/r',
      tag: 'v1.2.0',
      previousTag: 'v1.1.0',
      commits: ['feat: 添加应用内更新'],
      prs: [{ number: 12, title: '修复登录失效' }],
    })
    expect(prompt).toContain('v1.1.0 → v1.2.0')
    expect(prompt).toContain('- feat: 添加应用内更新')
    expect(prompt).toContain('- #12 修复登录失效')
  })

  it('没有变更时标注为空', () => {
    const prompt = buildUserPrompt({
      repo: 'o/r',
      tag: 'v1',
      previousTag: 'v0',
      commits: [],
      prs: [],
    })
    expect(prompt).toContain('（无）')
  })
})

describe('cleanNotes', () => {
  it('去掉模型偶尔套上的 markdown 围栏', () => {
    expect(cleanNotes('```markdown\n### 新增功能\n- 加了东西\n```')).toBe(
      '### 新增功能\n- 加了东西',
    )
  })

  it('普通文本只去首尾空白', () => {
    expect(cleanNotes('  ### 问题修复\n- 修了问题  ')).toBe('### 问题修复\n- 修了问题')
  })
})

describe('SYSTEM_PROMPT', () => {
  it('约束三类小节与措辞', () => {
    expect(SYSTEM_PROMPT).toContain('### 新增功能')
    expect(SYSTEM_PROMPT).toContain('### 问题修复')
    expect(SYSTEM_PROMPT).toContain('### 体验优化')
    expect(SYSTEM_PROMPT).toContain('修复了一些已知的问题')
  })
})

describe('requestNotes', () => {
  it('按 OpenAI 兼容接口发请求并取回说明', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: '### 新增功能\n- 加了东西' } }],
      }),
    }))
    const notes = await requestNotes({
      baseURL: 'https://api.example.com/v1/',
      apiKey: 'test-key',
      model: 'test-model',
      messages: [{ role: 'user', content: 'hi' }],
      fetchImpl,
    })

    expect(notes).toBe('### 新增功能\n- 加了东西')
    const [url, init] = fetchImpl.mock.calls[0]
    expect(url).toBe('https://api.example.com/v1/chat/completions')
    expect(init.headers.authorization).toBe('Bearer test-key')
    expect(JSON.parse(init.body).model).toBe('test-model')
  })

  it('接口报错时抛出异常', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: false,
      status: 500,
      text: async () => 'boom',
    }))
    await expect(
      requestNotes({
        baseURL: 'https://api.example.com/v1',
        apiKey: 'k',
        model: 'm',
        messages: [],
        fetchImpl,
      }),
    ).rejects.toThrow('AI 接口返回 500')
  })
})
