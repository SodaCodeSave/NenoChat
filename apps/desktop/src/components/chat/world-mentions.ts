interface Actor {
  actorId: string
  name: string
  present: boolean
}

/** 在同一位置优先匹配长名字，支持包含空格的名字；不从邮箱或句中 @ 误提及。 */
export function worldMentionTokens(text: string, names: readonly string[]): string[] {
  const ordered = [...new Set(names.filter(Boolean))].sort((a, b) => b.length - a.length)
  if (!ordered.length) return []
  const namesPattern = ordered.map((name) => name.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&')).join('|')
  return [...text.matchAll(new RegExp('(?:^|\\s)@(' + namesPattern + ')(?=$|[\\s，。！？：、,.!?;；:])', 'gu'))]
    .map((match) => match[1]!)
}

export function resolveWorldMentions(
  text: string,
  people: readonly Actor[],
  explicit: ReadonlyMap<string, string>,
): string[] {
  const ids = new Set<string>()
  for (const name of worldMentionTokens(text, [...people.map((person) => person.name), ...explicit.keys()])) {
    const selected = explicit.get(name)
    if (selected) {
      ids.add(selected)
      continue
    }
    // 手打重名时不猜、不群发；从名单点选时才有确切 ID。
    const available = people.filter((person) => person.present && person.name === name)
    if (available.length === 1) ids.add(available[0]!.actorId)
  }
  return [...ids]
}
