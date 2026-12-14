import { describe, expect, it } from 'vitest'
import panelSource from './ConversationSearchPanel.vue?raw'
import headerSource from './ChatHeader.vue?raw'
import viewSource from '../../views/ConversationView.vue?raw'
import apiSource from '../../api/search.ts?raw'

/**
 * 会话内搜索：头部搜索键从「全局 Ctrl+K」改成「本会话 Ctrl+F」，
 * 命中走服务端限定 conversationId，跳转复用消息列表的 jumpTo。
 */
describe('会话内搜索', () => {
  it('搜索请求带上会话 id，服务端才走短词允许的范围内检索', () => {
    expect(apiSource).toContain('conversationId?: string')
    expect(apiSource).toContain('conversationId ? { q, scope, limit, conversationId } : { q, scope, limit }')
    expect(panelSource).toContain("searchApi.query(q, 'messages', 50, props.conversationId)")
  })

  it('输入停下 220ms 才发请求，旧结果不覆盖新结果', () => {
    expect(panelSource).toMatch(/window\.setTimeout\(\(\) => void run\(q\), 220\)/)
    expect(panelSource).toMatch(/if \(keyword\.value\.trim\(\) !== q\) return/)
  })

  it('命中按 seq 正序排，切上一条/下一条是时间方向', () => {
    expect(panelSource).toMatch(
      /\[\.\.\.hits\.value\]\.sort\(\(a, b\) => a\.message\.seq - b\.message\.seq\)/,
    )
    expect(panelSource).toContain('const current = computed(() => ordered.value[activeIndex.value] ?? null)')
  })

  it('结果默认落在最新一条，越界不绕圈', () => {
    expect(panelSource).toContain('activeIndex.value = Math.max(0, response.messages.length - 1)')
    expect(panelSource).toContain('if (next < 0 || next >= total.value) return')
  })

  it('回车先定位当前命中，再往下一条；Shift+回车反向', () => {
    expect(panelSource).toMatch(/if \(event\.shiftKey\) \{\s*step\(-1\)/)
    expect(panelSource).toContain('if (!jumped.value) {')
    expect(panelSource).toContain('step(1)')
  })

  it('头部按钮不再打开全局搜索，改为本会话搜索并带按下态', () => {
    expect(headerSource).not.toContain('ui.commandOpen = true')
    expect(headerSource).toContain("(e: 'open-search'): void")
    expect(headerSource).toContain('@click="emit(\'open-search\')"')
    expect(headerSource).toContain(':active="searchOpen"')
  })

  it('Ctrl/Cmd+F 打开面板，切会话自动关掉', () => {
    expect(viewSource).toContain('window.addEventListener(\'keydown\', onSearchShortcut)')
    expect(viewSource).toContain('window.removeEventListener(\'keydown\', onSearchShortcut)')
    expect(viewSource).toMatch(/event\.key\.toLowerCase\(\) !== 'f'/)
    expect(viewSource).toContain('searchOpen.value = false')
  })

  it('跳转复用消息列表的 jumpTo，未加载的消息会补拉上下文', () => {
    expect(viewSource).toMatch(/function onSearchJump\(messageId: string\): void \{\s*messageList\.value\?\.jumpTo\(messageId\)/)
    expect(viewSource).toContain('@jump="onSearchJump"')
  })

  it('面板带读屏标签与结果计数', () => {
    expect(panelSource).toContain('role="search"')
    expect(panelSource).toContain('role="status"')
    expect(panelSource).toContain('{{ counter }}')
  })
})
