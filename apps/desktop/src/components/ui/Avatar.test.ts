import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const source = readFileSync(fileURLToPath(new URL('./Avatar.vue', import.meta.url)), 'utf8')

describe('Avatar 的头像渲染', () => {
  it('品牌标记直接渲染 LOGO，不当成图片地址去拼服务器', () => {
    expect(source).toContain('BRAND_AVATAR_SRC')
    expect(source).toContain('nenochat-mark.svg?raw')
    expect(source).toContain('v-else-if="showBrand"')
  })

  it('品牌头像不再走图片加载与失败回退', () => {
    // 解析地址时先短路品牌标记，否则会拼出一个 404 的 /brand:neno
    expect(source).toContain('if (!src || showBrand.value) return null')
  })
})
