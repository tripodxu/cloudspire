import { z } from 'zod/v4'
import { normalizeArxiv, normalizeDoi } from './researchIdentifiers.js'

// Compact, public metadata only. No arbitrary links, file paths, session
// credentials, subscription state, result bodies or user-supplied HTML.
const plain = (max: number) => z.string().min(1).max(max).regex(/^[^<>\p{C}]+$/u)
const status = z.enum(['ok', 'empty', 'rate', 'poll', 'network', 'invalid', 'unavailable', 'restricted', 'unscoped', 'excluded'])
const keywords = plain(128).regex(/^[\p{L}\p{M}\d -]+$/u)
const search = z.strictObject({
  query: keywords.optional(), status, retryAt: z.int().positive().optional(),
}).refine(row => row.status !== 'ok' || !!row.query)
// Graph lookups use a deliberately smaller subset of public Crossref
// identifiers. Reject URL syntax, escapes and paths in the suffix.
export function citationDoi(id: string) {
  return /^10\.\d{4,9}\/[a-z0-9][a-z0-9._;():-]{0,199}$/u.test(id)
}
const trail = z.strictObject({
  seed: plain(212).refine(citationDoi),
  status: z.enum(['ok', 'empty', 'rate', 'poll', 'network', 'unavailable']),
  retryAt: z.int().positive().optional(),
})
const paper = z.strictObject({
  source: z.enum(['crossref', 'arxiv', 'semanticscholar']),
  title: plain(512), year: z.int().min(1000).max(9999).optional(),
  doi: plain(512).refine(id => normalizeDoi(id) === id && !/\/\.{1,2}(?:\/|$)/u.test(id)).optional(),
  arxiv: plain(144).refine(id => normalizeArxiv(id) === id).optional(),
  abstract: plain(420).optional(),
  matches: z.array(z.int().min(0).max(1)).max(2),
  direction: z.enum(['reference', 'citation']).optional(),
}).refine(row => row.source === 'semanticscholar'
  ? !!row.direction && !row.matches.length && !!row.doi && citationDoi(row.doi) && !row.arxiv && !row.abstract
  : !row.direction && !!row.matches.length && (row.source === 'arxiv' ? !!row.arxiv : !!row.doi && !row.arxiv))
const repository = z.strictObject({
  name: z.string().regex(/^[a-z0-9][a-z0-9-]{0,38}\/(?!\.{1,2}$)[a-z0-9._-]{1,100}$/iu),
  description: plain(240).optional(), language: plain(48).optional(), license: plain(64).optional(),
})

export const researchIndex = z.strictObject({
  searches: z.array(search).min(1).max(2),
  papers: z.array(paper).max(5),
  trail: trail.optional(),
  github: search,
  repositories: z.array(repository).max(5),
}).refine(data => data.papers.every(p => p.matches.every(i => data.searches[i]?.status === 'ok')) &&
  data.searches.every((s, i) => (s.status === 'ok') === data.papers.some(p => p.matches.includes(i))) &&
  (data.github.status === 'ok') === !!data.repositories.length)
  .refine(data => {
    const [seed, ...others] = data.papers
    if (!data.trail) return data.papers.every(row => !row.direction)
    return seed?.source === 'crossref' && seed.doi === data.trail.seed && data.searches.length === 2 &&
      seed.matches.includes(0) && seed.matches.includes(1) &&
      (data.trail.status === 'ok') === (others.length > 0) && others.every(row => !!row.direction) &&
      new Set(data.papers.map(row => row.doi)).size === data.papers.length &&
      others.filter(row => row.direction === 'reference').length <= 2 &&
      others.filter(row => row.direction === 'citation').length <= 2
  })

export type ResearchIndex = z.infer<typeof researchIndex>
export type IndexSearch = ResearchIndex['github']
export type IndexedPaper = ResearchIndex['papers'][number]

export function publicPaperUrl(item: IndexedPaper) {
  return item.arxiv ? 'https://arxiv.org/abs/' + item.arxiv
    : 'https://doi.org/' + item.doi!.split('/').map(encodeURIComponent).join('/')
}

export function publicRepositoryUrl(item: ResearchIndex['repositories'][number]) {
  return 'https://github.com/' + item.name
}
