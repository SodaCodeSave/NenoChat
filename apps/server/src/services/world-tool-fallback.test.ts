import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DB } from '../db'

const summary = { role: 'user' as const, content: '请查看店铺' }
const tools = [{ type: 'function' as const, function: { name: 'get_shop', description: '查看店铺', parameters: { type: 'object', properties: {} } } }]

async function run(fetchStub: ReturnType<typeof vi.fn>) {
  vi.stubEnv('ALLOW_PRIVATE_AI_ENDPOINT', 'true')
  vi.stubGlobal('fetch', fetchStub)
  const { runToolLoop } = await import('./ai-service')
  return runToolLoop({ db: {} as DB, apiKeys: [{ id: null, label: 'test', apiKey: 'synthetic-not-a-real-key' }], baseUrl: 'http://127.0.0.1:29999/v1', model: 'stub', temperature: 0, maxTokens: 100, messages: [summary], tools, executeTool: async () => 'mock' })
}

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })
describe('World tool fallback', () => {
  it('does not resend without tools when the provider refuses the key', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response('unauthorized', { status: 401 }))
    await expect(run(fetch)).rejects.toMatchObject({ upstreamStatus: 401 })
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('does not resend without tools after a network failure', async () => {
    const fetch = vi.fn().mockRejectedValue(new TypeError('fetch failed'))
    await expect(run(fetch)).rejects.toMatchObject({ code: 'UPSTREAM_AI_ERROR' })
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('falls back on explicit bad request and tells the model not to claim an action succeeded', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response('tools unsupported', { status: 400 }))
      .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: '这次无法查看。' } }] }))
    expect((await run(fetch)).content).toBe('这次无法查看。')
    expect(fetch).toHaveBeenCalledTimes(2)
    const data = JSON.parse(fetch.mock.calls[1]![1].body)
    expect(data.tools).toBeUndefined()
    expect(JSON.stringify(data.messages)).toContain('不能说任何需要工具的操作已经完成')
  })
})
