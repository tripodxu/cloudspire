import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod/v4'
import { evidenceLinkSchema, researchIdSchema as id } from '../../../../shared/research.js'
import { citationSchema, type Citation } from './bibliography.js'
import { comparableTitle, matchesArxivDoi } from './discoveryIdentity.js'

export function fingerprint(data: string | Uint8Array) {
  return createHash('sha256').update(data).digest('hex')
}

export const MAX_ARCHIVE_PART_BYTES = 48 * 1024 * 1024
export const digestSchema = z.string().regex(/^[a-f0-9]{64}$/)
export const importFormat = z.enum(['auto', 'bibtex', 'ris', 'zotero', 'identifier'])
export const exportFormat = z.enum(['bibtex', 'ris', 'zotero'])
export const parseOptions = z.strictObject({
  layout: z.boolean().default(false),
  ocr: z.boolean().default(false),
})
export type ParseOptions = z.output<typeof parseOptions>
const term = z.string().trim().min(1).max(512)
const terms = z.array(term).max(128).transform(values => [...new Set(values)])
const reading = z.enum(['unread', 'reading', 'read', 'paused'])
// Default values only apply to a new or migrated record. Zod 4 would
// otherwise supply them even on a partial edit such as toggling a star.
const labelFields = {
  folder: z.string().max(512),
  collections: terms, tags: terms, categories: terms, topics: terms,
  methods: terms, datasets: terms, experiments: terms, repositories: terms, questions: terms,
  status: reading, favorite: z.boolean(),
  importance: z.int().min(0).max(5), rating: z.int().min(0).max(5),
  review: z.string().max(8000),
}
export const labelPatch = z.strictObject(labelFields).partial()
export const labelsSchema = z.strictObject({
  folder: labelFields.folder.default(''),
  collections: terms.default([]),
  tags: terms.default([]),
  categories: terms.default([]),
  topics: terms.default([]),
  methods: terms.default([]),
  datasets: terms.default([]),
  experiments: terms.default([]),
  repositories: terms.default([]),
  questions: terms.default([]),
  status: reading.default('unread'),
  favorite: labelFields.favorite.default(false),
  importance: labelFields.importance.default(0),
  rating: labelFields.rating.default(0),
  review: labelFields.review.default(''),
})
export type Labels = z.infer<typeof labelsSchema>

export const catalogFilter = z.strictObject({
  query: z.string().trim().max(512).optional(),
  fullText: z.boolean().optional(),
  folder: term.optional(), collection: term.optional(), tag: term.optional(), category: term.optional(),
  topic: term.optional(), author: term.optional(), journal: term.optional(), conference: term.optional(),
  keyword: term.optional(), year: z.int().min(1).max(9999).optional(), status: reading.optional(),
  favorite: z.boolean().optional(), rating: z.int().min(0).max(5).optional(),
  importance: z.int().min(0).max(5).optional(),
  offset: z.int().min(0).max(1_000_000).optional(), limit: z.int().min(1).max(100).optional(),
})
export type CatalogFilter = z.infer<typeof catalogFilter>

export type LibraryNavigation = {
  total: number
  scanned: number
  incomplete: boolean
  counts: Record<Labels['status'] | 'favorite', number>
  groups: {
    field: 'folder' | 'collection' | 'category' | 'tag' | 'topic'
    items: { name: string; count: number }[]
  }[]
}

export const attachmentSchema = z.object({
  sourceId: id, fingerprint: digestSchema, revision: digestSchema,
  name: z.string().min(1).max(512), storage: z.enum(['managed', 'external']),
  size: z.int().nonnegative(), parser: term, options: parseOptions,
  quality: z.enum(['text', 'partial', 'scan', 'encrypted', 'damaged', 'unavailable', 'too-large']),
  failedPages: z.array(z.int().positive()).max(2000), warnings: z.array(term).max(100),
  pageCount: z.int().nonnegative(), count: z.int().nonnegative(),
  sections: z.array(term).max(256), revoked: z.boolean().default(false),
  // Only external references disabled by a portable restore can be
  // reattached to their old identity. User-revoked files never get this flag.
  pendingScope: id.optional(),
  importedAt: z.string(),
}).passthrough()
export type Attachment = z.infer<typeof attachmentSchema>

export const noteInput = z.strictObject({
  kind: z.enum(['note', 'claim', 'inference', 'counterevidence', 'hypothesis']),
  text: z.string().trim().min(1).max(8000),
  links: z.array(evidenceLinkSchema).max(16).default([]),
})
const note = noteInput.extend({
  id, author: z.enum(['user', 'agent']), createdAt: z.string(),
  // Older notes have never been edited. Only a committed user edit sets this timestamp.
  userEditedAt: z.iso.datetime().optional(),
}).passthrough()
export type Note = z.infer<typeof note>

export const paperSchema = z.object({
  version: z.literal(2), id, workId: id, revision: id,
  edition: z.enum(['preprint', 'published', 'other']),
  citation: citationSchema.loose(),
  provenance: z.record(z.string(), z.string()),
  alternatives: z.array(z.object({ origin: term, citation: citationSchema.loose(), at: z.string() }).passthrough()).max(5000),
  labels: labelsSchema.loose(), attachments: z.array(attachmentSchema).max(100),
  notes: z.array(note).max(5000),
  createdAt: z.string(), updatedAt: z.string(),
}).passthrough()
export type Paper = z.infer<typeof paperSchema>
export type SourceSelection = { id: string; sourceId: string; revision: string; sourceRevision?: string }

export function titleKey(title?: string) {
  return (title ?? '').normalize('NFKC').toLowerCase().replace(/[\p{P}\p{Z}\s]/gu, '')
}

export function editionKind(citation: Citation): Paper['edition'] {
  // Crossref's proceedings-article is a publication even when the
  // publisher did not supply an event or a container title.
  if (citation.source === 'crossref' && citation.kind === 'inproceedings') return 'published'
  if (citation.kind === 'preprint' || citation.arxiv && !citation.journal && !citation.conference) return 'preprint'
  return citation.journal || citation.conference || ['article', 'journal-article', 'proceedings-article'].includes(citation.kind ?? '')
    ? 'published' : 'other'
}

// A publication DOI identifies the final edition. Multiple publications
// may cite the same draft. A preprint's own arXiv version takes precedence
// over a DOI pointing at its repository or a later publication.
export function compareIdentifiers(paper: Paper, citation: Citation, edition: Paper['edition']) {
  const current = paper.citation
  if (edition !== 'other' && paper.edition !== 'other' && paper.edition !== edition) return false
  if (edition === paper.edition) {
    if (edition === 'published' && current.doi && citation.doi) return current.doi === citation.doi
    if (current.arxiv && citation.arxiv) return current.arxiv === citation.arxiv
  }
  if (current.doi && citation.doi && current.doi !== citation.doi) return false
  if (current.arxiv && citation.arxiv && current.arxiv !== citation.arxiv) return false
  if (current.doi && current.doi === citation.doi || current.arxiv && current.arxiv === citation.arxiv) return true
  // No comparable identifiers. The caller may still have identical bytes.
  return undefined
}

export function makePaper(citation: Citation, origin: string, workId = randomUUID() as string): Paper {
  const now = new Date().toISOString()
  return {
    version: 2, id: randomUUID(), workId, revision: randomUUID(), citation,
    edition: editionKind(citation), attachments: [], notes: [], alternatives: [],
    provenance: Object.fromEntries(Object.keys(citation).map(key => [key, origin])),
    labels: labelsSchema.parse({}), createdAt: now, updatedAt: now,
  }
}

export function recordAlternative(paper: Paper, candidate: Citation, origin: string) {
  const citation = citationSchema.parse(candidate)
  const key = JSON.stringify(citation)
  if (!paper.alternatives.some(entry => entry.origin === origin && JSON.stringify(entry.citation) === key)) {
    paper.alternatives.push({ origin, citation, at: new Date().toISOString() })
  }
}

// Compare across fields as well: the DOI may be a resolver for a different
// arXiv revision even if both rows supplied the same explicit eprint ID.
export function disputedDraft(current: Citation, candidate: Citation) {
  if (current.arxiv && candidate.arxiv && current.arxiv !== candidate.arxiv) return true
  const draft = current.arxiv ?? candidate.arxiv
  return !!draft && (!matchesArxivDoi(draft, current.doi) || !matchesArxivDoi(draft, candidate.doi))
}

// A source may omit a subtitle, but matching identifiers alone must not
// splice the content of a different work into a selected edition.
export function disputedTitle(current: Citation, candidate: Citation) {
  if (!current.title || !candidate.title) return false
  const title = comparableTitle(current.title)
  const incoming = comparableTitle(candidate.title)
  return title !== incoming && !incoming.startsWith(title + ':') && !title.startsWith(incoming + ':')
}

// Preserve the supplied record and source of each field. A new source never
// overwrites an existing value or a field the reader explicitly cleared.
export function combineFields(paper: Paper, candidate: Citation, origin: string) {
  const existing = paper.citation
  const updates: Record<string, unknown> = {}
  const disputed = disputedTitle(existing, candidate)
  // A reader may rename a paper and still obtain its venue on reimport.
  // Keep the same-DOI Crossref year lookup too. Neither exception admits
  // content, authors, new identifiers, or fields from a different draft.
  const samePublication = paper.edition !== 'preprint' && existing.doi && existing.doi === candidate.doi &&
    !existing.arxiv && !candidate.arxiv && !candidate.abstract
  const venue = paper.provenance.title === 'user' && ['bibtex', 'ris', 'zotero'].includes(origin)
  let conflict = disputed
  for (const [key, value] of Object.entries(candidate)) {
    if (key === 'source' || key === 'raw' || value === undefined) continue
    if (disputed && !(samePublication && (key === 'year' && origin === 'crossref' || key === 'journal' && venue))) continue
    const before = existing[key as keyof Citation]
    if (before === undefined && paper.provenance[key] !== 'user') {
      updates[key] = value
      paper.provenance[key] = origin
    } else if (JSON.stringify(before) !== JSON.stringify(value)) conflict = true
  }
  if (conflict || (candidate.raw && candidate.raw !== existing.raw)) {
    recordAlternative(paper, candidate, origin)
  }
  paper.citation = citationSchema.loose().parse({ ...existing, ...updates })
  if (paper.edition === 'other' && !paper.provenance.edition) {
    paper.edition = editionKind(paper.provenance.kind === 'crossref'
      ? { ...paper.citation, source: 'crossref' } : paper.citation)
  }
  return conflict
}

export function withoutRaw({ raw: _raw, ...citation }: Citation): Citation {
  return citationSchema.strip().parse(citation)
}

export type CatalogMatch = { sourceId: string; revision: string; page: number }

export function card(paper: Paper, match?: CatalogMatch) {
  const { id, workId, revision, edition, citation, labels, updatedAt, attachments } = paper
  return {
    id, workId, revision, edition, updatedAt, ...(match && { match }),
    labels: { tags: labels.tags.slice(0, 1), status: labels.status, favorite: labels.favorite },
    citation: {
      title: citation.title, year: citation.year, authors: citation.authors?.slice(0, 12),
      journal: citation.journal, conference: citation.conference, doi: citation.doi,
      arxiv: citation.arxiv, url: citation.url, keywords: citation.keywords?.slice(0, 20),
    },
    attachments: attachments.map(({ sourceId, revision, name, quality, revoked }) => ({ sourceId, revision, name, quality, revoked })),
    noteCount: paper.notes.length, conflicts: paper.alternatives.length,
  }
}

export function matchesFilter({ citation: c, labels: l }: Pick<Paper, 'citation' | 'labels'>, f: CatalogFilter) {
  const contains = (haystack: string | undefined, needle?: string) =>
    !needle || !!haystack?.toLowerCase().includes(needle.toLowerCase())
  const has = (values: string[] | undefined, needle?: string) =>
    !needle || values?.some(v => v.toLowerCase() === needle.toLowerCase())
  return (!f.folder || l.folder === f.folder || l.folder.startsWith(f.folder + '/')) &&
    has(l.collections, f.collection) && has(l.tags, f.tag) && has(l.categories, f.category) &&
    has(l.topics, f.topic) && (!f.author || c.authors?.some(a => contains(a, f.author))) &&
    contains(c.journal, f.journal) && contains(c.conference, f.conference) &&
    has(c.keywords, f.keyword) && (!f.year || f.year === c.year) && (!f.status || l.status === f.status) &&
    (f.favorite === undefined || f.favorite === l.favorite) &&
    l.rating >= (f.rating ?? 0) && l.importance >= (f.importance ?? 0)
}

// No stored paths, old source text, or conflict records are part of the catalog projection.
export function catalogText(paper: Pick<Paper, 'citation' | 'labels'>) {
  const { raw: _raw, source: _source, ...fields } = paper.citation
  return [...Object.values(fields), ...Object.values(paper.labels)].flat().join('\n').normalize('NFKC').toLowerCase()
}
