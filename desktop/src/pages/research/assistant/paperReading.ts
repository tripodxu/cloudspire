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
  const sourceIds = expectedPicks.filter(pick => pick.sourceRevision).map(pick => pick.sourceId)
  const refs = new Map<string, EvidenceRef>()
  let incomplete = terms.length > 4
  const queries = sourceIds.length ? terms.slice(0, 4) : []
  if (!queries.length) return { refs: [], incomplete: true, queries }
  await api.post('review', { expectedPicks })
  const limit = 5
  for (const query of queries) {
    api.signal.throwIfAborted()
    const result = await api.post<ResearchSearchResult>('search', { query, sourceIds, limit })
    if (result.status !== 'ok') changed()
    const page = researchPageSchema.parse(result.page)
    if (page.refs.length > limit) changed()
    incomplete ||= page.incomplete || !!page.nextCursor
    for (const ref of page.refs) {
      const key = JSON.stringify([ref.kind, ref.scopeId, ref.sourceId, ref.revision, ref.unitId, ref.start, ref.end])
      if (refs.has(key) && refs.get(key)!.digest !== ref.digest) changed()
      refs.set(key, ref)
    }
  }
  return { refs: [...refs.values()], incomplete, queries }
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
