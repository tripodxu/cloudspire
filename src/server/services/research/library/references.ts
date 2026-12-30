import { ApiError } from '../../../middleware/errorHandler.js'
import { normalizeArxiv, normalizeDoi } from './bibliography.js'
import { fingerprint } from './model.js'
import type { PaperUnit } from './pdf.js'
import type { PaperAccess, selected } from './reading.js'
import { paperRef } from './source.js'

// A closing parenthesis can be part of a valid DOI or the surrounding prose.
function trimDoi(value: string) {
  let ascii = 0
  let wide = 0
  for (const char of value) {
    if (char === '(') ascii++
    if (char === ')') ascii--
    if (char === '（') wide++
    if (char === '）') wide--
  }
  let end = value.length
  while (end) {
    const char = value[end - 1]!
    if (char === ')' && ascii < 0) ascii++
    else if (char === '）' && wide < 0) wide++
    else if (!'.,;。，；'.includes(char)) break
    end--
  }
  return value.slice(0, end)
}

function* identifiers(text: string) {
  // Consume the entire candidate before validating it. Matching just the
  // valid prefix of a mistyped identifier would invent a different citation.
  const pattern = /(?<![a-z0-9_])10\.\d{4,9}(?:\.\d+)*\/[^\s\]<>"]+|(?<![a-z0-9_.-])(arxiv(?:\s*[:：]\s*|\s+)|(?:(?:www|export)\.)?arxiv\.org\/(?:abs|pdf|html)\/)([a-z0-9_./-]+)/giu
  const seen = new Set<string>()
  for (const match of text.matchAll(pattern)) {
    const prefix = match[1] ?? ''
    const raw = trimDoi(match[2] ?? match[0])
    // An arXiv DOI has two lookup keys, but the paper cited it only once.
    const identifier = prefix ? normalizeArxiv(prefix.endsWith('/') ? 'https://' + prefix + raw : raw) : normalizeDoi(raw)
    if (!identifier || seen.has(identifier)) continue
    seen.add(identifier)
    const start = match.index! + prefix.length
    yield { identifier, start, end: start + raw.length }
  }
}

export type Edition = ReturnType<typeof selected> & { sourceId: string }
export type Citation = Pick<PaperUnit, 'method'> & { identifier: string; to?: string; ref: ReturnType<typeof paperRef> }
type Position = { index: number; row: number; start: number }

export function citationTarget(neighbors: Edition[], identifier: string) {
  let matches = neighbors.filter(r => r.paper.citation.doi === identifier)
  if (!matches.length) {
    const arxiv = normalizeArxiv(identifier)
    if (arxiv) matches = neighbors.filter(r => r.paper.citation.arxiv === arxiv)
  }
  return matches.length === 1 ? matches[0]!.sourceId : undefined
}

// Page by the reference paragraph and the next identifier's original offset.
// A paragraph may hold many citations, or a page may have none. Never use
// the number of links returned as the location of the next paragraph.
export function referenceWindow(op: PaperAccess, records: Edition[], cursor?: string, maxDocuments = Infinity) {
  const binding = JSON.stringify([op.store.scopeId, op.grantId,
    records.map(r => [r.sourceId, r.paper.revision, r.attachment?.revision])])
  const token = (at: Position) => {
    const position = [at.index, at.row, at.start].join('.')
    return position + '.' + fingerprint(binding + ':' + position)
  }
  const from: Position = { index: 0, row: 0, start: 0 }
  if (cursor) {
    const [i, row, start] = cursor.split('.')
    from.index = Number(i)
    from.row = Number(row)
    from.start = Number(start)
    if (token(from) !== cursor || from.index >= records.length) throw ApiError.conflict('Reference page changed')
  }
  let remainingRows = 64
  let remainingLinks = 32
  let nextCursor: string | undefined
  return {
    get nextCursor() { return nextCursor },
    begin(index: number) {
      if (nextCursor || index < from.index || !records[index]!.attachment?.sections.includes('references')) return false
      if (remainingRows && maxDocuments-- > 0) return true
      nextCursor = token({ index, row: 0, start: 0 })
      return false
    },
    collect(index: number, output: Citation[]) {
      const { paper, sourceId, attachment } = records[index]!
      const neighbors = records.filter(r => r.paper.id !== paper.id)
      const offset = index === from.index ? from.row : 0
      const rows = op.store.units(sourceId, offset, remainingRows + 1, 'references')
      for (const [n, unit] of rows.entries()) {
        const row = offset + n
        if (!remainingRows) {
          nextCursor = token({ index, row, start: 0 })
          return
        }
        remainingRows--
        for (const { identifier, start, end } of identifiers(unit.text)) {
          if (index === from.index && row === from.row && start < from.start) continue
          if (!remainingLinks) {
            nextCursor = token({ index, row, start })
            return
          }
          const ref = paperRef({
            kind: 'paper', scopeId: op.store.scopeId, sourceId, revision: attachment!.revision,
            unitId: unit.unitId, text: unit.text,
          }, [start, end])
          output.push({ identifier, method: unit.method, to: citationTarget(neighbors, identifier), ref })
          remainingLinks--
        }
      }
    },
  }
}
