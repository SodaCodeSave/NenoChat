import { describe, expect, it } from 'vitest'
import { rememberMapSelection, restoreMapSelection } from './world-map-selection'
const scope = { serverId: 'server', userId: 'user', worldId: 'world', ownerId: 'user' }
describe('map selection', () => {
  it('restores only the same server, account and world', () => {
    for (const other of [{ serverId: 'other' }, { userId: 'other', ownerId: 'other' }, { worldId: 'other' }]) {
      rememberMapSelection(scope, 'cafe')
      expect(restoreMapSelection({ ...scope, ...other }, ['cafe'])).toBeNull()
      expect(restoreMapSelection(scope, ['cafe'])).toBe('cafe')
    }
  })
  it('falls back when the location disappeared or identity is unavailable', () => {
    rememberMapSelection(scope, 'cafe')
    expect(restoreMapSelection(scope, ['home'])).toBeNull()
    expect(restoreMapSelection(scope, ['cafe'])).toBeNull()
    rememberMapSelection({ ...scope, userId: null }, 'cafe')
    expect(restoreMapSelection(scope, ['cafe'])).toBeNull()
  })
})
