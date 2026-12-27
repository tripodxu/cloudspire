import { z } from 'zod/v4'
import type { Paper } from './model.js'
import { bibEntries, bibList, bibText, writeBibEntry } from './bibliographyBibtex.js'
import { readRis, readZotero, writeRis, writeZotero } from './bibliographyFormats.js'

export const CITATION_LIMIT = 1000
export const BIBLIOGRAPHY_BYTES = 8 * 1024 * 1024
export type CitationFormat = 'bibtex' | 'ris' | 'zotero'
export type ImportFormat = CitationFormat | 'identifier' | 'auto'

export class BibliographyError extends Error {
  constructor(readonly code: 'invalid' | 'too-large') {
    super(code)
  }
}

function paperUrl(value: string): URL | undefined {
  if (value.length > 4096 || !/^https?:\/\//iu.test(value) || /[\s\\\p{Cc}]/u.test(value)) return
  try {
    const url = new URL(value)
    if (!url.username && !url.password && url.hostname) return url
  } catch {
    return
  }
}

function decodedPath(url: URL) {
  try {
    return decodeURIComponent(url.pathname)
  } catch {
    return ''
  }
}

// Only infer identifiers from a resolver or a recognized publisher URL shape.
// Never fetch the supplied URL or treat arbitrary query/fragment text as a DOI.
export function normalizeDoi(value: string): string | undefined {
  if (value.length > 4096) return
  let id = value.trim().replace(/^doi\s*:\s*/iu, '')
  const url = paperUrl(id)
  if (url) {
    const path = decodedPath(url)
    if (/^(?:dx\.|www\.)?doi\.org$/iu.test(url.hostname)) id = path.slice(1)
    else if (url.hostname === 'journals.plos.org') id = url.searchParams.get('id') ?? ''
    else {
      id = path.match(/^\/(?:doi\/(?:(?:abs|full|pdf|epdf)\/)?|article\/|chapter\/)(10\..+)$/iu)?.[1] ?? ''
    }
  }
  // DOI Handbook: non-ASCII case variants may be distinct identifiers.
  if (id.length <= 512 && /^10\.\d{4,9}(?:\.\d+)*\/[^\s\\\p{Cc}\p{Cf}\p{Cs}]+$/u.test(id)) {
    return id.replace(/[A-Z]/gu, char => char.toLowerCase())
  }
}

export function normalizeArxiv(value: string): string | undefined {
  if (value.length > 4096) return
  let id = value.trim().replace(/^arxiv\s*:\s*/iu, '')
  const url = paperUrl(id)
  if (url && /^(?:(?:www|export)\.)?arxiv\.org$/iu.test(url.hostname)) {
    id = decodedPath(url).match(/^\/(?:abs|pdf|html)\/(.+?)\/?$/iu)?.[1]?.replace(/\.pdf$/iu, '') ?? ''
  } else {
    id = normalizeDoi(id)?.match(/^10\.48550\/arxiv\.(.+)$/iu)?.[1] ?? id
  }
  id = id.replace(/\[[a-z.-]+\]$/iu, '').trimEnd().toLowerCase()
  const modern = /^(\d{2}(?:0[1-9]|1[0-2]))\.(\d{4,5})(?:v[1-9]\d{0,5})?$/u.exec(id)
  if (modern && Number(modern[1]) >= 704 && Number(modern[2]) &&
      modern[2]!.length === (Number(modern[1]) < 1501 ? 4 : 5)) return id
  const old = /^([a-z][a-z-]{0,31})(?:\.([a-z]{2}))?\/(\d{2}(?:0[1-9]|1[0-2]))(\d{3})(v[1-9]\d{0,5})?$/u.exec(id)
  if (old && (Number(old[3]) >= 9107 || Number(old[3]) <= 703) && Number(old[4])) {
    return old[1] + (old[2] ? '.' + old[2].toUpperCase() : '') + '/' + old[3] + old[4] + (old[5] ?? '')
  }
}

const shortText = z.string().trim().min(1).max(4096)
const optionalText = shortText.optional()
export const citationSchema = z.strictObject({
  title: optionalText,
  authors: z.array(shortText).max(2000).optional(),
  year: z.int().min(1).max(9999).optional(),
  doi: shortText.refine(value => !!normalizeDoi(value)).transform(value => normalizeDoi(value)!).optional(),
  arxiv: shortText.refine(value => !!normalizeArxiv(value)).transform(value => normalizeArxiv(value)!).optional(),
  url: shortText.refine(value => !!paperUrl(value)).optional(),
  journal: optionalText, conference: optionalText, citeKey: optionalText,
  keywords: z.array(shortText).max(512).optional(),
  abstract: z.string().trim().min(1).max(65_536).optional(),
  kind: optionalText, volume: optionalText, issue: optionalText, pages: optionalText,
  publisher: optionalText, isbn: optionalText, issn: optionalText,
  source: z.enum(['identifier', 'bibtex', 'ris', 'zotero', 'crossref', 'arxiv']).optional(),
  // Preserve the original entry for backups and conflict review. Never interpolate
  // this into prompts, dereference its file fields or send it in citation exports.
  raw: z.string().max(262_144).optional(),
})
export type Citation = z.infer<typeof citationSchema>
export type BibliographyRow = { citation: Citation; edition?: Paper['edition'] }
export type BibliographyInput = Citation & { cloudspire?: unknown }

function* readBibtex(input: string): Generator<BibliographyInput> {
  for (const { fields, raw, kind, citeKey } of bibEntries(input)) {
    const field = (key: string) => bibText(fields.get(key) ?? '') || undefined
    const year = (field('year') ?? field('date'))?.match(/^\d{1,4}$|\b\d{4}\b/u)?.[0]
    const prefix = field('archiveprefix') ?? field('eprinttype')
    yield {
      kind: field('type')?.toLowerCase() === 'preprint' ? 'preprint' : kind,
      cloudspire: fields.get('cloudspire'), citeKey, raw, title: field('title'), year: year ? Number(year) : undefined,
      authors: bibList(fields.get('author') ?? '', 'and'),
      keywords: bibList(fields.get('keywords') ?? field('keyword') ?? '', 'punctuation'),
      doi: field('doi'), arxiv: field('arxiv') ?? (!prefix || /^arxiv$/iu.test(prefix) ? field('eprint') : undefined),
      url: field('url'), journal: field('journal') ?? field('journaltitle'),
      conference: field('booktitle') ?? field('eventtitle'), abstract: field('abstract'),
      volume: field('volume'), issue: field('number') ?? field('issue'), pages: field('pages'),
      publisher: field('publisher'), isbn: field('isbn'), issn: field('issn'),
    }
  }
}

function* identifiers(input: string): Generator<Citation> {
  for (const match of input.matchAll(/[^\r\n]+/gu)) {
    const raw = match[0].trim()
    if (!raw) continue
    yield { raw, doi: normalizeDoi(raw), arxiv: normalizeArxiv(raw), url: paperUrl(raw)?.href }
  }
}

const readers = { bibtex: readBibtex, ris: readRis, zotero: readZotero, identifier: identifiers }

// Normalize aliases without inventing missing data. A versioned arXiv link is
// more specific than an unversioned eprint field for the same preprint.
function identifierFields(input: Citation, explicitOnly = false) {
  const url = input.url && paperUrl(input.url) ? input.url : undefined
  const suppliedDoi = normalizeDoi(input.doi ?? '')
  const suppliedArxiv = normalizeArxiv(input.arxiv ?? '')
  if (explicitOnly) return { url, doi: suppliedDoi, arxiv: suppliedArxiv, preprint: undefined }
  const doi = suppliedDoi ?? normalizeDoi(url ?? '')
  const linked = normalizeArxiv(url ?? '') ?? normalizeArxiv(doi ?? '')
  const venueId = /^arxiv(?: preprint)?(?::|\s)/iu.test(input.journal ?? '')
    ? input.journal?.replace(/^arxiv preprint\s*/iu, '')
    : input.journal === 'CoRR' ? input.volume?.replace(/^abs\//u, '') : undefined
  const preprint = normalizeArxiv(venueId ?? '')
  const explicit = suppliedArxiv ?? preprint
  const arxiv = !explicit || linked?.replace(/v\d+$/u, '') === explicit ? linked : explicit
  return { url, doi, arxiv, preprint }
}

function normalize({ cloudspire, ...input }: BibliographyInput, source: Citation['source']): BibliographyRow {
  // Only a whole, versioned value in the reserved field can change inference.
  // Never treat the marker as field provenance, arbitrary metadata or a user edit.
  const match = typeof cloudspire === 'string' ? /^Cloudspire:v1:(published|preprint|other|auto)(:ids)?$/u.exec(cloudspire) : null
  const edition = match?.[1]
  const { url, doi, arxiv, preprint } = identifierFields(input, !!match?.[2])
  if (!input.title?.trim() && !doi && !arxiv && !url) throw new BibliographyError('invalid')
  const values = { ...input, source, doi, arxiv, url }
  if (preprint) {
    values.kind = 'preprint'
    delete values.journal
  }
  const parsed = citationSchema.safeParse(Object.fromEntries(Object.entries(values)
    .filter(([, v]) => v !== undefined && v !== '' && (!Array.isArray(v) || v.length > 0))))
  if (!parsed.success) throw new BibliographyError(parsed.error.issues.some(i => i.code === 'too_big') ? 'too-large' : 'invalid')
  return edition === 'published' || edition === 'preprint' || edition === 'other'
    ? { citation: parsed.data, edition } : { citation: parsed.data }
}

export function parseBibliography(input: string, format: ImportFormat = 'auto'): Citation[] {
  return parseBibliographyRows(input, format).map(row => row.citation)
}

export function parseBibliographyRows(input: string, format: ImportFormat = 'auto'): BibliographyRow[] {
  if (Buffer.byteLength(input) > BIBLIOGRAPHY_BYTES) throw new BibliographyError('too-large')
  const text = input.trim()
  if (format === 'auto') {
    if (/^[@%]/u.test(text)) format = 'bibtex'
    else if (/^TY\s+-/iu.test(text)) format = 'ris'
    else if (text.startsWith('[') || text.startsWith('{')) format = 'zotero'
    else format = 'identifier'
  }
  if (!Object.hasOwn(readers, format)) throw new BibliographyError('invalid')
  const records: BibliographyRow[] = []
  try {
    for (const citation of readers[format](text)) {
      if (records.length >= CITATION_LIMIT) throw new BibliographyError('too-large')
      records.push(normalize(citation, format))
    }
  } catch (error) {
    if (error instanceof BibliographyError) throw error
    throw new BibliographyError(error instanceof RangeError ? 'too-large' : 'invalid')
  }
  if (!records.length) throw new BibliographyError('invalid')
  return records
}

// A PDF without a citation is a valid library item. A standard bibliography
// needs a title or identifier to be readable again. Keep omitted IDs separate
// from citation text. Only the desktop owner may request original filenames.
export function exportSelection(papers: readonly Paper[], format: CitationFormat) {
  const selected = new Map(papers.map(paper => [paper.id, paper]))
  const included: Paper[] = []
  const omitted: string[] = []
  for (const paper of selected.values()) {
    const { title, doi, arxiv, url } = paper.citation
    if (title || doi || arxiv || url) included.push(paper)
    else omitted.push(paper.id)
  }
  return { text: included.length ? exportPaperBibliography(included, format) : '', count: included.length, omitted }
}

type ExportPaper = Pick<Paper, 'citation' | 'edition' | 'provenance'>
type ExportRow = { citation: Citation; marker?: string }

function fromBibliography(source?: string) {
  return source === 'bibtex' || source === 'ris' || source === 'zotero'
}

/** Apply the reader's edition choice only to the exchange copy. Preserve the
 * source record, creator parts, identifiers and any more specific publication type. */
function exchangeRow({ citation, edition, provenance }: ExportPaper): ExportRow {
  const selected = provenance.edition === 'user' || fromBibliography(provenance.edition)
  // Imports can fill individual fields on an existing record without changing its primary source.
  const retainIds = provenance.doi === 'user' || provenance.arxiv === 'user' ||
    [citation.source, provenance.url, provenance.doi, provenance.arxiv].some(fromBibliography)
  if (!selected && !retainIds) return { citation }
  const { kind } = citation
  if (selected) {
    if (edition === 'preprint') citation = { ...citation, kind: 'preprint' }
    else if (edition === 'published' && (!kind || ['preprint', 'unpublished', 'misc'].includes(kind))) {
      citation = { ...citation, kind: citation.conference ? 'inproceedings' : 'article' }
    } else if (edition === 'other' && kind && ['preprint', 'article', 'inproceedings'].includes(kind)) {
      citation = { ...citation, kind: 'misc' }
    }
  }
  // The standard fields already express preprints and unambiguous publications.
  // An explicit "other" must remain distinct from a merely unknown edition.
  const inferred = identifierFields(citation)
  const exact = retainIds && (inferred.arxiv !== citation.arxiv || inferred.doi !== citation.doi)
  const arxiv = exact ? citation.arxiv : inferred.arxiv
  const ambiguous = !!inferred.preprint || !citation.journal && !citation.conference && (citation.kind !== 'article' || !!arxiv)
  const hint = selected && (edition === 'other' || edition === 'published' && ambiguous) ? edition : undefined
  const marker = hint || exact ? 'Cloudspire:v1:' + (hint ?? 'auto') + (exact ? ':ids' : '') : undefined
  return { citation, marker }
}

export function exportPaperBibliography(papers: readonly ExportPaper[], format: CitationFormat): string {
  return writeRows(papers, format, exchangeRow)
}

/** Standard exchange formats carry bibliographic fields only. Back up the library
 * to retain arbitrary source extensions, notes, files and evidence links. */
export function exportBibliography(records: readonly Citation[], format: CitationFormat): string {
  return writeRows(records, format, citation => ({ citation }))
}

function writeRows<T>(records: readonly T[], format: CitationFormat, project: (record: T) => ExportRow) {
  if (records.length > CITATION_LIMIT) throw new BibliographyError('too-large')
  if (!['ris', 'bibtex', 'zotero'].includes(format)) throw new BibliographyError('invalid')
  const keys = new Map<string, number>()
  const lines = []
  let bytes = 0
  for (const [i, record] of records.entries()) {
    const { citation: item, marker } = project(record)
    const base = item.citeKey?.replace(/[^\p{L}\p{M}\p{N}.:+_-]/gu, '_') || 'paper' + (i + 1)
    let key = base
    let n = keys.get(base) ?? 2
    while (keys.has(key)) key = base + '-' + n++
    keys.set(key, 2)
    keys.set(base, n)
    const line = format === 'bibtex' ? writeBibEntry(item, key, marker)
      : format === 'ris' ? writeRis(item, key, marker) : JSON.stringify(writeZotero(item, key, marker))
    bytes += Buffer.byteLength(line) + 2
    if (bytes > BIBLIOGRAPHY_BYTES) throw new BibliographyError('too-large')
    lines.push(line)
  }
  return format === 'zotero' ? '[' + lines.join(',\n') + ']' : lines.join('\n\n')
}
