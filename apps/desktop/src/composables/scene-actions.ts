export interface SceneActionRange {
  /** Raw UTF-16 offsets, including both single-star delimiters. */
  start: number
  end: number
}

/** Locate complete single-star actions without interpreting the rest as Markdown. */
export function sceneActionRanges(text: string): SceneActionRange[] {
  const ranges: SceneActionRange[] = []
  let opening = -1
  let fence = ''
  let inlineCodeEnd = 0
  for (const match of text.matchAll(/\x60+|~{3,}|\*+|\r?\n/g)) {
    const index = match.index
    if (index < inlineCodeEnd) continue
    const run = match[0]
    const lineStart = () => index === 0 ? 0 : text.lastIndexOf('\n', index - 1) + 1
    if (run.endsWith('\n')) {
      opening = -1
      continue
    }
    let backslashes = 0
    for (let j = index - 1; text[j] === '\\'; j--) backslashes++
    if (backslashes % 2) continue
    if (fence) {
      if (
        run[0] === fence[0] &&
        run.length >= fence.length &&
        /^ {0,3}$/.test(text.slice(lineStart(), index)) &&
        /^[ \t]*(?:\r?\n|$)/.test(text.slice(index + run.length))
      ) fence = ''
      continue
    }
    if (run[0] === '\x60' || run[0] === '~') {
      if (
        run.length >= 3 &&
        /^ {0,3}$/.test(text.slice(lineStart(), index))
      ) {
        fence = run
        opening = -1
      } else if (run[0] === '\x60') {
        // An unmatched inline backtick is plain text, not an open code span.
        let closing = text.indexOf(run, index + run.length)
        while (closing >= 0 && (text[closing - 1] === '\x60' || text[closing + run.length] === '\x60')) {
          closing = text.indexOf(run, closing + run.length)
        }
        if (closing >= 0) {
          // Skip all marker matches through the matching code run.
          opening = -1
          inlineCodeEnd = closing + run.length
        }
      }
      continue
    }
    if (run.length !== 1) continue
    const previous = text[index - 1] ?? ' '
    const next = text[index + 1] ?? ' '
    if (opening >= 0 && !/\s/.test(previous)) {
      ranges.push({ start: opening, end: index + 1 })
      opening = -1
    } else if (!/\s/.test(next)) {
      opening = index
    }
  }
  return ranges
}
