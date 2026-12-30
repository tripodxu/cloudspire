import { ApiError } from '../../../middleware/errorHandler.js'
import type { ResearchUnit } from '../../../../shared/research.js'
import { normalizeArxiv, normalizeDoi } from './bibliography.js'
import { fingerprint, type Paper } from './model.js'
import type { PaperUnit } from './pdf.js'
import { isSectionHeading } from './pdfLayout.js'
import { type PaperAccess, selected } from './reading.js'
import { originalBytes, paperRef } from './source.js'

const focus = ['methods', 'experiments', 'results', 'conclusion', 'related-work'] as const

function tokens(paper: Paper) {
  const { title, keywords } = paper.citation
  const { methods, datasets, topics, tags } = paper.labels
  const text = [title, ...keywords ?? [], ...methods, ...datasets, ...topics, ...tags]
    .join(' ').slice(0, 20_000).normalize('NFKC').toLowerCase()
  const parts = new Set<string>()
  for (const run of text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+|[\p{L}\p{N}_-]+/gu) ?? []) {
    if (/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(run)) {
      const points = [...run]
      for (let i = 1; i < points.length; i++) parts.add(points[i - 1]! + points[i]!)
    } else if (run.length > 1) parts.add(run)
  }
  return parts
}

// Optional, local feature hashing. This is a lexical embedding with collision
// risk, not a neural similarity score. Never persist or send the feature vectors.
function embedding(words: Set<string>) {
  const vector = new Float32Array(1024)
  for (const word of words) {
    let hash = 2166136261
    for (const c of word) hash = Math.imul(hash ^ c.codePointAt(0)!, 16777619)
    const index = hash & 1023
    vector[index] = vector[index]! + (hash < 0 ? -1 : 1)
  }
  const norm = Math.hypot(...vector) || 1
  return vector.map(v => v / norm)
}

function overlap(a: Set<string>, b: Set<string>) {
  const common = [...a].filter(t => b.has(t))
  return { common: common.slice(0, 12), score: common.length / Math.max(1, a.size + b.size - common.length) }
}

function similarity(records: { paper: Paper; sourceId: string }[], embed: boolean) {
  const features = records.map(r => tokens(r.paper))
  const vectors = embed ? features.map(embedding) : []
  return records.flatMap((a, i) => records.slice(i + 1).map((b, k) => {
    const j = i + k + 1
    const lexical = overlap(features[i]!, features[j]!)
    const score = embed
      ? vectors[i]!.reduce((sum, x, p) => sum + x * vectors[j]![p]!, 0)
      : lexical.score
    return { from: a.sourceId, to: b.sourceId, common: lexical.common, score }
  })).filter(item => item.score > 0).sort((a, b) => b.score - a.score).slice(0, 64)
}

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

type Edition = ReturnType<typeof selected> & { sourceId: string }
type Citation = Pick<PaperUnit, 'method'> & { identifier: string; to?: string; ref: ReturnType<typeof paperRef> }
type Position = { index: number; row: number; start: number }

function citationTarget(neighbors: Edition[], identifier: string) {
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
function referenceWindow(op: PaperAccess, records: Edition[], cursor?: string, maxDocuments = Infinity) {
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

function timelineItem({ sourceId, paper, attachment }: Edition) {
  const { citation, labels } = paper
  return {
    id: paper.id, workId: paper.workId, sourceId, title: citation.title, year: citation.year,
    authors: citation.authors?.slice(0, 8), doi: citation.doi, arxiv: citation.arxiv,
    annotations: {
      methods: labels.methods, datasets: labels.datasets, topics: labels.topics,
      experiments: labels.experiments, repositories: labels.repositories, questions: labels.questions,
    },
    extracts: [] as Array<Pick<PaperUnit, 'section' | 'page' | 'method'> & { quote: string; ref: ReturnType<typeof paperRef> }>,
    citations: [] as Citation[],
    missing: [] as string[],
    quality: attachment?.quality ?? 'metadata',
  }
}

async function checkOriginal(op: PaperAccess, sourceId: string) {
  op.check()
  const source = op.store.source(sourceId)
  if (!source || !await originalBytes(op.store, source, op.external, op.signal)) throw ApiError.notFound('Original unavailable')
}

async function readSelection(op: PaperAccess, ids: string[], compare: boolean, cursor?: string) {
  const records = [...new Set(ids)].map(sourceId => ({ sourceId, ...selected(op, sourceId) }))
  const window = referenceWindow(op, records, cursor)
  const timeline: ReturnType<typeof timelineItem>[] = []
  let incomplete = false
  let remaining = 128
  let later = records.filter(r => r.attachment).length
  // Keep each section's initial four rows. Only repeated headings draw on
  // the shared continuation budget, independently of excerpts and references.
  let extraRows = 128
  function firstPassage(sourceId: string, section: string) {
    for (let offset = 0; offset < 32; offset += 4) {
      if (offset && !extraRows) break
      if (offset) selected(op, sourceId)
      const count = offset ? Math.min(4, extraRows) : 4
      // On continuation, one lookahead distinguishes an exact end from a cutoff.
      const limit = offset ? count + 1 : count
      const rows = op.store.units(sourceId, offset, limit, section)
      if (offset) extraRows -= Math.min(count, rows.length)
      const unit = rows.slice(0, count).find(row => !isSectionHeading(row.text))
      if (unit || rows.length < limit) return { unit, limited: false }
    }
    return { unit: undefined, limited: true }
  }
  for (const [index, record] of records.entries()) {
    const { sourceId, attachment } = record
    const item = timelineItem(record)
    const trace = window.begin(index)
    if (attachment && (compare || trace)) {
      await checkOriginal(op, sourceId)
      selected(op, sourceId)
      if (trace) window.collect(index, item.citations)
      if (compare) {
        // Reserve room for a method and an experiment from each later PDF.
        // Long bibliographies have an independent continuation and budget.
        later--
        for (const section of focus) {
          if (!attachment.sections.includes(section)) {
            if (attachment.quality === 'text') item.missing.push(section)
            continue
          }
          if (remaining <= later * 2) { incomplete = true; break }
          const { unit, limited } = firstPassage(sourceId, section)
          if (!unit) {
            if (limited) incomplete = true
            else if (attachment.quality === 'text') item.missing.push(section)
            continue
          }
          const original: ResearchUnit = {
            kind: 'paper', scopeId: op.store.scopeId, sourceId, revision: attachment.revision,
            unitId: unit.unitId, text: unit.text,
          }
          const ref = paperRef(original, [0, 1])
          item.extracts.push({ section, method: unit.method, page: unit.page, quote: unit.text.slice(ref.start, ref.end), ref })
          remaining--
        }
      }
    }
    incomplete ||= !attachment || attachment.quality !== 'text'
    timeline.push(item)
  }
  for (const id of ids) selected(op, id)
  timeline.sort((a, b) => (a.year ?? Infinity) - (b.year ?? Infinity))
  return { timeline, incomplete, nextCursor: window.nextCursor, records }
}

export async function paperReferences(op: PaperAccess, ids: string[], cursor?: string) {
  const { timeline, incomplete, nextCursor } = await readSelection(op, ids, false, cursor)
  return { references: timeline.map(({ sourceId, citations }) => ({ sourceId, citations })), incomplete, nextCursor }
}

/** Explicit, one-hop comparisons over the grant only. Excerpts are original
 * data, labels are user annotations, all lexical neighbors are suggestions. */
export async function comparePapers(op: PaperAccess, ids: string[], embed = false) {
  return comparison(await readSelection(op, ids, true), embed)
}

function comparison({ timeline, incomplete, nextCursor, records }: Awaited<ReturnType<typeof readSelection>>, embed: boolean) {
  const gaps = records.flatMap(({ sourceId, paper }) => paper.labels.questions.map(question => ({
    sourceId, question, status: 'hypothesis' as const,
  })))
  return { timeline, gaps, similar: similarity(records, embed), metric: embed ? 'feature-hash-cosine' : 'jaccard', incomplete, nextCursor }
}

// Exclude function words from discovery only. Existing comparison scores
// remain comparable to earlier runs over the same selection.
const filler = new Set('an and are as at be by for from in into is it of on or the to was were with'.split(' '))
function topicalTerms(paper: Paper) {
  const words = tokens(paper)
  for (const word of filler) words.delete(word)
  return words
}

/** Find one-hop leads, not evidence. Keep the seed comparison and its cursor
 * unchanged. Incoming citations use a separate page, with the seeds first
 * in its binding so references can still identify the cited edition on resume. */
export async function relatedPapers(op: PaperAccess, ids: string[]) {
  const reading = await readSelection(op, ids, true)
  const seeds = reading.records
  const seedWorks = new Set(seeds.map(r => r.paper.workId))
  const candidates = op.picks.flatMap(({ sourceId }) => {
    if (ids.includes(sourceId)) return []
    const other = selected(op, sourceId)
    return seedWorks.has(other.paper.workId) ? [] : [{ sourceId, ...other }]
  })
  const records = [...seeds, ...candidates]
  const hasIdentifier = (r: Edition) => !!(r.paper.citation.doi || r.paper.citation.arxiv)
  const links = new Map<string, Citation>()
  for (const { sourceId, id, citations } of reading.timeline) {
    const peers = records.filter(r => r.paper.id !== id)
    for (const citation of citations) {
      const to = citationTarget(peers, citation.identifier)
      if (to) links.set(sourceId + ':' + to, { ...citation, to })
    }
  }

  const incoming = referenceWindow(op, records, undefined, 12)
  if (seeds.some(hasIdentifier)) {
    for (let i = seeds.length; i < records.length; i++) {
      if (!incoming.begin(i)) continue
      const { sourceId } = records[i]!
      await checkOriginal(op, sourceId)
      selected(op, sourceId)
      const citations: Citation[] = []
      incoming.collect(i, citations)
      for (const c of citations) if (c.to && ids.includes(c.to)) links.set(sourceId + ':' + c.to, c)
    }
  }
  for (const { sourceId } of records) selected(op, sourceId)

  // Rank only seed-to-candidate pairs. A dense cluster of non-seed papers
  // must not crowd out the relevant neighbors. Keep an exact edition per work.
  const terms = seeds.map(r => topicalTerms(r.paper))
  const matches = candidates.flatMap(({ sourceId, paper, attachment }) => {
    const words = topicalTerms(paper)
    return seeds.flatMap(({ sourceId: seed }, i) => {
      const { common, score } = overlap(terms[i]!, words)
      const cited = links.get(seed + ':' + sourceId)
      const citation = cited ?? links.get(sourceId + ':' + seed)
      if (!citation && !score) return []
      const { title, year } = paper.citation
      return [{
        seed, sourceId, workId: paper.workId, title: title && title.length <= 240 ? title : undefined,
        year, quality: attachment?.quality ?? 'metadata',
        relation: cited ? 'cited-by-seed' : citation ? 'cites-seed' : 'lexical',
        citation, common: common.filter(term => term.length <= 48).slice(0, 6), score,
      }]
    })
  }).sort((a, b) => Number(!!b.citation) - Number(!!a.citation) || b.score - a.score)
  const works = new Set<string>()
  const neighbors = matches.filter(match => {
    if (works.has(match.workId)) return false
    works.add(match.workId)
    return true
  }).slice(0, 12)
  const missingIdentifiers = records.filter(r => !hasIdentifier(r)).length
  const missingReferences = records.filter(r => !r.attachment?.sections.includes('references')).length
  const omittedWorks = works.size - neighbors.length
  const nextReferences = incoming.nextCursor ? {
    action: 'references' as const, sourceIds: records.map(r => r.sourceId), cursor: incoming.nextCursor,
  } : undefined
  const incomplete = !!(reading.nextCursor || nextReferences || missingIdentifiers || missingReferences ||
    omittedWorks || records.some(r => r.attachment?.quality !== 'text'))
  return { ...comparison(reading, false), neighbors, discovery: {
    incomplete, missingIdentifiers, missingReferences, omittedWorks, nextReferences,
  } }
}
