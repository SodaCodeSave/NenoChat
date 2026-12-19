type Scope = { serverId: string | null; userId: string | null; worldId: string; ownerId: string }
let saved: { scope: string; locationId: string } | null = null
function key(scope: Scope): string | null {
  return scope.serverId && scope.userId && scope.userId === scope.ownerId && scope.worldId
    ? JSON.stringify([scope.serverId, scope.userId, scope.worldId]) : null
}
export function rememberMapSelection(scope: Scope, locationId: string | null): void {
  const current = key(scope)
  saved = current && locationId ? { scope: current, locationId } : null
}
export function restoreMapSelection(scope: Scope, locationIds: readonly string[]): string | null {
  const current = key(scope)
  if (!current || saved?.scope !== current) return null
  const id = saved.locationId
  saved = null
  return locationIds.includes(id) ? id : null
}
