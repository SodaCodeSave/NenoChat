import { describe, expect, it, vi } from 'vitest'
import type { AiGlobalSettings, AiPersona, AiProvider } from '@nenochat/shared'
import {
  currentPersonaModel,
  getSlashState,
  listModelCandidates,
  parseSlashCommand,
  resolveModelTarget,
  runModelCommand,
  SLASH_HELP_TEXT,
} from './slash-commands'

function provider(partial: Partial<AiProvider> & { id: string; name: string }): AiProvider {
  return {
    ownerId: 'u1',
    baseUrl: 'https://example.com',
    model: 'gpt-4o',
    temperature: 1,
    maxTokens: 1024,
    isDefault: false,
    createdAt: 1,
    updatedAt: 1,
    ...partial,
  }
}

function persona(partial: Partial<AiPersona> = {}): AiPersona {
  return {
    id: 'p1',
    ownerId: 'u1',
    name: '角色',
    systemPrompt: '',
    interests: [],
    inContacts: true,
    replyStyle: 'chatty' as AiPersona['replyStyle'],
    proactive: {} as AiPersona['proactive'],
    proactiveMode: 'global' as AiPersona['proactiveMode'],
    createdAt: 1,
    updatedAt: 1,
    ...partial,
  }
}

function settings(partial: Partial<AiGlobalSettings> = {}): AiGlobalSettings {
  return {
    defaultModelProviderId: null,
    defaultModel: null,
    ...partial,
  } as AiGlobalSettings
}

const providers: AiProvider[] = [
  provider({
    id: 'openai',
    name: 'OpenAI',
    model: 'gpt-4o-mini',
    isDefault: true,
    models: [
      { model: 'gpt-4o', enabled: true, priceInput: null, priceOutput: null, priceCached: null },
      { model: 'o1-mini', enabled: false, priceInput: null, priceOutput: null, priceCached: null },
      { model: 'dall-e', enabled: true, priceInput: null, priceOutput: null, priceCached: null },
    ],
  }),
  provider({
    id: 'azure',
    name: 'Azure',
    models: [
      { model: 'gpt-4o', enabled: true, priceInput: null, priceOutput: null, priceCached: null },
      { model: 'claude-3', enabled: true, priceInput: null, priceOutput: null, priceCached: null },
    ],
  }),
  provider({
    id: 'openrouter',
    name: 'OpenRouter',
    model: 'meta-llama/llama-3',
    models: [
      { model: 'meta-llama/llama-3', enabled: true, priceInput: null, priceOutput: null, priceCached: null },
    ],
  }),
  // 没配置模型列表的服务商回退到拉取到的全量模型
  provider({ id: 'local', name: '本地' }),
]

const modelsByProvider = { local: ['qwen2.5'] }
const candidates = listModelCandidates(providers, modelsByProvider)

describe('斜杠指令解析', () => {
  it('识别 /model 与 /help，参数去首尾空白并统一小写指令名', () => {
    expect(parseSlashCommand('/model')).toEqual({ name: 'model', args: '', raw: '/model' })
    expect(parseSlashCommand('  /model  Azure/gpt-4o  ')).toBeNull()
    expect(parseSlashCommand('/model   Azure/gpt-4o  ')).toEqual({
      name: 'model',
      args: 'Azure/gpt-4o',
      raw: '/model   Azure/gpt-4o',
    })
    expect(parseSlashCommand('/HELP')).toEqual({ name: 'help', args: '', raw: '/HELP' })
  })

  it('未知指令和空指令返回 unknown，由上层提示而不是发成消息', () => {
    expect(parseSlashCommand('/foo bar')).toEqual({ name: 'unknown', args: '', raw: '/foo bar' })
    expect(parseSlashCommand('/')).toEqual({ name: 'unknown', args: '', raw: '/' })
  })

  it('不是以 / 开头或跨行的输入不当指令', () => {
    expect(parseSlashCommand('hello /model')).toBeNull()
    expect(parseSlashCommand('text\n/model')).toBeNull()
    expect(parseSlashCommand('/model\nfoo')).toBeNull()
  })
})

describe('模型候选', () => {
  it('只列启用模型，同名模型按 供应商/模型名 区分', () => {
    expect(candidates.map((item) => item.value)).toEqual([
      'OpenAI/gpt-4o',
      'OpenAI/dall-e',
      'Azure/gpt-4o',
      'Azure/claude-3',
      'OpenRouter/meta-llama/llama-3',
      '本地/qwen2.5',
    ])
    expect(candidates.some((item) => item.model === 'o1-mini')).toBe(false)
  })

  it('模型候选带上模型图标，补全项沿用同一个图标', () => {
    const gpt = candidates.find((item) => item.value === 'OpenAI/gpt-4o')!
    expect(gpt.icon).toBeTruthy()
    const state = getSlashState('/model ', candidates)!
    const item = state.items.find((entry) => entry.label === 'OpenAI/gpt-4o')!
    expect(item.icon).toBe(gpt.icon)
  })

  it('补全列表：/ 打开指令，/he 只剩 help，敲完整指令后收起让回车执行', () => {
    const all = getSlashState('/', candidates)!
    expect(all.kind).toBe('command')
    expect(all.items.map((item) => item.insert)).toEqual(['/model ', '/help'])

    const help = getSlashState('/he', candidates)!
    expect(help.items).toHaveLength(1)
    expect(help.items[0]).toMatchObject({ label: '/help', insert: '/help' })

    expect(getSlashState('/help', candidates)).toBeNull()
    expect(getSlashState('/model', candidates)).toBeNull()
  })

  it('/model 后补模型名，空格或前缀都会过滤', () => {
    const opened = getSlashState('/model ', candidates)!
    expect(opened.kind).toBe('model')
    expect(opened.items.map((item) => item.insert)).toContain('/model Azure/gpt-4o')
    expect(opened.items.map((item) => item.insert)).toContain('/model OpenAI/gpt-4o')

    const filtered = getSlashState('/model Azure', candidates)!
    expect(filtered.items.map((item) => item.label)).toEqual(['Azure/gpt-4o', 'Azure/claude-3'])

    // 已经写全候选时收起弹窗，下一次回车直接执行
    expect(getSlashState('/model Azure/gpt-4o', candidates)).toBeNull()
    expect(getSlashState('/model 不存在的模型', candidates)).toBeNull()
  })
})

describe('解析模型参数', () => {
  it('写全 供应商/模型名 时命中同名模型中的指定服务商', () => {
    expect(resolveModelTarget('Azure/gpt-4o', candidates, providers)).toMatchObject({
      ok: true,
      providerId: 'azure',
      model: 'gpt-4o',
      value: 'Azure/gpt-4o',
    })
    expect(resolveModelTarget('openai/GPT-4O', candidates, providers)).toMatchObject({
      ok: true,
      providerId: 'openai',
      model: 'gpt-4o',
      value: 'OpenAI/gpt-4o',
    })
  })

  it('同名模型只写模型名时算歧义，要求补全供应商', () => {
    const result = resolveModelTarget('gpt-4o', candidates, providers)
    expect(result).toMatchObject({ ok: false, reason: 'ambiguous' })
    if (!result.ok && result.reason === 'ambiguous') {
      expect(result.options).toEqual(['OpenAI/gpt-4o', 'Azure/gpt-4o'])
    }
  })

  it('模型名唯一时允许省略供应商', () => {
    expect(resolveModelTarget('claude-3', candidates, providers)).toMatchObject({
      ok: true,
      providerId: 'azure',
      model: 'claude-3',
    })
  })

  it('模型名自带 / 时也能解析', () => {
    expect(resolveModelTarget('OpenRouter/meta-llama/llama-3', candidates, providers)).toMatchObject({
      ok: true,
      providerId: 'openrouter',
      model: 'meta-llama/llama-3',
    })
    expect(resolveModelTarget('meta-llama/llama-3', candidates, providers)).toMatchObject({
      ok: true,
      providerId: 'openrouter',
      model: 'meta-llama/llama-3',
    })
  })

  it('服务商存在但模型未配置时允许自由输入，停用模型拒绝', () => {
    expect(resolveModelTarget('OpenAI/gpt-5-preview', candidates, providers)).toMatchObject({
      ok: true,
      providerId: 'openai',
      model: 'gpt-5-preview',
      value: 'OpenAI/gpt-5-preview',
    })
    expect(resolveModelTarget('OpenAI/o1-mini', candidates, providers)).toMatchObject({
      ok: false,
      reason: 'disabled',
      value: 'OpenAI/o1-mini',
    })
    expect(resolveModelTarget('Unknown/gpt-4o', candidates, providers)).toEqual({
      ok: false,
      reason: 'not-found',
    })
  })
})

describe('当前角色模型', () => {
  it('角色覆盖优先，没有覆盖时依次跟随全局默认模型和服务商主模型', () => {
    expect(currentPersonaModel(persona({ providerId: 'azure', modelOverride: 'claude-3' }), providers, settings()))
      .toEqual({ providerId: 'azure', providerName: 'Azure', model: 'claude-3', inherited: false })

    expect(
      currentPersonaModel(
        persona(),
        providers,
        settings({ defaultModelProviderId: 'openai', defaultModel: 'dall-e' }),
      ),
    ).toEqual({ providerId: 'openai', providerName: 'OpenAI', model: 'dall-e', inherited: true })

    expect(currentPersonaModel(persona(), providers, settings())).toMatchObject({
      providerId: 'openai',
      providerName: 'OpenAI',
      model: 'gpt-4o-mini',
      inherited: true,
    })
  })
})

describe('/model 指令执行', () => {
  function deps(overrides: Partial<Parameters<typeof runModelCommand>[1]> = {}) {
    return {
      persona: persona({ providerId: 'openai', modelOverride: 'gpt-4o' }),
      providers,
      modelsByProvider,
      settings: settings(),
      updatePersona: vi.fn(async (id: string, patch: { providerId: string; modelOverride: string }) =>
        persona({ id, providerId: patch.providerId, modelOverride: patch.modelOverride }),
      ),
      applyPersona: vi.fn(),
      ...overrides,
    }
  }

  it('不带参数只提示当前模型，不写入角色', async () => {
    const ctx = deps()
    const result = await runModelCommand('', ctx)
    expect(result.ok).toBe(true)
    expect(result.message).toBe('当前模型：OpenAI/gpt-4o')
    expect(ctx.updatePersona).not.toHaveBeenCalled()
  })

  it('带参数时把服务商和模型写到角色并同步本地状态', async () => {
    const ctx = deps()
    const result = await runModelCommand('Azure/gpt-4o', ctx)
    expect(result).toEqual({ ok: true, message: '已切换模型为 Azure/gpt-4o' })
    expect(ctx.updatePersona).toHaveBeenCalledWith('p1', {
      providerId: 'azure',
      modelOverride: 'gpt-4o',
    })
    expect(ctx.applyPersona).toHaveBeenCalledTimes(1)
  })

  it('同名模型没写供应商时提示原因，不调用更新接口', async () => {
    const ctx = deps()
    const result = await runModelCommand('gpt-4o', ctx)
    expect(result.ok).toBe(false)
    expect(result.message).toContain('请写全供应商')
    expect(ctx.updatePersona).not.toHaveBeenCalled()
  })

  it('通用助手与内置助手不能当角色改模型', async () => {
    const ctx = deps({ persona: persona({ isAssistant: true }) })
    expect(await runModelCommand('Azure/gpt-4o', ctx)).toMatchObject({ ok: false })
    expect(ctx.updatePersona).not.toHaveBeenCalled()

    const system = deps({ persona: persona({ isSystem: true }) })
    expect(await runModelCommand('Azure/gpt-4o', system)).toMatchObject({ ok: false })
  })

  it('会话没有绑定角色时提示失败', async () => {
    const ctx = deps({ persona: null })
    expect(await runModelCommand('', ctx)).toMatchObject({ ok: false })
  })

  it('帮助文案覆盖所有指令及参数写法', () => {
    expect(SLASH_HELP_TEXT).toContain('/model [供应商/模型名]')
    expect(SLASH_HELP_TEXT).toContain('/help')
  })
})
