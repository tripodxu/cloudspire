import { createEvidenceRef } from '../../../../services/research/evidence.js'
import { PAPER_TOOL_RESULT_BYTES, printedLabels as labels, type Label, type PaperToolRequest } from '../../../../tools/ResearchLibraryTool/input.js'
import { ApiError } from '../../../middleware/errorHandler.js'
import { printedRows, printedUnit, reviewTableLines, textBounds, type Span, type TableRow } from './figureTables.js'
import { fingerprint } from './model.js'
import type { PaperUnit } from './pdf.js'
import { type PaperAccess, recognitionScore, resultPage, selected } from './reading.js'
import { originalBytes } from './source.js'
import { differingTableValues, type TextComparison } from './tableComparison.js'
import { fullTextProjection, originalRange, searchableText } from './textMatch.js'

const excerptChars = 1536
type Request = Extract<PaperToolRequest, { action: 'figures' }>
type Located = { unit: PaperUnit; label: Label; panelText?: Span; shared?: string }
type Candidate = Located & {
  sourceId: string; revision: string; workId: string; mentions: PaperUnit[]
  queries: number[]; row?: TableRow; textComparison?: TextComparison; reason?: string; truncated: boolean; continuations: Span[]
  reviewLines?: Span[][]
}

// Keep an unbroken caption as the authoritative context. A numbered panel
// gets its own searchable span only for a clear sequence of marked clauses.
function panels(unit: PaperUnit, label: Label): Located[] {
  const full = [{ unit, label }]
  if (label.kind !== 'figure' || label.panel || unit.text.length > excerptChars) return full
  const marks = [...unit.text.matchAll(/\(([a-z])\)|（([a-z])）/giu)]
  if (marks.length < 2 || marks.length > 26) return full
  const parts: Located[] = []
  const shared = unit.text.slice(0, marks[0]!.index)
  for (const [index, mark] of marks.entries()) {
    const panel = (mark[1] ?? mark[2])!.toLowerCase()
    const start = mark.index
    const text = unit.text.slice(start, marks[index + 1]?.index).trimEnd()
    if (panel !== String.fromCharCode(97 + index) || !/[\p{L}\d]/u.test(text.slice(mark[0].length)) ||
        !/[\s.。:：;；\p{Script=Han}]/u.test(unit.text[start - 1] ?? '')) return full
    parts.push({ unit, label: { ...label, panel }, panelText: { unit, start, end: start + text.length }, shared })
  }
  return parts
}

// Region requests must start from the exact printed label, never an
// arbitrary nearby paragraph, figure mention, table or inferred panel.
export function isFigureLabel(unit: PaperUnit, start: number, end: number) {
  const [label] = labels(unit.text)
  if (!label || label.kind !== 'figure' || label.start !== start || label.end !== end ||
      unit.text.slice(0, start).trim() || unit.method !== 'text' || panels(unit, label).length !== 1) return false
  const rest = unit.text.slice(end).trimStart()
  return /^[.:：。|—–]/u.test(rest) && !/^[-–—]\s*(?:\d|[a-z]\b)/iu.test(rest)
}

// A typeset line can start with the final reference in a sentence, even
// "Fig. 2.". Require three consecutive lines in the same column and at
// the same pitch. An isolated, offset or separately styled label wins.
function wrappedReference(
  before: PaperUnit | undefined, previous: PaperUnit | undefined, unit: PaperUnit, rest: string,
) {
  const width = unit.pageWidth
  if (!/^[.。]/u.test(rest) || unit.method !== 'text' || !width || unit.boxes.length !== 1 ||
      previous?.method !== 'text' || previous.page !== unit.page || /[.。!！?？:：;；]$/u.test(previous.text.trimEnd())) return false
  // Layout mode can already have joined the preceding lines with LF.
  const joined = previous.text.includes('\n')
  const prior = joined ? previous : before
  if (prior?.page !== unit.page || prior.method !== 'text') return false
  const a = prior.boxes.at(joined ? -2 : -1)
  const b = previous.boxes.at(-1)
  const c = unit.boxes[0]!
  if (!a || !b || b.end !== previous.text.length ||
      a.end !== (joined ? b.start - 1 : prior.text.length) ||
      (b.start && previous.text[b.start - 1] !== '\n') || (a.start && prior.text[a.start - 1] !== '\n')) return false
  const em = c.height
  const step = c.y - b.y
  return step >= em * 0.9 && step <= em * 1.45 && Math.abs(step - (b.y - a.y)) <= em * 0.12 &&
    [a, b].every(box => Math.abs(box.x - c.x) <= em * 0.2 && Math.abs(box.height - em) <= em * 0.08 &&
      box.width >= width * 0.25) && Math.abs(a.width - b.width) <= em &&
    (rest.length === 1 || Math.abs(b.width - c.width) <= em)
}

function key(label: Label) {
  return [label.kind, label.number, label.panel ?? ''].join('.')
}

function phrase(value: string) {
  const [label] = labels(value)
  return label?.start === 0 && label.end === value.length ? label : fullTextProjection(value)
}

function matches(query: ReturnType<typeof phrase>, label: Label, text: string) {
  return typeof query === 'string' ? !!query && text.includes(query)
    : query.kind === label.kind && query.number === label.number && (!query.panel || query.panel === label.panel)
}

function candidates(
  units: PaperUnit[], source: Pick<Candidate, 'sourceId' | 'revision' | 'workId'>,
  phrases: ReturnType<typeof phrase>[], failed: Set<number>,
) {
  const captions: Array<Located & { index: number; rows: TableRow[]; reason?: string }> = []
  const declaredFigures = new Set<string>()
  const context = new Map<string, number[]>()
  function mention(id: string, index: number) {
    const refs = context.get(id) ?? []
    refs.push(index)
    context.set(id, refs)
  }
  for (const [index, unit] of units.entries()) {
    if (unit.section === 'references') continue
    const found = labels(unit.text)
    const label = found[0]
    if (!label) continue
    const id = key(label)
    const rest = unit.text.slice(label.end).trimStart()
    // A sentence beginning "Figure 2 shows ..." is still prose.
    const starts = !unit.text.slice(0, label.start).trim()
    if (/^(?:[-–—,、]|and\b|和|与)\s*(?:\d|[a-z]\b)/iu.test(rest)) continue
    const wrapped = starts && wrappedReference(units[index - 2], units[index - 1], unit, rest)
    const explicit = starts && !wrapped && /^[.:：。|—–-]/u.test(rest)
    // A line wrap may leave a parenthetical citation or a coordinated list
    // at the left margin. Keep single references as context, never as rows.
    const continuation = !explicit && (
      wrapped || /^[^()（）[\]【】。.!?！？;；\n]{0,96}[)）\]】]\s*(?:$|[.,:;!?。，：；！？])/u.test(rest) ||
      found.length > 1 && /^(?:and\b|or\b|versus\b|vs\b|和|与|以及|及|或|、)/iu.test(rest)
    )
    const candidate = starts && !continuation
    const rows = candidate && label.kind === 'table' && !failed.has(unit.page) ? printedRows(units, index) : []
    if (explicit || rows.length || candidate && !/^(?:shows?|illustrates?|presents?|compares?|indicates?|reports?|summari[sz]es?)\b|^(?:中|所示|显示|表明|说明|给出)/iu.test(rest)) {
      const reason = unit.method !== 'text' ? 'ocr' : failed.has(unit.page) ? 'partial-page'
        : !explicit && !rows.length ? 'uncertain-label'
        : label.kind === 'table' && !rows.length ? 'uncertain-layout' : undefined
      for (const located of panels(unit, label)) {
        captions.push({ ...located, index, rows, reason })
        if (!reason && label.kind === 'figure') declaredFigures.add(key(located.label))
      }
    } else if (found.length === 1 && !failed.has(unit.page)) {
      mention(id, index)
    }
  }

  // A bare label at the start of a line is a fallback. Once the same
  // figure and panel have an explicit caption in this attachment, preserve
  // the line as a possible reference instead of inventing a second figure.
  // Leave ambiguous table layouts out of this precedence rule.
  const counts = new Map<string, number>()
  const targets = captions.filter(({ unit, index, reason, label, panelText }) => {
    const id = key(label)
    if (reason === 'uncertain-label' && !panelText && declaredFigures.has(id)) {
      if (labels(unit.text).length === 1) mention(id, index)
      return false
    }
    counts.set(id, (counts.get(id) ?? 0) + 1)
    return true
  })
  const items: Candidate[] = []
  for (const { unit, label, panelText, shared, index, rows, reason } of targets) {
    const id = key(label)
    // No positional joins to neighboring prose. Require one explicit
    // reference and one target in this exact revision, including the panel.
    const references = context.get(id) ?? []
    const near = counts.get(id) === 1 && reason !== 'uncertain-label'
      ? references.map(i => units[i]!).filter(other => Math.abs(unit.page - other.page) <= 1) : []
    const scored = near.map(other => {
      const view = searchableText(other.text)
      const terms = phrases.filter(term => typeof term === 'string' && term && view.includes(term))
      return { other, score: terms.length }
    }).sort((a, b) => b.score - a.score || Math.abs(unit.page - a.other.page) - Math.abs(unit.page - b.other.page))
    const mentions = scored.slice(0, 2).map(m => m.other)
    const long = [unit, ...mentions].filter(u => u.text.length > excerptChars)
    const truncated = near.length > mentions.length || !!long.length
    const description = panelText ? shared + '\n' + unit.text.slice(panelText.start, panelText.end) : unit.text
    // The header and its continuation lines are shared by all verified rows.
    // Fold only the text of the same caption. Preserve every original offset.
    const continuations: Span[] = [...(rows[0]?.captionParts ?? [])]
    const title = [description, ...continuations.map(c => c.unit.text.slice(c.start, c.end))].join('\n')
    const caption = [title, ...mentions.map(m => m.text)].map(searchableText).join('\n')
    // Keep a literal anchor even when a matching clause or the printed
    // cross-reference falls beyond the bounded excerpt.
    for (const part of long) {
      const [ref] = labels(part.text)
      if (ref && ref.end > excerptChars) continuations.push({ unit: part, start: ref.start, end: ref.end })
      for (const term of phrases) {
        if (typeof term !== 'string') continue
        const range = originalRange(part.text, term, excerptChars)
        if (range && range[1] > excerptChars) continuations.push({ unit: part, start: range[0], end: range[1] })
      }
    }
    const common = phrases.map(term => matches(term, label, caption))
    // Unassigned fragments are strictly opt-in by printed table number.
    // Exclude them from phrase matching, ranking and numeric comparisons.
    // A cap on the number of referring paragraphs need not hide these lines.
    const reviewLines = reason === 'uncertain-layout' && counts.get(id) === 1 && !long.length &&
      phrases.some((term, i) => typeof term !== 'string' && common[i])
      ? reviewTableLines(units, index) : undefined
    const differences = rows.length && !truncated && !reason && references.length === 1 && near.length === 1
      ? differingTableValues(rows, units, references[0]!) : undefined
    for (const row of rows.length ? rows : [undefined]) {
      const textComparison = row && differences?.get(row)
      const reported = textComparison?.value
      const cells = row && phrases.length ? [...row.headings, ...row.values].map(c => searchableText(c.text)).join('\n') : ''
      const search = reported ? cells + '\n' + searchableText(reported.unit.text.slice(reported.start, reported.end)) : cells
      const queries = phrases.flatMap((query, i) => common[i] || matches(query, label, search) ? [i + 1] : [])
      if (phrases.length && !queries.length) continue
      items.push({ ...source, unit, label, panelText, mentions, row, queries, truncated, continuations,
        reviewLines, textComparison,
        reason: reason ?? (counts.get(id)! > 1 ? 'duplicate-label' : textComparison ? 'text-value-difference' : undefined) })
    }
  }
  return items
}

function present(scopeId: string, candidate: Candidate) {
  const { unit, label, sourceId, revision, workId, mentions, row, queries, truncated } = candidate
  function anchor({ unit, start, end }: Span) {
    const { unitId, page, paragraph, pageWidth, pageHeight, method, text } = unit
    const ref = createEvidenceRef({ kind: 'paper', scopeId, sourceId, revision, unitId, text }, start, end)
    return { ref, quote: text.slice(start, end), page, paragraph, method, ...recognitionScore(unit, ref),
      pageWidth, pageHeight, bounds: textBounds({ unit, start, end }) }
  }
  function excerpt(unit: PaperUnit) {
    let end = Math.min(unit.text.length, excerptChars)
    if (/[\uDC00-\uDFFF]/u.test(unit.text[end] ?? '')) end--
    return anchor({ unit, start: 0, end })
  }
  const columns = row?.headings.map((heading, i) => {
    const value = row.values[i]!
    const { unitStatus, unit } = printedUnit(heading, value)
    return { heading: anchor(heading), value: anchor(value), unitStatus, ...(unit && { unit: anchor(unit) }) }
  })
  const reviewLines = candidate.reviewLines?.map(line => line.map(anchor))
  // Omit the optional excerpt as a whole instead of cutting a printed line.
  const includeLines = reviewLines && Buffer.byteLength(JSON.stringify(reviewLines)) <= 16 * 1024
  const reason = candidate.reason ?? (columns?.some(c => c.unitStatus === 'ambiguous') ? 'ambiguous-unit'
    : mentions.some(m => m.method !== 'text') ? 'ocr-context' : truncated ? 'truncated' : undefined)
  return {
    workId, kind: label.kind, number: label.number, panel: label.panel, queries,
    evidence: reason ? 'review' : columns ? 'printed-row' : 'caption-only', reason,
    label: anchor({ unit, start: label.start, end: label.end }), caption: excerpt(unit),
    ...(candidate.panelText && { panelText: anchor(candidate.panelText) }),
    mentions: mentions.map(excerpt), ...(columns && { columns }), truncated,
    ...(candidate.textComparison && { textComparison: {
      condition: anchor(candidate.textComparison.condition), value: anchor(candidate.textComparison.value),
    } }),
    ...(includeLines && { reviewLines }),
    ...(candidate.continuations.length && { continuations: candidate.continuations.map(anchor) }),
  }
}

// Only read text batches from this attachment. Yield between batches so a
// cancellation, file replacement or revoked grant can interrupt both paths.
async function* indexedUnits(op: PaperAccess, sourceId: string, count: number, check: () => void) {
  for (let start = 0; start < count; start += 512) {
    if (start) await new Promise<void>(resolve => setImmediate(resolve))
    check()
    const batch = op.store.units(sourceId, start, 512)
    yield batch
    if (batch.length < 512) break
  }
}

// A direct label ref may have come from read/annotate without ever calling
// figures. Never trust the caller's choice between competing printed captions.
export async function uniquePrintedFigure(
  op: PaperAccess, sourceId: string, count: number, target: PaperUnit, check: () => void,
) {
  const [label] = labels(target.text)
  if (!label || label.kind !== 'figure' || target.section === 'references') return false
  let matched = false
  let seen = 0
  let previous: PaperUnit | undefined
  let last: PaperUnit | undefined
  for await (const batch of indexedUnits(op, sourceId, count, check)) {
    seen += batch.length
    for (const unit of batch) {
      const before = previous
      previous = last
      last = unit
      if (unit.section === 'references') continue
      const [other] = labels(unit.text)
      if (other?.kind !== 'figure' || other.number !== label.number || unit.text.slice(0, other.start).trim()) continue
      const rest = unit.text.slice(other.end).trimStart()
      if (wrappedReference(before, previous, unit, rest)) continue
      if (unit.unitId === target.unitId) {
        matched = true
        continue
      }
      if (/^[.:：。|—–-]/u.test(rest) && !/^[-–—]\s*(?:\d|[a-z]\b)/iu.test(rest)) return false
    }
  }
  check()
  return matched && seen === count
}

// Page four attachments at a time. Within a page, alternate independent
// works before spending the rest of the response on additional rows.
export async function figureEvidence(op: PaperAccess, input: Request) {
  const ids = [...new Set(input.sourceIds)]
  const stamp = op.store.readStamp()
  const check = () => {
    op.check()
    if (stamp !== op.store.readStamp()) throw ApiError.conflict('Library changed')
  }
  const records = ids.map(sourceId => ({ ...selected(op, sourceId), sourceId }))
  const binding = JSON.stringify([op.store.scopeId, op.grantId, input.queries,
    records.map(r => [r.sourceId, r.paper.revision, r.attachment?.revision])])
  const token = (index: number, offset: number, availability: string) => {
    const position = [index, offset, availability].join('.')
    return position + '.' + fingerprint(binding + ':' + position)
  }
  const [start = '0', row = '0', snapshot = ''] = input.cursor?.split('.') ?? []
  const index = Number(start)
  const offset = Number(row)
  if (![index, offset].every(n => Number.isSafeInteger(n) && n >= 0) || index >= ids.length ||
      index % 4 || input.cursor && input.cursor !== token(index, offset, snapshot)) {
    throw ApiError.conflict('Figure page changed')
  }
  const coverage: { sourceId: string; matched: number; status: string; failedPages?: number[]; failedPageCount?: number }[] = []
  const phrases = (input.queries ?? []).map(phrase)
  const works = new Map<string, Candidate[]>()
  for (const { paper, attachment, sourceId } of records.slice(index, index + 4)) {
    const report: typeof coverage[number] = { sourceId, matched: 0, status: 'metadata-only' }
    coverage.push(report)
    if (!attachment) continue
    const source = op.store.source(sourceId)
    const verified = source && !!await originalBytes(op.store, source, op.external, op.signal).catch(() => null)
    check()
    selected(op, sourceId)
    if (!verified) { report.status = 'unavailable'; continue }
    report.status = attachment.quality === 'text' && !attachment.failedPages.length && attachment.count ? 'text' : 'partial'
    if (attachment.failedPages.length) {
      report.failedPageCount = attachment.failedPages.length
      report.failedPages = attachment.failedPages.slice(0, 16)
    }
    const units: PaperUnit[] = []
    for await (const batch of indexedUnits(op, sourceId, attachment.count, check)) units.push(...batch)
    if (units.length !== attachment.count) { report.status = 'unavailable'; continue }
    const { workId } = paper
    const items = candidates(units, { sourceId, revision: attachment.revision, workId }, phrases, new Set(attachment.failedPages))
    report.matched = items.length
    const group = works.get(workId) ?? []
    for (const item of items) group.push(item)
    works.set(workId, group)
  }
  check()
  for (const id of ids) selected(op, id)
  const availability = fingerprint(JSON.stringify(coverage))
  const ranked = [...works.values()].flatMap(group =>
    group.sort((a, b) => b.queries.length - a.queries.length).map((item, round) => ({ item, round })))
    .sort((a, b) => a.round - b.round || b.item.queries.length - a.item.queries.length)
  if (offset && (offset >= ranked.length || snapshot !== availability)) {
    throw ApiError.conflict('Figure page changed')
  }
  const page = resultPage<ReturnType<typeof present>>(PAPER_TOOL_RESULT_BYTES - 4096)
  for (const { item } of ranked.slice(offset, offset + (input.limit ?? 6))) {
    if (!page.append(present(op.store.scopeId, item))) break
  }
  const next = offset + page.items.length
  const nextCursor = next < ranked.length ? token(index, next, availability)
    : index + 4 < ids.length ? token(index + 4, 0, '') : undefined
  return {
    figures: page.items, coverage, imageRead: false, rawDataRead: false,
    incomplete: !!nextCursor || coverage.some(item => item.status !== 'text') || page.items.some(item => item.evidence === 'review'),
    ...(nextCursor && { nextCursor }),
  }
}
