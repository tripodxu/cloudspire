import { createHash } from 'node:crypto'
import { createEvidenceRef } from '../../../../services/research/evidence.js'
import { createResearchRun } from '../../../../services/research/run.js'
import { normalizeArxiv, normalizeDoi } from '../../../../shared/researchIdentifiers.js'
import { escapeRegExp } from '../../../../utils/stringUtils.js'
import type {
  EvidenceRef, ResearchSelection, ResearchSource, ResearchUnit,
} from '../../../../shared/research.js'
import type { Quote, RunInput } from './contracts.js'
import type { Coverage } from './sources.js'

export function fingerprint(...values: unknown[]) {
  return createHash('sha256').update(JSON.stringify(values)).digest('hex')
}

export function normalized(text: string) {
  return text.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim()
}

// Group declared origins for weighting only. Keep each edition's text, locator
// and revision intact so a changed observation can still challenge the others.
export function evidenceOrigin({ upstream }: Quote) {
  const preprint = normalizeArxiv(upstream)
  if (preprint) return 'arxiv:' + preprint.replace(/v\d+$/u, '')
  const doi = normalizeDoi(upstream)
  return doi ? 'doi:' + doi : 'label:' + upstream
}

// Only explicit data identifiers are evidence of a shared sample. Neither
// a product family nor similar place names establish identical observations.
const sampleId = /(?:\b(data[ _-]?set|sample)|(数据集|資料集|样本|樣本))[ _-]*(doi|id|accession|编号|編號|标识|標識)\s*[:：=]\s*([A-Za-z0-9][A-Za-z0-9_:/+.-]{0,255})(?=$|[\s,，;；。)）])/giu

/** Join declared origins for independence checks, never to merge text or citations. */
export function sampleGroups(rows: readonly Quote[]) {
  const roots = new Map<string, string>()
  function group(id: string): string {
    const next = roots.get(id)
    if (!next) return id
    const root = group(next)
    roots.set(id, root)
    return root
  }
  for (const row of rows) {
    const origin = group(evidenceOrigin(row))
    for (const [, en, zh, type, token] of row.quote.matchAll(sampleId)) {
      const id = token!.replace(/\.$/u, '')
      if (/^(?:na|n\/a|none|null|unknown|missing|tbd)$/iu.test(id)) continue
      const doi = normalizeDoi(id)
      if (!doi && type!.toLowerCase() === 'doi') continue
      const kind = /^(?:sample|样本|樣本)$/iu.test(en ?? zh!) ? 'sample' : 'dataset'
      const sample = group(doi ? 'data-doi:' + doi : kind + ':' + id)
      if (origin !== sample) roots.set(sample, origin)
    }
  }
  return (row: Quote) => group(evidenceOrigin(row))
}

const common = new Set((
  'do does did would could can may might should will which where how what why when who is are was were under ' +
  'compare between against and for in or with over than to by on of a the an as it this that from using ' +
  'compared versus vs any across we if you there about 是否 如何 哪些 什么 为什么 可能 能否 对于 影响 ' +
  '以及 什么样 一个 研究表明 です ます する から ある いる 대한 에서 어떤 하는'
).split(' '))

const segmenter = new Intl.Segmenter(undefined, { granularity: 'word' })

/** Segment a normalized search view only. Never apply these indexes to the saved unit. */
export function terms(text: string) {
  const result = new Set<string>()
  const words = normalized(text)
  for (const match of words.matchAll(/[\p{L}\p{N}][\p{L}\p{N}_+.#-]*/gu)) {
    const word = match[0].replace(/[.-]+$/u, '')
    if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(word)) {
      for (const { segment, isWordLike } of segmenter.segment(word)) {
        if (isWordLike && segment.length > 1 && !common.has(segment)) result.add(segment)
      }
    } else if (word && !common.has(word)) result.add(word)
  }
  return [...result]
}

// Word segmentation can split a hyphenated name next to Han text. Keep an
// adjacent release with its product so a bare version cannot match another one.
const identifier = /\b[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*(?:\s+v\d+(?:\.\d+)*(?:r\d+|[a-z])?)?\b/gi
const studyAbbreviation = /^(?:imerg|ibtracs|chirps|smap|rmse|mae|mse|fss|crps|ets|csi|auc)$/i

function queryParts(text: string) {
  const ids = new Set<string>()
  const abbreviations = new Set<string>()
  const mixed = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(text)
  const topic = text.normalize('NFKC').replace(identifier, raw => {
    const word = normalized(raw)
    if (word.length < 2 || common.has(word.split(' ')[0]!)) return raw
    if (/[\d._-]|[A-Z].*[A-Z]/.test(raw) || studyAbbreviation.test(word)) ids.add(word)
    else if (mixed && word.length <= 5) abbreviations.add(word)
    else return raw
    return ' '
  })
  for (const word of abbreviations) ids.add(word)
  return { ids: [...ids], words: terms(topic) }
}

export function researchQueries(question: string) {
  const quoted = /["“「『](.{1,120}?)["”」』]/gu
  const keywords = [...question.matchAll(quoted)].map(m => m[1]!)
  const original = [...new Set([...keywords, ...terms(question)])]
  const { ids, words } = queryParts(question.replace(quoted, ' '))
  if (!ids.length || (original.length <= 8 && !ids.some(id => id.includes(' ')))) return original.slice(0, 8)
  // Leave room for the topic and preserve the order of explicit quotations.
  return [...new Set([...keywords, ...ids.slice(0, 4), ...words, ...ids.slice(4)])].slice(0, 8)
}

type Passage = { ref: EvidenceRef; text: string; ordinal: number }
const hitLimit = 48

function passages(unit: ResearchUnit) {
  const out: Passage[] = []
  for (const part of unit.text.matchAll(/[^\r\n]+/gu)) {
    if (!part[0].trim()) continue
    const stop = part.index + part[0].length
    for (let start = part.index; start < stop;) {
      let end = Math.min(stop, start + 1200)
      if (end < stop) {
        const split = unit.text.slice(start, end).search(/[。！？.!?]\s*[^。！？.!?]*$/u)
        if (split > 550) end = start + split + 1
        if (/[\uDC00-\uDFFF]/u.test(unit.text[end]!)) end--
      }
      const text = unit.text.slice(start, end)
      if (text.trim()) out.push({ ref: createEvidenceRef(unit, start, end), text: normalized(text), ordinal: out.length })
      start = end
      if (out.length === 512) return out
    }
  }
  return out
}

export function createArtifacts(
  scopeId: string, materials: RunInput['materials'], selection: ResearchSelection, signal: AbortSignal,
) {
  const units = new Map<string, ResearchUnit>()
  const labels = new Map<string, Pick<Quote, 'title' | 'upstream'>>()
  const sections: Passage[][] = []
  let sample: EvidenceRef | undefined
  for (const [i, item] of materials.entries()) {
    const sourceId = 'material.' + (i + 1)
    const revision = fingerprint(item.title, item.text)
    const unit: ResearchUnit = { scopeId, kind: 'artifact', sourceId, revision, unitId: 'text', text: item.text }
    units.set(sourceId, unit)
    labels.set(sourceId, { title: item.title, upstream: item.upstream || sourceId })
    if (item.localTrial) sample = createEvidenceRef(unit, 0, unit.text.length)
    else sections.push(passages(unit))
  }
  const source: ResearchSource = {
    async readUnit(key) {
      return units.get(key.sourceId) ?? null
    },
    async search({ sourceIds, limit, query, cursor }) {
      const offset = Number(cursor ?? 0)
      if (!Number.isSafeInteger(offset) || offset < 0) throw Error('Expired cursor')
      // Numeric records can contain no query words. Resolve the whole selected
      // sample through the same scoped source instead of ranking individual rows.
      if (sample) return { refs: !offset && sourceIds.includes(sample.sourceId) ? [sample] : [], incomplete: false }
      const { words, ids } = queryParts(query)
      const names = ids.map(id => new RegExp('\\b' + escapeRegExp(id) + '\\b(?!\\.\\d)'))
      const needle = normalized(query)
      const ranked = sections.map(group => group.flatMap(p => {
        if (!sourceIds.includes(p.ref.sourceId)) return []
        const matches = words.reduce((count, key) => count + Number(p.text.includes(key)), 0)
          + names.reduce((count, name) => count + Number(name.test(p.text)), 0)
        // An embedded version prefix (V07 in V070) is not an exact phrase match.
        const phrase = (!names.length || matches > 0) && p.text.includes(needle)
        const score = 2 * Number(phrase) + matches
        return score ? [{ ...p, score }] : []
      }).sort((a, b) => b.score - a.score || a.ordinal - b.ordinal))
      // Round-robin before truncating so a long source cannot crowd out a counterexample.
      // If capped, fill spare seats with duplicate anchors only after distinct passages.
      const capped = ranked.reduce((count, rows) => count + rows.length, 0) > hitLimit
      const all = ranked.flatMap(rows => {
        const seen = new Set<string>()
        let repeats = 0
        return rows.map(({ ref, score }, index) => {
          if (!capped) return { ref, score, rank: index }
          const quote = units.get(ref.sourceId)!.text.slice(ref.start, ref.end)
          if (seen.has(quote)) return { ref, score, rank: hitLimit + repeats++ }
          seen.add(quote)
          return { ref, score, rank: seen.size - 1 }
        })
      }).sort((a, b) => a.rank - b.rank || b.score - a.score)
      return {
        refs: all.slice(offset, offset + limit).map(row => row.ref),
        ...(offset + limit < all.length && { nextCursor: String(offset + limit) }),
        incomplete: sections.some(group => group.length >= 512),
      }
    },
  }
  const run = createResearchRun({ scopeId, selection, signal, sources: { artifact: source } })
  const resolve = (ref: EvidenceRef) => run.resolve('brainstorm', ref)
  return {
    resolve,
    async original(ref: EvidenceRef) {
      const result = await resolve(ref)
      return result.status === 'verified' ? units.get(ref.sourceId)!.text : null
    },
    async search(queries: string[]) {
      const coverage: Coverage = { kind: 'artifact', verified: 0, pages: 0, gaps: [] }
      const hits: Quote[] = []
      const sourceIds = [...units.keys()]
      const query = queries.join(' ').slice(0, 512)
      let cursor: string | undefined
      while (sourceIds.length && query && hits.length < hitLimit) {
        const result = await run.search('brainstorm', 'artifact', { query, limit: 12, sourceIds, cursor })
        signal.throwIfAborted()
        coverage.pages++
        if (result.status !== 'ok') {
          coverage.gaps.push('unavailable')
          break
        }
        if (result.page.incomplete && !coverage.gaps.includes('incomplete')) coverage.gaps.push('incomplete')
        for (const ref of result.page.refs) {
          const checked = await resolve(ref)
          signal.throwIfAborted()
          if (checked.status !== 'verified') throw Error('Changed material')
          hits.push({ ref, quote: checked.quote, ...labels.get(ref.sourceId)! })
        }
        cursor = result.page.nextCursor
        if (!cursor) break
      }
      if (cursor) coverage.gaps.push('limit')
      coverage.verified = hits.length
      if (!hits.length && !coverage.gaps.length) coverage.gaps.push('no-match')
      return { hits, coverage }
    },
  }
}
