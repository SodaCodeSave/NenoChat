import { ConnectorManifestSchema, type ConnectorManifest } from '@nenochat/shared'

/** 清单不合法：导入阶段直接拒绝，已装插件加载失败时降级为 error 状态 */
export class ConnectorManifestError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ConnectorManifestError'
  }
}

/**
 * 校验并规范化清单。
 * zod 会把缺省字段补全（modes/config/secrets/tools/permissions），
 * 调用方拿到的永远是字段齐全的对象。
 */
export function parseManifest(input: unknown): ConnectorManifest {
  const parsed = ConnectorManifestSchema.safeParse(input)
  if (!parsed.success) {
    const detail = parsed.error.issues
      .slice(0, 3)
      .map((issue) => `${issue.path.join('.') || 'manifest'}: ${issue.message}`)
      .join('；')
    throw new ConnectorManifestError(`连接器清单不合法：${detail}`)
  }
  return parsed.data
}
