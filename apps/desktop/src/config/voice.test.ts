import { describe, expect, it } from 'vitest'
import { VOICE_PROVIDER_CARDS, voiceProviderCardOf } from './voice'

describe('语音服务商卡片', () => {
  it('三家服务商都在，且各有图标与字标', () => {
    expect(VOICE_PROVIDER_CARDS.map((card) => card.id)).toEqual(['mimo', 'volcengine', 'bailian'])
    for (const card of VOICE_PROVIDER_CARDS) {
      expect(card.icon, card.id).toContain('<svg')
      expect(card.textIcon, card.id).toContain('<svg')
      expect(card.label.length, card.id).toBeGreaterThan(0)
      expect(card.description.length, card.id).toBeGreaterThan(0)
    }
  })

  it('未知服务商回退到第一家', () => {
    expect(voiceProviderCardOf('unknown' as never).id).toBe('mimo')
  })
})
