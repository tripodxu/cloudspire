import { normalizeArxiv, normalizeDoi } from '../../../../src/shared/researchIdentifiers'
import { matchesArxivDoi } from '../../../../src/server/services/research/library/discoveryIdentity'
import { isCitationIndex, readableResourceName, resourceHint } from './researchResources'

export type CitationIdentity = { title: string; doi?: string; arxiv?: string }
export type CitationEntry = CitationIdentity & { file?: string }

export function citationEntry(directory: string, input: unknown): CitationEntry | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
    Object.keys(input).some(key => !['title', 'doi', 'arxiv', 'file'].includes(key))) return
  const row = input as Partial<CitationEntry>
  const title = resourceHint(row.title, 320)
  if (!title || !/\p{L}/u.test(title)) return
  const doi = typeof row.doi === 'string' && normalizeDoi(row.doi)
  const arxiv = typeof row.arxiv === 'string' && normalizeArxiv(row.arxiv)
  if ((!doi && !arxiv) || (row.doi !== undefined && !doi) || (row.arxiv !== undefined && !arxiv) ||
    (doi && doi.startsWith('10.48550/arxiv.') && !normalizeArxiv(doi)) ||
    (arxiv && doi && !matchesArxivDoi(arxiv, doi))) return
  const file = row.file
  if (file !== undefined && (typeof file !== 'string' || !/\.(?:txt|md|markdown)$/iu.test(file) ||
    isCitationIndex(file) || !readableResourceName(directory, file))) return
  return { title, ...(doi && { doi }), ...(arxiv && { arxiv }), ...(file && { file }) }
}

// The host returns a fresh projection, never arbitrary JSON. All accepted
// keys and values are strings, so a second spelling of a key (even escaped)
// would leave more string tokens than the parsed flat records can explain.
export function parseBibliography(directory: string, text: string): CitationEntry[] | undefined {
  let raw: unknown
  try { raw = JSON.parse(text) } catch { return }
  const rows = Array.isArray(raw) ? raw : [raw]
  if (!rows.length || rows.length > 32) return
  const entries: CitationEntry[] = []
  let fields = 0
  for (const row of rows) {
    const entry = citationEntry(directory, row)
    if (!entry) return
    fields += Object.keys(row).length
    entries.push(entry)
  }
  if (text.match(/"(?:[^"\\]|\\.)*"/gu)?.length !== fields * 2) return
  return entries
}
