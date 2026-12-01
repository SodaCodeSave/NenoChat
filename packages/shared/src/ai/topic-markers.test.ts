import { describe, expect, it } from 'vitest'
import { extractTopicMarker, stripTopicMarkers } from './topic-markers'

describe('topic markers', () => {
  it('取出编号并剥掉标记，正文不留痕迹', () => {
    const result = extractTopicMarker('刚看到个挺有意思的事，想问问你怎么看。\n[[topic:2]]')
    expect(result.index).toBe(2)
    expect(result.text).toBe('刚看到个挺有意思的事，想问问你怎么看。')
  })

  it('没有标记时编号为 null，正文原样返回', () => {
    const result = extractTopicMarker('今天天气不错')
    expect(result.index).toBeNull()
    expect(result.text).toBe('今天天气不错')
  })

  it('中文冒号、多余空格与全角括号都能识别', () => {
    expect(extractTopicMarker('聊聊这个 [[ topic ： 3 ]]').index).toBe(3)
    expect(extractTopicMarker('聊聊这个 [[TOPIC:1]]').index).toBe(1)
  })

  it('多个标记一并剥掉', () => {
    expect(stripTopicMarkers('[[topic:1]]开头 [[topic:2]]结尾')).toBe('开头 结尾')
  })

  it('只有标记时正文为空', () => {
    const result = extractTopicMarker('[[topic:1]]')
    expect(result.text).toBe('')
  })
})
