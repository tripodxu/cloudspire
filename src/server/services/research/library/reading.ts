import { randomUUID } from 'node:crypto'
import { createResearchRun } from '../../../../services/research/run.js'
import { createEvidenceRef } from '../../../../services/research/evidence.js'
import { MAX_EVIDENCE_CHARS, type EvidenceRef, type EvidenceLink, type ResearchPage, type ResearchSelection } from '../../../../shared/research.js'
import { PAPER_TOOL_RESULT_BYTES, type PaperToolRequest } from '../../../../tools/ResearchLibraryTool/input.js'
import { ApiError } from '../../../middleware/errorHandler.js'
import type { Operation } from './ingest.js'
import { fullTextProjection, originalRange, PAPER_READER_PAGE_SIZE, projectionFor, searchableText } from './textMatch.js'
import { card, catalogText, matchesFilter, type CatalogFilter, type CatalogMatch, type Note, type Paper, type SourceSelection, withoutRaw } from './model.js'
import { groundedNote } from './noteCitations.js'
import type { PaperUnit } from './pdf.js'
import { isSectionHeading } from './pdfLayout.js'
import { referenceWindow, type Citation } from './references.js'
import type { StoredSource } from './storage.js'
import { createPaperSource, originalBytes, paperRef, storageReader } from './source.js'

export type PaperAccess = Operation & {
  grantId: string
  selection: ResearchSelection
  picks: readonly SourceSelection[]
}

export function selectedRecord(op: PaperAccess, pick: SourceSelection) {
  op.check()
  const paper = op.store.require(pick.id, pick.revision)
  if (pick.id === pick.sourceId && !pick.sourceRevision) return { paper, attachment: null }
  const attachment = paper.attachments.find(a => a.sourceId === pick.sourceId &&
    a.revision === pick.sourceRevision && !a.revoked)
  if (!attachment) throw ApiError.notFound('Source unavailable')
  return { paper, attachment }
}

// Review and grant use the same ordered selection. A stale page cannot
// silently replace the edition, attachment or revision being shared.
export function reviewPicks(op: PaperAccess, expected: readonly SourceSelection[]) {
  op.check()
  if (op.picks.length !== expected.length || op.picks.some((pick, index) => {
    const other = expected[index]!
    return pick.id !== other.id || pick.revision !== other.revision ||
      pick.sourceId !== other.sourceId || pick.sourceRevision !== other.sourceRevision
  })) throw ApiError.conflict('Review the selected editions before sharing')
  return op.picks.map(pick => {
    const { paper, attachment } = selectedRecord(op, pick)
    const { title, doi, arxiv, url } = paper.citation
    return { sourceId: pick.sourceId, title: title || doi || arxiv || url, file: attachment?.name }
  })
}

export function selected(op: PaperAccess, sourceId: string) {
  const pick = op.picks.find(s => s.sourceId === sourceId)
  if (!pick) throw ApiError.notFound('Source unavailable')
  return selectedRecord(op, pick)
}

export function grantedPaperSource(op: PaperAccess) {
  return bindSource(op)
}

const overviewSections = ['abstract', 'methods', 'results', 'discussion', 'conclusion', 'experiments', 'introduction']

function matchedBody(op: PaperAccess, ref: EvidenceRef) {
  const { kind, scopeId, sourceId, revision, unitId, start, end, digest } = ref
  const unit = op.store.unit(sourceId, unitId)
  return unit && unit.section !== 'references' && end <= unit.text.length &&
    createEvidenceRef({ kind, scopeId, sourceId, revision, unitId, text: unit.text }, start, end).digest === digest
}

// Headings and the language of the question need not match. Sample actual
// paragraphs, using distributed windows for PDFs without recognized sections.
// Only original anchors leave the owner. A consumer still has to resolve them.
export async function paperOverview(op: PaperAccess, matches: readonly EvidenceRef[] = []): Promise<ResearchPage> {
  const documents = op.picks.filter(pick => pick.sourceRevision)
  const samples = new Map<string, EvidenceRef[]>()
  const limit = 12
  let incomplete = documents.length > limit
  async function sampleDocument(sourceId: string) {
    const { attachment } = selected(op, sourceId)
    const source = op.store.source(sourceId)
    if (!attachment || !source || !await originalBytes(op.store, source, op.external, op.signal)) {
      throw ApiError.notFound('Original unavailable')
    }
    selected(op, sourceId)
    incomplete ||= attachment.quality !== 'text' || !!attachment.failedPages.length
    const excerpts: EvidenceRef[] = []
    const seen = new Set<string>()
    function sample(rows: PaperUnit[]) {
      let best: PaperUnit | undefined
      let score = 0
      for (const row of rows) {
        if (row.section !== 'body' && !overviewSections.includes(row.section)) continue
        const text = row.text.slice(0, 320).trim()
        if (seen.has(text) || isSectionHeading(text) || /^(?:https?:\/\/|doi\s*:)/iu.test(text)) continue
        const letters = text.match(/\p{L}/gu)?.length ?? 0
        if (letters < 6) continue
        const sentence = /[。！？]|[.!?](?:\s|$)/u.test(text)
        if (!sentence && row.section === 'body' && row.page === 1 && row.paragraph === 1) continue
        const value = Number(sentence) * 160 + Math.min(160, letters)
        if (value > score) {
          score = value
          best = row
        }
      }
      if (!best) return
      seen.add(best.text.slice(0, 320).trim())
      excerpts.push(paperRef({
        kind: 'paper', sourceId, scopeId: op.store.scopeId, revision: source!.attachment.revision,
        unitId: best.unitId, text: best.text,
      }, [0, 1]))
    }
    for (const section of overviewSections) {
      if (attachment.sections.includes(section)) sample(op.store.units(sourceId, 0, 12, section))
    }
    if (excerpts.length < 4) {
      const stride = Math.ceil(attachment.count / 4)
      for (let offset = 0; offset < attachment.count; offset += stride) {
        sample(op.store.units(sourceId, offset, Math.min(stride, 12)))
      }
    }
    samples.set(sourceId, excerpts)
  }

  // Spend the same overview allowance on the verified hits and their direct
  // citations. Only the caller's literal matches can seed the reference window.
  const expected = matches.length && documents.length > 1 ? op.picks.map(pick => ({ ...pick })) : undefined
  if (expected) {
    const cited = new Set<string>()
    const records = expected.map(pick => ({ sourceId: pick.sourceId, ...selectedRecord(op, pick) }))
    const window = referenceWindow(op, records)
    const hits = matches.slice(0, 8)
    for (const [index, { sourceId, paper, attachment }] of records.entries()) {
      const matched = hits.filter(ref => ref.kind === 'paper' && ref.scopeId === op.store.scopeId &&
        ref.sourceId === sourceId && ref.revision === attachment?.revision)
      if (!matched.length || !window.begin(index)) continue
      await sampleDocument(sourceId)
      if (!matched.some(ref => matchedBody(op, ref))) continue
      const links: Citation[] = []
      window.collect(index, links)
      for (const { to } of links) {
        if (to && records.some(r => r.sourceId === to && r.attachment && r.paper.workId !== paper.workId)) cited.add(to)
      }
    }
    incomplete ||= !!window.nextCursor
    documents.sort((a, b) => Number(cited.has(b.sourceId)) - Number(cited.has(a.sourceId)))
  }
  for (const { sourceId } of documents) {
    if (samples.size === limit) break
    if (!samples.has(sourceId)) await sampleDocument(sourceId)
  }
  // Uniqueness also depended on editions outside the returned sample.
  if (expected) reviewPicks(op, expected)
  else for (const sourceId of samples.keys()) selected(op, sourceId)
  const perDocument = documents.flatMap(({ sourceId }) => samples.has(sourceId) ? [samples.get(sourceId)!] : [])
  const refs: EvidenceRef[] = []
  // Give each selected document a turn before adding a second passage.
  for (let round = 0; perDocument.some(rows => rows.length > round); round++) {
    for (const rows of perDocument) {
      const ref = rows[round]
      if (!ref) continue
      if (refs.length === limit) return { refs, incomplete: true }
      refs.push(ref)
    }
  }
  return { refs, incomplete }
}

function bindSource(op: PaperAccess, review?: string) {
  const { scopeId } = op.store
  const picks = new Map(op.picks.map(p => [p.sourceId, p]))
  const validated = review ? new Set<string>() : undefined
  return createPaperSource({
    scopeId, grantId: op.grantId, reader: storageReader(op.store, op.external, review),
    selected: op.picks.flatMap(s => s.sourceRevision ? [{ sourceId: s.sourceId, revision: s.sourceRevision }] : []),
    canRead(sourceId, revision) {
      op.check()
      const pick = picks.get(sourceId)
      if (!pick || pick.sourceRevision !== revision || review && op.store.readStamp() !== review) return false
      if (validated?.has(sourceId)) return true
      if (!op.store.isCurrent(pick.id, pick.revision, sourceId, revision)) return false
      validated?.add(sourceId)
      return true
    },
  })
}

export function paperRun(op: PaperAccess) {
  return boundRun(op)
}

type Candidate = Pick<PaperUnit, 'page' | 'section' | 'method'> & {
  ref: EvidenceRef; workId: string; queries: number[]
}

// Reserve the first body round for different works. Within a round prefer
// a still-uncovered term (e.g. a null result) to another common match.
function shortlist(candidates: Candidate[], phrases: string[], limit: number) {
  const section = (hit: Candidate) => hit.section === 'references' ? 0 : hit.section === 'abstract' ? 1 : 2
  const pool = candidates.map(hit => ({ hit, terms: [...new Set(hit.queries.map(i => phrases[i - 1]!))] }))
  const covered = new Set<string>()
  const counts = new Map<string, number>()
  const round = (hit: Candidate) => counts.get(hit.workId) ?? 0
  const fresh = (terms: string[]) => terms.filter(term => !covered.has(term)).length
  const chosen: Candidate[] = []
  while (pool.length && chosen.length < limit) {
    pool.sort((a, b) => section(b.hit) - section(a.hit) || round(a.hit) - round(b.hit) ||
      fresh(b.terms) - fresh(a.terms) || b.terms.length - a.terms.length ||
      Number(a.hit.method === 'ocr') - Number(b.hit.method === 'ocr'))
    const { hit, terms } = pool.shift()!
    counts.set(hit.workId, round(hit) + 1)
    for (const term of terms) covered.add(term)
    chosen.push(hit)
  }
  return chosen
}

// Use the same per-source search and revision checks as literal search, but
// ration the candidate window per phrase AND per attachment. Only references
// leave this call. An agent still needs resolve before quoting any text.
export async function discoverPapers(op: PaperAccess, input: Extract<PaperToolRequest, { action: 'discover' }>) {
  const { offset = 0, limit = 12 } = input
  const ids = [...new Set(input.sourceIds)]
  const review = evidenceReview(op)
  const records = ids.map(id => selected(op, id))
  const page = ids.slice(offset, offset + 8)
  const next = offset + page.length
  const phrases = input.queries.map(fullTextProjection)
  const metadataOnly: string[] = []
  const truncated = new Map<string, string[]>()
  const candidates = new Map<string, Candidate>()
  const seen = new Set<string>()
  let incomplete = next < ids.length
  for (const [index, sourceId] of page.entries()) {
    const { paper, attachment } = records[offset + index]!
    if (!attachment) { metadataOnly.push(sourceId); continue }
    for (const [i, query] of input.queries.entries()) {
      if (phrases.indexOf(phrases[i]!) !== i) continue
      const result = await review.run.search('papers', 'paper', { query, sourceIds: [sourceId], limit: 6 })
      review.check()
      if (result.status !== 'ok') return result
      incomplete ||= result.page.incomplete
      const phrase = phrases[i]!
      if (result.page.nextCursor) truncated.set(phrase, [...truncated.get(phrase) ?? [], sourceId])
      for (const ref of result.page.refs) {
        if (seen.has(ref.digest)) continue
        seen.add(ref.digest)
        const unit = op.store.unit(sourceId, ref.unitId)
        if (!unit) return { status: 'unavailable' as const }
        const view = searchableText(unit.text.slice(ref.start, ref.end))
        const queries = phrases.flatMap((term, n) => term && view.includes(term) ? [n + 1] : [])
        // Two terms can fall in disjoint windows of one long paragraph.
        // Retain both resolvable ranges, merging identical term coverage.
        const key = JSON.stringify([sourceId, ref.unitId, queries])
        if (candidates.has(key)) continue
        const { page, section, method } = unit
        candidates.set(key, { ref, workId: paper.workId, queries, page, section, method })
      }
    }
  }
  review.check()
  for (const id of ids) selected(op, id)
  const all = [...candidates.values()]
  const hits = shortlist(all, phrases, limit)
  const coverage = phrases.map((phrase, i) => {
    const count = (rows: Candidate[]) => new Set(rows.filter(r => r.queries.includes(i + 1)).map(r => r.workId)).size
    const moreIn = truncated.get(phrase)
    return { query: i + 1, works: count(all), shown: count(hits), truncated: !!moreIn, ...(moreIn && { moreIn }) }
  })
  return {
    status: 'ok' as const, hits, coverage, metadataOnly, ...(next < ids.length && { next }),
    incomplete: incomplete || !!truncated.size || !!metadataOnly.length || seen.size > hits.length,
  }
}

function boundRun(op: PaperAccess, review?: string) {
  return createResearchRun({
    scopeId: op.store.scopeId, signal: op.signal, selection: op.selection, sources: { paper: bindSource(op, review) },
  })
}

export async function catalog(op: Operation, f: CatalogFilter) {
  op.check()
  const { store } = op
  const limit = f.limit ?? 50
  const offset = f.offset ?? 0
  const generation = store.generation()
  const check = () => {
    op.check()
    if (store.generation() !== generation) throw ApiError.conflict('Library changed')
  }
  const budget = 8 * 1024 * 1024
  const newPage = () => resultPage<ReturnType<typeof card>>(budget)
  let page = newPage()
  let previous = 0
  let incomplete = false
  let skipped = 0
  const query = f.query?.trim() ?? ''
  let next: number | undefined
  const textSearch = f.fullText && query
  const ids = textSearch ? store.fullTextIds() : store.ids(query, 0, 10001)
  const { offset: _offset, limit: _limit, fullText: _text, query: _query, ...filters } = f
  const facets = Object.values(filters).some(value => value !== undefined) ? filters : undefined
  let priorIds: string[] | undefined = offset && !textSearch ? [] : undefined
  let priorBytes = 0
  // Advance one bounded chunk of local lookups in a single SQLite read
  // snapshot. Yield a candidate to verify outside the lock, or give the
  // host a chance to process revocation before scanning the next chunk.
  function* scan(): Generator<StoredSource | 'pause', void, boolean> {
    // A catalog operation belongs to the desktop owner. Agents only receive
    // selectedCatalog and cannot broaden their grant by changing a filter.
    for (let index = 0; index < ids.length; index++) {
      if (index >= 10000) { incomplete = true; break }
      if (index && index % 32 === 0) yield 'pause'
      op.check()
      const id = ids[index]!
      if (!textSearch && (priorIds || facets)) {
        const bytes = store.catalogEstimate(id, facets)
        if (!bytes) continue
        if (priorIds) {
          if (priorIds.length === limit) {
            previous = skipped
            priorIds = []
            priorBytes = 0
          }
          priorBytes += bytes
          if (priorBytes <= budget - 1024) {
            priorIds.push(id)
            if (++skipped === offset) priorIds = undefined
            continue
          }
          // Large records make the upper bound inconclusive. Reconstruct
          // just this page and continue with the original exact byte budget.
          for (const prior of priorIds) page.append(card(store.require(prior)))
          priorIds = undefined
        }
      }
      const paper = store.require(id)
      if (!matchesFilter(paper, f)) continue
      let match: CatalogMatch | undefined
      if (textSearch) {
        for (const file of paper.attachments) {
          if (file.revoked) continue
          if (file.quality !== 'text') incomplete = true
          // The unindexed reader scans bounded batches. Exhaust them before
          // treating a missing hit as conclusive, yielding for cancellation.
          let cursor = 0
          while (cursor < file.count) {
            const batch = store.matches(file.sourceId, query, cursor, 1, file.count)
            const row = batch.rows[0]
            if (row && originalRange(row.body, query, MAX_EVIDENCE_CHARS)) {
              const source = store.source(file.sourceId)
              const unit = store.unit(file.sourceId, row.unitId)
              if (unit && source?.id === id && source.attachment.revision === file.revision &&
                  (yield source)) {
                match = { sourceId: file.sourceId, revision: file.revision, page: unit.page }
              } else incomplete = true
              break
            }
            if (row) incomplete = true
            const end = row ? row.ordinal + 1 : batch.scanned
            if (end <= cursor) { incomplete = true; break }
            cursor = end
            if (cursor < file.count) yield 'pause'
          }
          if (match) break
        }
        if (!match) continue
      }
      // Reconstruct the real page boundaries as we scan the filtered set.
      // A byte-limited page can end well before the requested item limit.
      const item = card(paper, match)
      if (page.items.length === limit || !page.append(item)) {
        if (skipped >= offset) { next = offset + page.items.length; break }
        previous = skipped
        page = newPage()
        page.append(item)
      }
      if (skipped < offset && ++skipped === offset) page = newPage()
    }
  }

  const work = scan()
  let verified = false
  while (true) {
    const step = store.readBatch(() => {
      check()
      return work.next(verified)
    })
    if (step.done === true) break
    if (step.value === 'pause') {
      await new Promise<void>(resolve => setImmediate(resolve))
      verified = false
    } else {
      verified = !!await originalBytes(store, step.value, op.external, op.signal).catch(() => null)
    }
  }
  check()
  return { records: page.items, previous: offset ? previous : undefined, next, incomplete, total: store.count(), indexed: store.index }
}

// The bridge limits bytes, not characters. Keep complete records and reserve
// space for the JSON envelope including the continuation and revision.
export function resultPage<T>(bytes = PAPER_TOOL_RESULT_BYTES, allowLargeItem = false) {
  const items: T[] = []
  let remaining = bytes - 1024
  return {
    items,
    append(value: T) {
      const bytes = Buffer.byteLength(JSON.stringify(value)) + 1
      if (bytes > remaining && (items.length || !allowLargeItem)) {
        if (!items.length) throw new ApiError(413, 'Record too large', 'TOO_LARGE')
        return false
      }
      remaining -= bytes
      items.push(value)
      return true
    },
  }
}

export function selectedCatalog(op: PaperAccess, f: Pick<CatalogFilter, 'query' | 'offset' | 'limit'>) {
  const offset = f.offset ?? 0
  const limit = f.limit ?? 20
  const records = op.picks.flatMap(pick => {
    const { paper, attachment } = selectedRecord(op, pick)
    if (f.query && !catalogText(paper).includes(projectionFor(f.query))) return []
    const { id, workId, revision, edition } = paper
    return [{
      id, workId, revision, edition, sourceId: pick.sourceId, sourceRevision: pick.sourceRevision,
      sections: attachment?.sections ?? [], quality: attachment?.quality ?? 'metadata',
      citation: card(paper).citation,
    }]
  })
  const page = resultPage<(typeof records)[number]>()
  for (const record of records.slice(offset, offset + limit)) {
    if (!page.append(record)) break
  }
  const next = offset + page.items.length
  return { records: page.items, total: records.length, ...(next < records.length && { next }) }
}

// Offset counts back from the latest item. Within each slice preserve the
// persisted order. A single large historical record must remain accessible.
function historySlice<T>(records: T[], offset: number, present: (value: T) => T) {
  if (offset > records.length) throw ApiError.badRequest('Invalid history offset')
  const page = resultPage<T>(1024 * 1024, true)
  for (let i = records.length - offset - 1; i >= 0 && page.items.length < 20; i--) {
    if (!page.append(present(records[i]!))) break
  }
  return page.items.reverse()
}

const alternativeView = (item: Paper['alternatives'][number]) => ({ ...item, citation: withoutRaw(item.citation) })

export function paperHistory(op: Operation, id: string, input: {
  expectedRevision: string; kind: 'notes' | 'alternatives'; offset: number
}) {
  op.check()
  const { kind, expectedRevision, offset } = input
  const paper = op.store.require(id, expectedRevision)
  const items = kind === 'notes'
    ? historySlice(paper.notes, offset, note => note)
    : historySlice(paper.alternatives, offset, alternativeView)
  return { id, revision: paper.revision, kind, offset, total: paper[kind].length, items }
}

export function details(op: Operation, id: string) {
  op.check()
  const paper = op.store.require(id)
  const versions = op.store.relatedVersions(paper).map(v => {
    const other = op.store.require(v.id)
    return { ...v, revision: other.revision, edition: other.edition, title: other.citation.title, arxiv: other.citation.arxiv, doi: other.citation.doi }
  })
  const { citation, alternatives, notes, ...rest } = paper
  return {
    ...rest, citation: withoutRaw(citation),
    notes: historySlice(notes, 0, note => note), noteCount: notes.length,
    alternatives: historySlice(alternatives, 0, alternativeView), alternativeCount: alternatives.length,
    versions, merges: op.store.history(paper.workId),
  }
}

// Report the weakest OCR word touched by this excerpt only. A Tesseract
// score is not a calibrated probability or a claim about the whole page.
export function recognitionScore(unit: PaperUnit, ref: EvidenceRef) {
  if (unit.method !== 'ocr') return {}
  let lowest = Infinity
  for (const box of unit.boxes) {
    if (box.end > ref.start && box.start < ref.end && box.confidence !== undefined &&
        box.confidence >= 0 && box.confidence <= 100) lowest = Math.min(lowest, box.confidence)
  }
  return lowest === Infinity ? {} : { minOcrConfidence: lowest }
}

export async function readSection(op: PaperAccess, input: {
  sourceId: string; section?: string; page?: number; offset?: number; limit?: number; charOffset?: number
}) {
  const { sourceId, section, page, offset = 0, limit = 12, charOffset = 0 } = input
  if (charOffset && limit !== 1) throw ApiError.badRequest('Read one passage at a time')
  const { attachment } = selected(op, sourceId)
  const source = op.store.source(sourceId)
  if (!attachment || !source || !await originalBytes(op.store, source, op.external, op.signal)) {
    throw ApiError.notFound('Original unavailable')
  }
  selected(op, sourceId)
  const units = op.store.units(sourceId, offset, limit + 1, section, page)
  const records = units.slice(0, limit).map(unit => {
    let end = Math.min(unit.text.length, charOffset + MAX_EVIDENCE_CHARS)
    if (end < unit.text.length && /[\uDC00-\uDFFF]/u.test(unit.text[end]!)) end--
    const ref = createEvidenceRef({
      kind: 'paper', sourceId, scopeId: op.store.scopeId,
      revision: attachment.revision, unitId: unit.unitId, text: unit.text,
    }, charOffset, end)
    return {
      ref, page: unit.page, paragraph: unit.paragraph, section: unit.section, method: unit.method,
      ...recognitionScore(unit, ref),
      quote: unit.text.slice(ref.start, ref.end), truncated: ref.end !== unit.text.length,
    }
  })
  const result = resultPage<(typeof records)[number]>()
  for (const record of records) {
    if (!result.append(record)) break
  }
  const next = units.length > result.items.length ? offset + result.items.length : undefined
  return { records: result.items, next, incomplete: attachment.quality !== 'text' }
}

export async function resolveWithAnchor(op: PaperAccess, ref: EvidenceRef) {
  return locate(op, ref, paperRun(op))
}

async function locate(op: PaperAccess, ref: EvidenceRef, run: ReturnType<typeof paperRun>) {
  const result = await run.resolve('papers', ref)
  if (result.status !== 'verified') return result
  op.check()
  const unit = op.store.unit(ref.sourceId, ref.unitId)
  if (!unit || !selected(op, ref.sourceId).attachment) return { status: 'unavailable' as const }
  const { page, paragraph, section, boxes, method, pageWidth, pageHeight } = unit
  return { ...result, anchor: {
    page, paragraph, section, method, pageWidth, pageHeight, ...recognitionScore(unit, ref),
    boxes: boxes.filter(b => b.end > ref.start && b.start < ref.end),
  } }
}

export async function annotationRef(op: PaperAccess, input: { sourceId: string; unitId: string; start: number; end: number }) {
  const { sourceId, unitId, start, end } = input
  const { attachment } = selected(op, sourceId)
  if (!attachment) throw ApiError.notFound('No original')
  const unit = op.store.unit(sourceId, unitId)
  if (!unit) throw ApiError.notFound('Unit unavailable')
  const ref = createEvidenceRef({
    kind: 'paper', scopeId: op.store.scopeId, sourceId, unitId, revision: attachment.revision, text: unit.text,
  }, start, end)
  return resolveWithAnchor(op, ref)
}

type NoteReceipt = { id: string; revision: string; noteId: string }

// Return a complete, verified page or no excerpts. The request-local
// review shares a managed file check, never an authorization or a quote.
export async function resolvePageWithAnchors(op: PaperAccess, refs: EvidenceRef[]) {
  const review = evidenceReview(op)
  const first = refs[0]
  if (!first || refs.length > PAPER_READER_PAGE_SIZE || refs.some(ref =>
    ref.kind !== 'paper' || ref.scopeId !== op.store.scopeId ||
    ref.sourceId !== first.sourceId || ref.revision !== first.revision)) {
    return { status: 'unavailable' as const }
  }
  const records = []
  for (const ref of refs) {
    const hit = await locate(op, ref, review.run)
    review.check()
    if (hit.status !== 'verified') return hit
    records.push(hit)
  }
  return { status: 'verified' as const, records }
}

function evidenceReview(op: PaperAccess) {
  op.check()
  const stamp = op.store.readStamp()
  const run = boundRun(op, stamp)
  const check = () => {
    op.check()
    if (op.store.readStamp() !== stamp) throw ApiError.conflict('Library changed')
  }
  return {
    run, check,
    async verified(link: EvidenceLink) {
      const result = link.ref.kind === 'paper' ? await run.resolve('papers', link.ref) : undefined
      check()
      return result?.status === 'verified' ? result : undefined
    },
  }
}

async function verifyLinks(op: PaperAccess, links: EvidenceLink[]) {
  const review = evidenceReview(op)
  const sources = new Map<string, string[]>()
  for (const link of links) {
    const result = await review.verified(link)
    if (!result) throw ApiError.conflict('Evidence no longer available')
    const excerpts = sources.get(link.ref.sourceId) ?? []
    excerpts.push(result.quote)
    sources.set(link.ref.sourceId, excerpts)
  }
  return () => {
    review.check()
    return [...sources].map(([source, excerpts]) => ({ citation: selected(op, source).paper.citation, excerpts }))
  }
}

export async function editNote(op: PaperAccess, id: string, noteId: string, input: {
  requestId: string; expectedRevision: string; text: string
}) {
  op.check()
  const action = ['editNote', id, noteId, input]
  const prior = op.store.replay<NoteReceipt>(op.actor, input.requestId, action)
  if (prior) return prior
  const paper = op.store.require(id, input.expectedRevision)
  const note = paper.notes.find(n => n.id === noteId)
  if (!note) throw ApiError.notFound('Note unavailable')
  const check = await verifyLinks(op, note.links)
  return op.store.receipt(op.actor, input.requestId, action, () => {
    // A source or the note itself may have changed while reading the original PDF.
    op.store.require(id, input.expectedRevision)
    check()
    note.text = input.text
    note.userEditedAt = new Date().toISOString()
    return { ...op.store.update(paper), noteId }
  })
}

export async function addNote(op: PaperAccess, input: {
  id: string; expectedRevision: string; kind: Note['kind']; text: string; links?: EvidenceLink[]; requestId: string
}, author: Note['author']) {
  op.check()
  // Saving the first note advances the edition and retires the old pick.
  // A retry only returns identifiers, never a quote from that retired grant.
  const prior = op.store.replay<NoteReceipt>(op.actor, input.requestId, ['note', input])
  if (prior) return prior
  const links = [...new Map((input.links ?? []).map(link => [
    [link.claimId, link.relation, link.ref.digest].join(':'), link,
  ])).values()]
  if ((input.kind === 'claim' && !links.some(l => l.relation === 'supports')) ||
      (input.kind === 'counterevidence' && !links.some(l => l.relation === 'contradicts'))) {
    throw ApiError.badRequest('Evidence required')
  }
  const check = await verifyLinks(op, links)
  return op.store.receipt(op.actor, input.requestId, ['note', input], () => {
    const paper = op.store.require(input.id, input.expectedRevision)
    const evidence = check()
    if (author === 'agent') {
      if (!evidence.length) evidence.push({ citation: paper.citation, excerpts: [] })
      if (!groundedNote(input.text, evidence)) {
        throw ApiError.badRequest('Check each citation against one linked paper and its exact passages, or omit it.')
      }
    }
    const note: Note = {
      id: randomUUID(), text: input.text, author, kind: input.kind, links, createdAt: new Date().toISOString(),
    }
    paper.notes.push(note)
    return { ...op.store.update(paper), noteId: note.id }
  })
}

export async function visibleNotes(op: PaperAccess, paper: Paper, offset = 0, limit = 20) {
  const review = evidenceReview(op)
  const page = resultPage<Note>()
  let index = offset
  // Never expose a linked note if any cited source stopped being readable.
  // Limit verification work even if all of the links are stale.
  for (; index < Math.min(paper.notes.length, offset + limit); index++) {
    const note = paper.notes[index]!
    let include = true
    for (const link of note.links) {
      if (!await review.verified(link)) {
        include = false
        break
      }
    }
    if (include && !page.append(note)) break
  }
  review.check()
  return { notes: page.items, next: index < paper.notes.length ? index : undefined, revision: paper.revision }
}
