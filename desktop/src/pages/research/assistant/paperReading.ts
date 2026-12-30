import { ApiError } from '../../../api/client'
import type { LibraryApi, Located, SourceSelection } from '@/components/research/library/libraryApi'
import { researchPageSchema } from '../../../../../src/shared/research'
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
}

function changed(): never { throw new ApiError(409, null) }

// Return display text only. No file names from other editions, locators,
// credentials, or passages from an earlier selection go into another request.
export async function readPaperEvidence(
  api: Pick<LibraryApi, 'signal' | 'post'>, picks: SourceSelection[], titles: string[],
): Promise<PaperReading> {
  api.signal.throwIfAborted()
  const expectedPicks = picks
  const page = researchPageSchema.parse(await api.post('overview', { expectedPicks }))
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
        papers[index]!.items.push({
          text: quote, section: anchor.section, page: anchor.page, paragraph: anchor.paragraph, ocr: anchor.method === 'ocr',
        })
      }
    }
  }
  // No partial page should be published across a concurrent selection change.
  await api.post('review', { expectedPicks })
  api.signal.throwIfAborted()
  return { papers, incomplete: page.incomplete || papers.some(row => !row.items.length || row.items.some(item => item.ocr)) }
}
