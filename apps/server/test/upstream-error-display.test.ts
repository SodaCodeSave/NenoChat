import { describe, expect, it } from 'vitest'
import { ApiErrorCode } from '@nenochat/shared'
import { AppError, UpstreamStatusError, normalizeError } from '../src/util/errors'

describe('上游错误规范化', () => {
  it('保留上游状态码与响应片段', () => {
    const error = new UpstreamStatusError(401, '上游返回 401', 'invalid api key')
    expect(normalizeError(error)).toEqual({
      code: ApiErrorCode.UPSTREAM_AI_ERROR,
      message: '上游返回 401',
      details: 'invalid api key',
      upstreamStatus: 401,
    })
  })

  it('普通业务错误不带上游状态码', () => {
    const error = new AppError(ApiErrorCode.RATE_LIMITED, '操作过于频繁')
    expect(normalizeError(error)).toEqual({
      code: ApiErrorCode.RATE_LIMITED,
      message: '操作过于频繁',
      details: undefined,
    })
  })
})
