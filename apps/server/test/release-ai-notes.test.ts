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
  it('约束版本抬头、总体概述与四类小节', () => {
    expect(SYSTEM_PROMPT).toContain('# v1.2.0 更新说明')
    expect(SYSTEM_PROMPT).toContain('总体概述')
    expect(SYSTEM_PROMPT).toContain('## 重大更新')
    expect(SYSTEM_PROMPT).toContain('## 新增功能')
    expect(SYSTEM_PROMPT).toContain('## 问题修复')
    expect(SYSTEM_PROMPT).toContain('## 体验优化')
  })

  it('要求修复与优化逐条具体写，不再笼统概括', () => {
    expect(SYSTEM_PROMPT).not.toContain('修复了一些已知的问题')
    expect(SYSTEM_PROMPT).toContain('逐条写清楚修复了什么')
    expect(SYSTEM_PROMPT).toContain('逐条写清楚优化了哪里的体验')
  })

  it('重大更新只在确实存在时才输出', () => {
    expect(SYSTEM_PROMPT).toContain('只有确实存在值得强调的重要更新时才输出这一节')
  })

  it('全局排除 CI、文档、依赖、测试、重构等非用户改动', () => {
    for (const term of ['CI', '.gitignore', 'README', '依赖升级', '测试代码', '内部重构']) {
      expect(SYSTEM_PROMPT).toContain(term)
    }
    expect(SYSTEM_PROMPT).toContain('一律不要写进任何一节')
  })

  it('同一功能的新增与后续优化合并成一条', () => {
    expect(SYSTEM_PROMPT).toContain('合并成这一节里的一条')
    expect(SYSTEM_PROMPT).toContain('不要在体验优化或问题修复里再重复这条功能')
  })

  it('同一处同类改动合并，不同处仍分开写', () => {
    expect(SYSTEM_PROMPT).toContain('多个提交优化同一处的，合并成一条')
    expect(SYSTEM_PROMPT).toContain('不同功能或不同地方的仍分开写')
    expect(SYSTEM_PROMPT).toContain('多个提交修复同一处问题的，合并成一条')
  })

  it('简洁但不牺牲具体度', () => {
    expect(SYSTEM_PROMPT).toContain('尽量简洁')
    expect(SYSTEM_PROMPT).toContain('合并后的条目仍要写清楚改了什么')
    expect(SYSTEM_PROMPT).toContain('逐条写清楚优化了哪里的体验')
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
