// Keep this module platform-independent. The local index, evidence port and
// desktop reader must find the same original UTF-16 range.
export const PAPER_READER_PAGE_SIZE = 6

export function projectionFor(text: string) {
  return text.normalize('NFKC').toLowerCase()
}

const ideographLeft = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]$/u
const ideographRight = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u
const lineBreak = /[\r\n\u2028\u2029]/u
const possibleWrap = /[-\u2010][^\S\r\n\u2028\u2029]*[\r\n\u2028\u2029]/u
type Gap = { at: number; removed: number; joined: boolean }

// Work only on the searchable view of one paragraph. Keep a literal hyphen
// at the end of a line for compound words and also try a discretionary break
// between letters. Never strip an ordinary inline hyphen or a numeric range.
function fold(normalized: string, joinWords: boolean, gaps?: Gap[]) {
  if (!/[^\S ]| {2}|\u00ad/u.test(normalized)) return normalized
  let removed = 0
  return normalized.replace(/[-\u2010]\s+|\u00ad\s*|\s+/gu, (run, index: number) => {
    if (run === ' ') return run
    const end = index + run.length
    const before = normalized.slice(Math.max(0, index - 2), index)
    const after = normalized.slice(end, end + 2)
    const wrap = lineBreak.test(run)
    const soft = run[0] === '\u00ad'
    const hard = run[0] === '-' || run[0] === '\u2010'
    const word = hard && wrap && /\p{L}$/u.test(before) && /^\p{L}/u.test(after)
    const joined = soft ? wrap || run.length === 1
      : hard ? word : wrap && ideographLeft.test(before) && ideographRight.test(after)
    const prefix = hard && !(word && joinWords) ? run[0]! : ''
    const replacement = joined ? prefix : prefix + ' '
    const delta = run.length - replacement.length
    if (delta) {
      gaps?.push({ at: index - removed + prefix.length, removed: delta, joined })
      removed += delta
    }
    return replacement
  })
}

export function fullTextProjection(text: string) {
  return fold(projectionFor(text), false)
}

// A projected query has no line breaks, so no match can straddle the two
// readings. Only paragraphs with a possible broken word need a second view.
export function searchableText(text: string) {
  const normalized = projectionFor(text)
  const literal = fold(normalized, false)
  if (!possibleWrap.test(normalized)) return literal
  const joined = fold(normalized, true)
  return joined === literal ? literal : literal + '\n' + joined
}

const segments = new Intl.Segmenter('und', { granularity: 'grapheme' })

type Range = [number, number]

// A removed break belongs to a match only when it crosses that break.
// Walk the gap lists monotonically, including when occurrences overlap.
function foldedRange(text: string, normalized: string, needle: string, joinWords: boolean, limit: number): Range | null {
  const gaps: Gap[] = []
  const view = fold(normalized, joinWords, gaps)
  let left = 0
  let right = 0
  let before = 0
  let through = 0
  let earliest = 0
  for (let at = view.indexOf(needle); at >= 0; at = view.indexOf(needle, at + 1)) {
    const end = at + needle.length
    while (left < gaps.length) {
      const gap = gaps[left]!
      if (gap.at > at || (gap.at === at && !gap.joined)) break
      before += gap.removed
      left++
    }
    if (at + before < earliest) continue
    while (right < gaps.length && gaps[right]!.at < end) through += gaps[right++]!.removed
    const range = sourceRange(text, normalized, at + before, end + through)
    if (!range || range[1] - range[0] <= limit) return range
    // The next match must start after this first grapheme and close enough
    // to fit even the current end. Skip the rest of a giant combining run.
    const skip = segments.segment(text).containing(Math.max(range[0], range[1] - limit - 1))
    if (!skip) break
    earliest = projectionFor(text.slice(0, skip.index + skip.segment.length)).length
  }
  return null
}

// Match the same normalized views as the index. A raw substring can fall
// inside a combining sequence or select a later, byte-identical occurrence.
export function originalRange(text: string, query: string, limit = Infinity): Range | null {
  const needle = fullTextProjection(query)
  if (!needle) return null
  const normalized = projectionFor(text)
  const literal = foldedRange(text, normalized, needle, false, limit)
  if (!possibleWrap.test(normalized)) return literal
  const joined = foldedRange(text, normalized, needle, true, limit)
  return joined && (!literal || joined[0] < literal[0]) ? joined : literal
}

function sourceRange(text: string, normalized: string, from: number, to: number): Range | null {
  // An ASCII prefix is width-preserving. Keep the last character with
  // the suffix because it may be followed by a combining mark.
  const nonAscii = text.search(/[^\x00-\x7f]/u)
  const prefix = Math.max(0, nonAscii - 1)
  if (nonAscii < 0 || to <= prefix) return [from, to]
  if (text.length === normalized.length && text.normalize('NFKC') === text) {
    const source = segments.segment(text)
    const first = source.containing(from)
    const last = source.containing(to - 1)
    return first && last ? [first.index, last.index + last.segment.length] : null
  }
  // Case folding and compatibility normalization can change UTF-16 length.
  // Map expansions back to full source graphemes, never a partial glyph.
  let length = prefix
  let start = from < prefix ? from : undefined
  for (const { index, segment } of segments.segment(text.slice(prefix))) {
    length += projectionFor(segment).length
    if (length > from) start ??= prefix + index
    if (length >= to && start !== undefined) return [start, prefix + index + segment.length]
  }
  return null
}
