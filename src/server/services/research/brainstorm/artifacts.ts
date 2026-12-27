import { createHash } from 'node:crypto'
import { createEvidenceRef } from '../../../../services/research/evidence.js'
import { createResearchRun } from '../../../../services/research/run.js'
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

export function researchQueries(question: string) {
  const keywords = [...question.matchAll(/["“「『](.{1,120}?)["”」』]/gu)].map(m => m[1]!)
  return [...new Set([...keywords, ...terms(question)])].slice(0, 8)
}

type Passage = { ref: EvidenceRef; text: string; ordinal: number }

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
  for (const [i, item] of materials.entries()) {
    const sourceId = 'material.' + (i + 1)
    const revision = fingerprint(item.title, item.text)
    const unit: ResearchUnit = { scopeId, kind: 'artifact', sourceId, revision, unitId: 'text', text: item.text }
    units.set(sourceId, unit)
    labels.set(sourceId, { title: item.title, upstream: item.upstream || sourceId })
    sections.push(passages(unit))
  }
  const source: ResearchSource = {
    async readUnit(key) {
      return units.get(key.sourceId) ?? null
    },
    async search({ sourceIds, limit, query, cursor }) {
      const offset = Number(cursor ?? 0)
      if (!Number.isSafeInteger(offset) || offset < 0) throw Error('Expired cursor')
      const keys = terms(query)
      const needle = normalized(query)
      const ranked = sections.map(group => group.flatMap(p => {
        if (!sourceIds.includes(p.ref.sourceId)) return []
        const matches = keys.reduce((count, key) => count + Number(p.text.includes(key)), 0)
        const score = 2 * Number(p.text.includes(needle)) + matches
        return score ? [{ ...p, score }] : []
      }).sort((a, b) => b.score - a.score || a.ordinal - b.ordinal))
      // Round-robin before truncating so a long source cannot crowd out a counterexample.
      const all = ranked.flatMap(rows => rows.map((row, rank) => ({ rank, ...row })))
        .sort((a, b) => a.rank - b.rank || b.score - a.score)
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
      while (sourceIds.length && query && hits.length < 48) {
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
