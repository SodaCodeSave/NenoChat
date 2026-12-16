import { describe, expect, it } from 'vitest'
import source from './StorageSettings.vue?raw'

describe('存储与数据里的删除操作', () => {
  it('提供删除聊天记录和删除 AI 记忆两个入口', () => {
    expect(source).toContain('deleteAllMessages()')
    expect(source).toContain('deleteAllMemories()')
    expect(source).toContain('删除聊天记录')
    expect(source).toContain('删除 AI 记忆')
  })

  it('删除聊天记录必须确认且可勾选同时删除本机记录', () => {
    expect(source).toContain('title="删除全部聊天记录？"')
    expect(source).toContain('type="checkbox"')
    expect(source).toContain('同时删除本机聊天记录')
    expect(source).toContain('AI 也会忘记这段历史')
    expect(source).toContain('@confirm="deleteServerHistory"')
  })

  it('删除 AI 记忆也必须确认', () => {
    expect(source).toContain('title="删除全部 AI 记忆？"')
    expect(source).toContain('@confirm="deleteAiMemories"')
  })
})

describe('本机数据导出与导入说明', () => {
  it('明确区分本机镜像和完整服务端备份，并列出导出边界', () => {
    expect(source).toContain('title="导出本机数据"')
    expect(source).toContain('此文件包含')
    expect(source).toContain('附件缓存文件本身、服务端完整数据库或服务端独有数据、同步游标与全文索引')
    expect(source).toContain('不是完整服务端备份')
  })

  it('导入使用一致术语并保留覆盖提醒', () => {
    expect(source).toContain('title="导入本机数据"')
    expect(source).toContain('文件包含的同名表会被覆盖')
    expect(source).toContain('此操作不可撤销')
  })
})
