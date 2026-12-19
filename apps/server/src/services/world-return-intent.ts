/**
 * 仅识别本轮主角色已经带用户抵达住处的明确叙述。不能用用户的宽泛去意识别器
 * 解析模型输出：提议、过去回忆、引语、独自回家都不代表两人位置变了。
 */
export function detectCompletedHomeReturn(reply: string, names: string[]): string | null {
  const namesOrAliases = [...new Set([...names, '我家', '你家', '家里', '家中', '住处', '家'])]
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|')
  const party =
    '(?:我们|咱们|我俩|我们俩|我和你|你和我|我(?:带着?|领着?|陪着?|牵着?|拉着?|送)你(?:的手)?|(?:带着?|领着?|陪着?|牵着?|拉着?|送)你(?:的手)?)'
  const prefix = `^${party}(?:两人|一起|一同|并肩|终于|已经|一路|直接|径直|慢慢){0,4}`
  const end = '(?=[，,、。.!！\\s*]|$)'
  const arrived = new RegExp(`${prefix}(?:[走跑赶]?回到|抵达|[走跑赶]到|到|走进)了?(${namesOrAliases})(?:里|中)?(?:了)?${end}`)
  const returned = new RegExp(`${prefix}(?:[走跑赶]?回)(${namesOrAliases})(?:里|中)?了${end}`)
  const brought = new RegExp(`^(?:我)?把你(?:已经|终于)?(?:带|领|送|牵|拉)(?:(?:回到(?:了)?|回了)(${namesOrAliases})(?:里|中)?(?:了)?|回(${namesOrAliases})(?:里|中)?了)${end}`)
  // 不从别人的对白、复述、代码示例或 Markdown 引用中取叙述。
  const narration = reply
    .replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`/g, ' ')
    .replace(/^\s*>.*$/gm, ' ')
    .replace(/“[^”]*”|「[^」]*」|『[^』]*』|‘[^’]*’|"[^"]*"/g, ' ')
  for (const sentence of narration.split(/(?<=[。！？!?；;\n])/u)) {
    if (/[?？]|(?:吗|么|吧)(?:[。！!\s*]|$)|如果|假如|要是|等(?:会|到|我们|咱们)|待会|以后|明天|一会儿|昨[天晚]|以前|回忆|想起|记得|当年|上次|那次|转述|引用|没能|没有回|尚未|差点|本来|仿佛|好像|假装/.test(sentence)) continue
    // 句首动作也可以跟在另一段已发生的动作后，如「我收起伞，牵着你回到公寓」。
    for (const candidate of sentence.trim().split(/[，,]/u)) {
      const clause = candidate.trim().replace(/^\*+\s*/, '')
      const match = arrived.exec(clause) ?? returned.exec(clause) ?? brought.exec(clause)
      const destination = match?.[1] ?? match?.[2]
      if (destination) return destination
    }
  }
  return null
}
