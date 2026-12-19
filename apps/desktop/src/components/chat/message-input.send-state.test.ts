import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import inputSource from './MessageInput.vue?raw'
import conversationSource from '@/views/ConversationView.vue?raw'
import messagesSource from '@/stores/messages.ts?raw'
import aiSource from '@/stores/ai.ts?raw'

const cssSource = readFileSync(
  fileURLToPath(new URL('../../styles/index.css', import.meta.url)),
  'utf8',
)

describe('输入区按压反馈', () => {
  it('发送类按钮按下快收，松手用欠阻尼曲线弹回', () => {
    expect(cssSource).toMatch(
      /\.send-tap\s*\{[^}]*scale var\(--dur-spring-soft\) var\(--ease-spring-soft\)/,
    )
    expect(cssSource).toMatch(/\.send-tap:active\s*\{[^}]*scale: 0\.94/)
    expect(inputSource).toContain(
      'send-tap grid h-7 w-7 shrink-0 place-items-center rounded-full bg-accent',
    )
    expect(inputSource).toContain("? 'send-tap bg-accent text-accent-text hover:opacity-90'")
  })
})

describe('输入框发送中 / 失败态', () => {
  it('发送中禁用输入框，按钮显示加载圆环', () => {
    expect(inputSource).toContain('const sending = ref(false)')
    expect(inputSource).toContain(':disabled="disabled || sending"')
    expect(inputSource).toContain('<Icon name="refresh" :size="14" class="animate-spin" />')
    expect(inputSource).toContain('aria-label="发送中"')
  })

  it('发送失败把正文回填输入框，红框并左右晃动', () => {
    expect(inputSource).toContain('function failSend(content: string, reason: string, attachments?: AttachmentRef[]): void')
    expect(inputSource).toContain('text.value = content')
    expect(inputSource).toContain(":data-invalid=\"sendError ? 'true' : undefined\"")
    expect(inputSource).toContain("shaking ? 'animate-shake' : ''")
    expect(cssSource).toContain('--animate-shake: neno-shake 400ms ease-in-out 1;')
    expect(cssSource).toContain('@keyframes neno-shake')
    expect(cssSource).toMatch(
      /\.field-shell\[data-invalid='true'\]\s*\{[^}]*0 0 0 1px var\(--danger\)[^}]*var\(--field-shadow\)/,
    )
    expect(cssSource).not.toContain('color-mix(in srgb, var(--danger) 5%, var(--field-bg))')
  })

  it('失败后发送按钮变红并显示重试图标，点击直接重发', () => {
    expect(inputSource).toContain('function retrySend(): void')
    expect(inputSource).toContain('bg-danger text-white')
    expect(inputSource).toContain('aria-label="重试发送"')
    expect(inputSource).toContain('@click="retrySend"')
    expect(inputSource).toMatch(/defineExpose\(\{\s*insertMention,\s*handleFiles,\s*failSend,\s*finishSend,\s*sendText\b/)
  })

  it('父组件把发送结果回传输入框，普通会话走可回滚发送', () => {
    expect(conversationSource).toContain('messages.rememberComposerFailure(id, { ...item, reason })')
    expect(conversationSource).toContain('messageInput.value?.finishSend()')
    expect(conversationSource).toContain('composerSend: true')
  })

  it('可回滚发送失败时撤掉乐观行且不入 outbox', () => {
    expect(messagesSource).toContain('composerSend?: boolean')
    expect(messagesSource).toContain('if (options.composerSend) {')
    expect(messagesSource).toContain('m.id !== optimistic.id')
    expect(messagesSource).toContain('if (!options.composerSend && hasLocalDb() && serverId.value)')
  })

  it('AI 消息发出后立刻解除输入框发送中状态', () => {
    expect(aiSource).toContain('onSent?: (message: Message) => void')
    expect(aiSource).toContain('composerSend: true')
    expect(aiSource).toContain('onSent?.(sent)')
  })

  it('失败消息不显示在消息列表，也不进入 AI 上下文', () => {
    expect(conversationSource).toContain("message.localStatus !== 'failed'")
    // 同一层过滤还顺手挡掉被重生成替换掉的旧回复
    expect(conversationSource).toContain('&& !message.replacedAt')
    expect(aiSource).not.toContain('messagesOf(')
    expect(aiSource).toContain('messages.send({')
    // 只有 sendTurn 里那句「先发消息再生成」才是这条规则说的顺序，
    // 重生成 / 接着写也有自己的 generateOnServer 调用，不能按首个匹配去比
    const composerSendAt = aiSource.indexOf('composerSend: true')
    expect(aiSource.indexOf('await generateOnServer(', composerSendAt)).toBeGreaterThan(composerSendAt)
  })

  it('用户消息已发出后生成失败只提示，不回填输入框', () => {
    // 回填会让用户以为没发出去而再发一遍，服务端就多回一轮
    expect(conversationSource).toContain('let sent = false')
    expect(conversationSource).toContain('消息已发送，AI 回复未生成')
    expect(conversationSource).toContain('submitComposerMessage(conversationId.value, item, false)')
    expect(conversationSource).toContain('clientNonce: item.clientNonce')
    expect(inputSource).toContain("writeDraft(activeDraftKey, '')")
    expect(conversationSource).not.toContain("fail(e, 'AI 生成失败')")
  })
})
