import { describe, expect, it } from 'vitest'
import source from './MainLayout.vue?raw'

describe('全局快捷键', () => {
  it('Ctrl/Cmd+K 打开全局搜索', () => {
    expect(source).toContain("event.key.toLowerCase() === 'k'")
    expect(source).toContain('ui.commandOpen = !ui.commandOpen')
  })

  it('Alt+↑/↓ 在会话之间上下跳，且读的是真实路由参数名', () => {
    expect(source).toContain("event.altKey && !event.ctrlKey && !event.metaKey")
    // 路由是 /c/:conversationId，写成 id 会永远取不到当前会话
    expect(source).toContain('route.params.conversationId')
    expect(source).toContain('router.push(`/c/${target.id}`)')
  })

  it('改动后仍随组件卸载监听', () => {
    expect(source).toContain("window.addEventListener('keydown', onKeydown)")
    expect(source).toContain("window.removeEventListener('keydown', onKeydown)")
  })
})
