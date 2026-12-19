import { describe, expect, it } from 'vitest'
import { detectCompletedHomeReturn } from '../src/services/world-return-intent'

const homes = ['公寓', '湖边小屋（东）']
describe('识别主角色与用户确已回到住处', () => {
  it.each([
    ['*我牵着你的手，把你带回了家。*', '家'],
    ['*我们到家了。*', '家'],
    ['*我带你回到公寓，放下雨伞。*', '公寓'],
    ['我们一起回家了。', '家'],
    ['我牵着你的手回到家里。', '家里'],
    ['*我们走进湖边小屋（东）。*', '湖边小屋（东）'],
    ['*我陪你回到了你家。*', '你家'],
  ])('识别 %s', (text, home) => {
    expect(detectCompletedHomeReturn(text, homes)).toBe(home)
  })

  it.each([
    '我们回家吧！',
    '我们到家了吗？',
    '我们还没到家。',
    '明天我带你回家。',
    '昨天我们一起回到了家。',
    '我想起我们回家了。',
    '如果我们到家了，我就把灯打开。',
    '等我们到家了，再泡茶。',
    '她说：“我们到家了。”',
    '> 我们到家了。',
    '`我们到家了。`',
    '我回到家了，你先待在外面。',
    '你终于到家了，我还在店里。',
    '我们走到了家门口。',
    '我们找到了家的感觉。',
    '我们没有到家，继续走吧。',
  ])('忽略 %s', (text) => {
    expect(detectCompletedHomeReturn(text, homes)).toBeNull()
  })
})
