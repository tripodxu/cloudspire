import { ApiError } from '../../../api/client'
import type { LibraryApi, Located, SourceSelection } from '@/components/research/library/libraryApi'
import { researchPageSchema, type EvidenceRef, type ResearchSearchResult } from '../../../../../src/shared/research'
import { PAPER_READER_PAGE_SIZE } from '../../../../../src/server/services/research/library/textMatch'

export type PaperPassage = {
  text: string
  section: string
  page: number
  paragraph: number
  ocr: boolean
}
export type PaperReading = {
  papers: { title: string, items: PaperPassage[], version?: string }[]
  incomplete: boolean
  queries?: string[]
}

function changed(): never { throw new ApiError(409, null) }

type Reader = Pick<LibraryApi, 'signal' | 'post'>

// Search only this grant. A missing or stale response must never turn into
// a sample of unrelated papers. Recheck the full selection after locating.
async function searchPaperText(api: Reader, expectedPicks: SourceSelection[], terms: readonly string[]) {
  const versions = new Map(expectedPicks.filter(pick => pick.sourceRevision).map(pick => [pick.sourceId, pick.sourceRevision]))
  const sourceIds = [...versions.keys()]
  const queries = sourceIds.length ? terms.slice(0, 4) : []
  if (!queries.length) return { refs: [], incomplete: true, queries }
  await api.post('review', { expectedPicks })
  let incomplete = terms.length > queries.length
  const seen = new Map<string, string>()
  const buckets = new Map<string, { ref: EvidenceRef, rank: number }[]>()
  const limit = 5
  let scope: string | undefined
  for (const query of queries) {
    let remaining = sourceIds
    // The index scans in source order. When a dense paper fills its page,
    // give the other selected originals a turn. No new files or terms.
    for (let attempt = 0; attempt < 8 && remaining.length; attempt++) {
      api.signal.throwIfAborted()
      const result = await api.post<ResearchSearchResult>('search', { query, sourceIds: remaining, limit })
      if (result.status !== 'ok') changed()
      const page = researchPageSchema.parse(result.page)
      if (page.refs.length > limit) changed()
      incomplete ||= page.incomplete || !!page.nextCursor
      const covered = new Set<string>()
      for (const [rank, ref] of page.refs.entries()) {
        scope ??= ref.scopeId
        if (ref.kind !== 'paper' || ref.scopeId !== scope || !remaining.includes(ref.sourceId) ||
            ref.revision !== versions.get(ref.sourceId)) changed()
        covered.add(ref.sourceId)
        const key = JSON.stringify([ref.sourceId, ref.unitId, ref.start, ref.end])
        if (seen.has(key)) {
          if (seen.get(key) !== ref.digest) changed()
          continue
        }
        seen.set(key, ref.digest)
        const bucket = buckets.get(ref.sourceId) ?? []
        bucket.push({ ref, rank })
        buckets.set(ref.sourceId, bucket)
      }
      if (!page.nextCursor || !covered.size) break
      remaining = remaining.filter(id => !covered.has(id))
    }
  }
  // Interleave terms within each source and then sources, before spending
  // the existing twenty-passage location budget. Validate even omitted hits.
  const refs: EvidenceRef[] = []
  const groups = [...buckets.values()].map(rows => rows.sort((a, b) => a.rank - b.rank))
  for (let i = 0; refs.length < Math.min(20, seen.size); i++) {
    for (const group of groups) if (group[i] && refs.length < 20) refs.push(group[i]!.ref)
  }
  return { refs, incomplete: incomplete || seen.size > refs.length, queries }
}

// Return display text only. No file names from other editions, locators,
// credentials, or passages from an earlier selection go into another request.
export async function readPaperEvidence(
  api: Reader, picks: SourceSelection[], titles: string[], terms?: readonly string[],
): Promise<PaperReading> {
  api.signal.throwIfAborted()
  const expectedPicks = picks
  const page = terms ? await searchPaperText(api, expectedPicks, terms)
    : researchPageSchema.parse(await api.post('overview', { expectedPicks }))
  const bySource = new Map(picks.map((pick, index) => [pick.sourceId, { pick, index }]))
  const papers = titles.map(title => ({ title, items: [] as PaperPassage[] }))
  for (const ref of page.refs) {
    if (ref.kind !== 'paper' || ref.scopeId !== page.refs[0]?.scopeId ||
        bySource.get(ref.sourceId)?.pick.sourceRevision !== ref.revision) changed()
  }
  for (const [id, { index }] of bySource) {
    const selected = page.refs.filter(ref => ref.sourceId === id)
    for (let offset = 0; offset < selected.length; offset += PAPER_READER_PAGE_SIZE) {
      const refs = selected.slice(offset, offset + PAPER_READER_PAGE_SIZE)
      const result = await api.post<{ status: string, records?: Located[] }>('locate', { refs })
      if (result.status !== 'verified' || result.records?.length !== refs.length) changed()
      for (const [i, expected] of refs.entries()) {
        const hit = result.records[i]
        if (hit?.status !== 'verified') changed()
        const { ref, anchor, quote } = hit
        if (ref.kind !== 'paper' || ref.sourceId !== id || ref.scopeId !== expected.scopeId ||
            ref.unitId !== expected.unitId || ref.revision !== expected.revision || ref.digest !== expected.digest ||
            ref.start !== expected.start || ref.end !== expected.end || quote.length !== ref.end - ref.start ||
            !quote.trim() || !Number.isInteger(anchor.page) || anchor.page < 1 ||
            !Number.isInteger(anchor.paragraph) || anchor.paragraph < 1 ||
            (anchor.method !== 'text' && anchor.method !== 'ocr')) changed()
        if (terms && anchor.section === 'references') continue
        papers[index]!.items.push({
          text: quote, section: anchor.section, page: anchor.page, paragraph: anchor.paragraph, ocr: anchor.method === 'ocr',
        })
      }
    }
  }
  // No partial page should be published across a concurrent selection change.
  await api.post('review', { expectedPicks })
  api.signal.throwIfAborted()
  return {
    papers, ...('queries' in page && { queries: page.queries }),
    // Zero hits after a complete search of readable text is a valid result.
    incomplete: page.incomplete || papers.some((row, i) =>
      (!row.items.length && (!terms || !picks[i]?.sourceRevision)) || row.items.some(item => item.ocr)),
  }
}
