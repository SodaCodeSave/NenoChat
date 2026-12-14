import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { createPinia } from 'pinia'
import { describe, expect, it } from 'vitest'
import PersonaEditor from './PersonaEditor.vue'

describe('PersonaEditor 挂载', () => {
  it('新角色默认新版，顶部有导入与拆分入口', async () => {
    const app = createSSRApp({
      render: () => h(PersonaEditor, { persona: null, providers: [] }),
    })
    app.use(createPinia())
    const html = await renderToString(app)
    expect(html).toContain('导入角色卡')
    expect(html).toContain('粘贴长文拆分')
    expect(html).toContain('persona-reference-image')
    expect(html).toContain('persona-description')
  })
})
