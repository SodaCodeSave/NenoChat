import { describe, expect, it } from 'vitest'
import { layoutActors } from './world-actor-layout'

describe('map actor markers', () => {
  it('caps crowded locations, keeps markers apart and inside map bounds', () => {
    const result = layoutActors(Array.from({ length: 20 }, (_, i) => i), { x: 900, y: 900, w: 100, h: 100 })
    expect(result.markers).toHaveLength(2)
    expect(result.overflow).toBe(18)
    expect(result.markers[1]!.x - result.markers[0]!.x).toBe(48)
    expect(result.markers.every(p => p.x >= 24 && p.x <= 976 && p.y >= 24 && p.y <= 836)).toBe(true)
  })
})
