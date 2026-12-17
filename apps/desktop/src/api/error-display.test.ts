import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from './http'
import {
  copyToClipboard,
  describeError,
  errorText,
  explainUpstreamStatus,
  isMissingEndpointError,
} from './error-display'

describe('describeError', () => {
  it('接口不存在显示版本过低，详情保留原始 message 与 code', () => {
    const error = new ApiError('NOT_FOUND', '接口不存在: POST /ai/chat', 404)
    const result = describeError(error, '请求失败')
    expect(result.text).toBe('服务器版本过低，暂不支持此功能')
    expect(result.detail).toContain('code: NOT_FOUND')
    expect(result.detail).toContain('status: 404')
    expect(result.detail).toContain('message: 接口不存在: POST /ai/chat')
  })

  it('纯字符串形式的接口不存在同样命中', () => {
    expect(describeError('接口不存在: GET /world').text).toBe('服务器版本过低，暂不支持此功能')
  })

  it('业务 404 保留原文，不误判为接口不存在', () => {
    const result = describeError(new ApiError('NOT_FOUND', '用户不存在', 404), '操作失败')
    expect(result.text).toBe('用户不存在')
  })

  it('普通错误保留原文，空值走兜底', () => {
    expect(describeError(new Error('网络异常'), '读取失败')).toMatchObject({
      text: '网络异常',
      detail: 'message: 网络异常',
    })
    expect(errorText(null, '读取失败')).toBe('读取失败')
    expect(errorText(undefined)).toBe('操作失败，请稍后重试')
    expect(errorText('')).toBe('操作失败，请稍后重试')
  })

  it('复制详情包含 details 序列化结果', () => {
    const error = new ApiError('VALIDATION', '参数不合法', 400, { field: 'name', reason: '必填' })
    const result = describeError(error)
    expect(result.text).toBe('参数不合法')
    expect(result.detail).toContain('"field": "name"')
    expect(result.detail).toContain('"reason": "必填"')
  })

  it('非 Error 对象按结构化字段解析', () => {
    const result = describeError({ code: 'INTERNAL', message: '服务异常', status: 500 })
    expect(result.text).toBe('服务异常')
    expect(result.detail).toContain('code: INTERNAL')
    expect(result.detail).toContain('status: 500')
  })

  it('isMissingEndpointError 只认接口不存在前缀', () => {
    expect(isMissingEndpointError('接口不存在: GET /x')).toBe(true)
    expect(isMissingEndpointError(new Error('接口不存在: GET /x'))).toBe(true)
    expect(isMissingEndpointError('用户不存在')).toBe(false)
  })
})

describe('上游错误解释', () => {
  it('401 在原文后追加认证解释，详情带状态码与解释', () => {
    const result = describeError({
      code: 'UPSTREAM_AI_ERROR',
      message: '上游返回 401',
      upstreamStatus: 401,
    })
    expect(result.text).toBe('上游返回 401：认证失败，API Key 可能无效、已过期或填写错误')
    expect(result.detail).toContain('upstreamStatus: 401')
    expect(result.detail).toContain('explanation: 认证失败，API Key 可能无效、已过期或填写错误')
  })

  it('429 给出限流解释', () => {
    const result = describeError({
      code: 'UPSTREAM_AI_ERROR',
      message: '上游返回 429',
      upstreamStatus: 429,
    })
    expect(result.text).toContain('已触发限流或额度用尽')
  })

  it('没有显式字段时从文案兜底提取状态码', () => {
    expect(describeError(new Error('上游返回 403')).text).toBe(
      '上游返回 403：没有权限，API Key 权限不足或该模型未开通',
    )
  })

  it('自身登录 401 不会误加 API Key 解释', () => {
    expect(describeError(new ApiError('UNAUTHENTICATED', '登录已过期', 401)).text).toBe('登录已过期')
  })

  it('上游错误没有具体码时给通用解释', () => {
    expect(describeError({ code: 'UPSTREAM_AI_ERROR', message: 'AI 服务返回异常' }).text).toBe(
      'AI 服务返回异常：上游服务返回异常，请稍后重试或更换模型',
    )
  })

  it('未收录的状态码保留原文', () => {
    expect(
      describeError({
        code: 'UPSTREAM_AI_ERROR',
        message: '上游返回 418',
        upstreamStatus: 418,
      }).text,
    ).toBe('上游返回 418')
  })

  it('explainUpstreamStatus 覆盖常见码，未知码返回 null', () => {
    expect(explainUpstreamStatus(500)).toContain('上游服务内部错误')
    expect(explainUpstreamStatus(504)).toContain('网关超时')
    expect(explainUpstreamStatus(418)).toBeNull()
  })
})

describe('copyToClipboard', () => {
  beforeEach(() => {
    Object.defineProperty(globalThis, 'navigator', {
      value: { clipboard: { writeText: vi.fn() } },
      configurable: true,
    })
  })

  it('复制成功返回 true', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(globalThis, 'navigator', {
      value: { clipboard: { writeText } },
      configurable: true,
    })
    expect(await copyToClipboard('detail')).toBe(true)
    expect(writeText).toHaveBeenCalledWith('detail')
  })

  it('无剪贴板权限返回 false', async () => {
    Object.defineProperty(globalThis, 'navigator', {
      value: {
        clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
      },
      configurable: true,
    })
    expect(await copyToClipboard('detail')).toBe(false)
  })
})
