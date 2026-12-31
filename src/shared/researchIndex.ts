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
const paper = z.strictObject({
  source: z.enum(['crossref', 'arxiv']),
  title: plain(512), year: z.int().min(1000).max(9999).optional(),
  doi: plain(512).refine(id => normalizeDoi(id) === id && !/\/\.{1,2}(?:\/|$)/u.test(id)).optional(),
  arxiv: plain(144).refine(id => normalizeArxiv(id) === id).optional(),
  abstract: plain(420).optional(),
  matches: z.array(z.int().min(0).max(1)).min(1).max(2),
}).refine(row => row.source === 'arxiv' ? !!row.arxiv : !!row.doi && !row.arxiv)
const repository = z.strictObject({
  name: z.string().regex(/^[a-z0-9][a-z0-9-]{0,38}\/(?!\.{1,2}$)[a-z0-9._-]{1,100}$/iu),
  description: plain(240).optional(), language: plain(48).optional(), license: plain(64).optional(),
})

export const researchIndex = z.strictObject({
  searches: z.array(search).min(1).max(2),
  papers: z.array(paper).max(5),
  github: search,
  repositories: z.array(repository).max(5),
}).refine(data => data.papers.every(p => p.matches.every(i => data.searches[i]?.status === 'ok')) &&
  data.searches.every((s, i) => (s.status === 'ok') === data.papers.some(p => p.matches.includes(i))) &&
  (data.github.status === 'ok') === !!data.repositories.length)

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
