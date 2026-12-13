import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from './http'
import { copyToClipboard, describeError, errorText, isMissingEndpointError } from './error-display'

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
