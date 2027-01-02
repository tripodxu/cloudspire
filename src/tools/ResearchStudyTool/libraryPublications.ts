import { publicationNotice } from '../../shared/researchPublicationStatus.js'
import { z } from 'zod/v4'
import { matchesEvidenceQuote } from '../../services/research/evidence.js'
import { evidenceRefSchema, researchIdSchema } from '../../shared/research.js'
import type { collectStudyReceipts } from './receipts.js'
import { bodyPassage, paperHeader, type EvidenceLink } from './sources.js'

type Identity = NonNullable<EvidenceLink['paper']>
type Edition = {
  revision: string
  citation: Identity
  headers: string[]
  excerpts: Set<string>
}
type History = ReturnType<typeof collectStudyReceipts>
const catalog = z.object({
  sourceId: researchIdSchema, sourceRevision: researchIdSchema,
  citation: z.object({
    title: z.string().trim().min(4).max(512), doi: z.string().trim().max(512).optional(),
    arxiv: z.string().trim().min(1).max(128).optional(),
    authors: z.array(z.string()).optional(), year: z.int().optional(),
  }),
})
const excerpt = z.object({
  ref: evidenceRefSchema, quote: z.string(), method: z.literal('text'),
  page: z.int().positive().optional(), truncated: z.boolean().optional(), section: z.string().optional(),
})
const bodySections = new Set(['body', 'introduction', 'methods', 'experiments', 'results',
  'discussion', 'conclusion', 'figure', 'table', 'formula'])

// A paper-only chat cannot call ResearchStudy. Use only the visible tools it
// already has, never another library read, a stored note or a search result.
export function libraryPapers(history: History) {
  if (!history.available || history.truncated) return []
  const editions = new Map<string, Edition>()
  const invalid = new Set<string>()
  let scope: string | undefined
  for (const { input, result } of history.library ?? []) {
    if (input.action === 'catalog') {
      if (!Array.isArray(result?.records)) return []
      for (const raw of result.records) {
        const record = catalog.safeParse(raw)
        if (!record.success) continue
        const { sourceId, sourceRevision, citation: { title, doi, arxiv, authors, year } } = record.data
        const citation = { title, doi, arxiv, author: authors?.[0], year }
        const prior = editions.get(sourceId)
        if (!prior) editions.set(sourceId, { citation, revision: sourceRevision, headers: [], excerpts: new Set() })
        else if (prior.revision !== sourceRevision || JSON.stringify(prior.citation) !== JSON.stringify(citation)) invalid.add(sourceId)
      }
      continue
    }
    const resolve = input.action === 'resolve'
    const requested = resolve ? evidenceRefSchema.safeParse(input.ref).data : undefined
    const id = resolve ? requested?.sourceId : input.sourceId
    if (typeof id !== 'string') return []
    const selected = editions.get(id)
    if (!selected) continue
    const records = resolve ? result?.status === 'verified' ? [result] : undefined : result?.records
    if (!Array.isArray(records)) {
      invalid.add(id)
      continue
    }
    const front: string[] = []
    for (const raw of records) {
      const data = excerpt.safeParse(raw)
      if (!data.success) continue
      const { ref, quote, page, truncated, section } = data.data
      if (ref.kind !== 'paper' || ref.sourceId !== id || ref.revision !== selected.revision ||
          (requested && JSON.stringify(requested) !== JSON.stringify(ref)) ||
          !matchesEvidenceQuote(ref, quote)) {
        invalid.add(id)
        continue
      }
      scope ??= ref.scopeId
      if (scope !== ref.scopeId) return []
      // Old receipts may still establish the header. A missing section
      // cannot establish a body quote, even with a matching text digest.
      if (section && bodySections.has(section)) selected.excerpts.add(quote)
      if (!resolve && !input.offset && !input.section && page === 1 && ref.start === 0 && !truncated) front.push(quote)
    }
    if (front.length) selected.headers.push(front.join('\n'))
  }
  return [...editions].flatMap(([id, item]) => {
    if (invalid.has(id) || item.headers.some(text => publicationNotice(text)?.kind === 'withdrawn')) return []
    const { arxiv, ...publication } = item.citation
    const exact = item.headers.some(text => paperHeader(item.citation, text))
    // A journal PDF may have a preprint alias only in the catalog. Keep
    // printed publication fields, never the alias or a mismatched stamp.
    if (!exact && !(arxiv && item.headers.some(text => {
      const header = paperHeader(publication, text)
      return header && !header.preprint.own
    }))) return []
    return [{ ...(exact ? item.citation : publication), locates(quote: string) {
      if (quote.length < 6 || quote.length > 640) return false
      for (const text of item.excerpts) if (bodyPassage(text, quote)) return true
      return false
    } }]
  })
}
