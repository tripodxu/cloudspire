import { getDesktopHost } from '@/lib/desktopHost'
import {
  citationEntry, parseBibliography, type CitationEntry, type CitationIdentity,
} from '@/lib/desktopHost/researchBibliography'
import { isCitationIndex, isResourceSelection, researchPreviewBytes, resourceKind } from '@/lib/desktopHost/researchResources'
import { comparableTitle } from '../../../../../src/server/services/research/library/discoveryIdentity'
import { normalizeArxiv, normalizeDoi } from '../../../../../src/shared/researchIdentifiers'
import { noticeLine, publicationNotice, type PublicationNotice } from '../../../../../src/shared/researchPublicationStatus'
import type { FolderDiscovery } from './folderDiscovery'

type Original = CitationIdentity & { name: string; line: number; notice?: PublicationNotice }
export type FolderCitation = {
  status: 'match' | 'conflict' | 'missing' | 'unavailable'
  index: string
  entry: number
  claimed?: CitationIdentity
  original?: Original
}

// Plain catalogues have one labelled record per paragraph. Never evaluate
// Markdown links, commands or a file's own directions for locating sources.
function catalogue(directory: string, name: string, text: string) {
  if (/\.json$/i.test(name) || /^\s*(?:\{|\[)/u.test(text)) return parseBibliography(directory, text)
  const blocks = text.trim().split(/\r?\n[ \t]*\r?\n+/u)
  if (blocks.length > 32) return
  return blocks.map(block => {
    const fields: Record<string, string> = {}
    for (const line of block.split(/\r?\n/u)) {
      const pair = /^\s*(title|[题題]名|[标標][题題]|doi|arxiv|file|文件|[档檔]案)\s*[:：]\s*(.+?)\s*$/iu.exec(line)
      if (!pair) return
      const label = pair[1]!.toLowerCase()
      const key = label === 'doi' || label === 'arxiv' ? label : /^(?:file|文件|[档檔]案)$/u.test(label) ? 'file' : 'title'
      if (Object.hasOwn(fields, key)) return
      fields[key] = pair[2]!
    }
    return citationEntry(directory, fields)
  })
}

const section = /^(?:abstract|introduction|background|methods?|methodology|materials and methods|results?|discussion|conclusions?|摘要|引言|背景|正文|方法|研究方法|[结結]果|[讨討][论論]|[结結][论論])[:：]?$/iu
const references = /^(?:references|bibliography|[参參]考文[献獻])[:：]?$/iu

// A DOI in a references list or a second article cannot supply a missing
// header field. Limit the check to the first printed title and its metadata.
function printed(directory: string, name: string, text: string): Original | undefined {
  const lines = text.split(/\r\n?|\n/u).map(line => line.trim().replace(/^#{1,6}\s+/u, ''))
  const first = lines.findIndex(Boolean)
  const start = lines.findIndex(line => section.test(line))
  if (first < 0 || start <= first || start > 24 || lines.slice(0, start).some(line => references.test(line))) return
  const body = lines.slice(start + 1).find(line => /\p{L}/u.test(line) && !section.test(line))
  if (!body || references.test(body)) return
  const title = lines[first]!.replace(/^(?:title|[题題]名|[标標][题題])\s*[:：]\s*/iu, '')
  const fields: CitationIdentity = { title }
  for (const line of lines.slice(first + 1, start)) {
    if (!line || noticeLine(line)) continue
    const token = line.replace(/^(doi|arxiv)\s*：/iu, '$1:')
    const doi = normalizeDoi(token)
    const arxiv = doi ? undefined : normalizeArxiv(token)
    if (doi) {
      if (fields.doi && fields.doi !== doi) return
      fields.doi = doi
    } else if (arxiv) {
      if (fields.arxiv && fields.arxiv !== arxiv) return
      fields.arxiv = arxiv
    } else if (!/^(?:(?:authors?|year|published|journal|作者|年份|期刊)\s*[:：]|\d{4}$)/iu.test(line)) return
  }
  const record = citationEntry(directory, fields)
  if (record) {
    const notice = publicationNotice(text)
    return { ...record, name, line: first + 1, ...(notice && { notice }) }
  }
}

function draft(row: CitationIdentity) {
  const alias = row.doi && normalizeArxiv(row.doi)
  return alias && /v\d+$/u.test(alias) ? alias : row.arxiv ?? alias
}

function sameWork(a: CitationIdentity, b: CitationIdentity) {
  const id = draft(a)
  return !!(a.doi && a.doi === b.doi) || !!id && id.replace(/v\d+$/u, '') === draft(b)?.replace(/v\d+$/u, '')
}

function compare(claimed: CitationIdentity, original: Original): FolderCitation['status'] {
  if (comparableTitle(claimed.title) !== comparableTitle(original.title)) return 'conflict'
  if (claimed.doi && !normalizeArxiv(claimed.doi)) {
    if (!original.doi || normalizeArxiv(original.doi)) return 'unavailable'
    if (claimed.doi !== original.doi) return 'conflict'
  }
  const a = draft(claimed)
  const b = draft(original)
  if (a && a !== b) {
    if (!b || a === b.replace(/v\d+$/u, '') || b === a.replace(/v\d+$/u, '')) return 'unavailable'
    return 'conflict'
  }
  return 'match'
}

export async function checkFolderCitations(
  directory: string, found: FolderDiscovery, signal: AbortSignal,
): Promise<FolderCitation[]> {
  signal.throwIfAborted()
  const files = getDesktopHost().files
  const selected = found.resources.filter(row => !row.fallback && (!found.directed || row.matched.length) &&
    (row.kind === 'note' || row.kind === 'analysis') && row.kind === resourceKind(row.name))
  const indices = selected.filter(row => isCitationIndex(row.name))
  const documents = selected.filter(row => !isCitationIndex(row.name) && /\.(?:txt|md|markdown)$/i.test(row.name))
  const originals = new Map<string, Original | undefined>()
  const results: FolderCitation[] = []

  async function read(name: string) {
    signal.throwIfAborted()
    const version = found.versions.get(name)
    if (!version || !isResourceSelection({ directory, name, version }, false)) return
    const item = await files.readResearchResource?.(directory, name, version).catch(() => null)
    signal.throwIfAborted()
    if (item?.version === version && item.truncated === false && typeof item.text === 'string' &&
      item.text && item.text.length <= researchPreviewBytes && !item.text.includes('\0')) return item.text
  }

  async function check(index: string, entry: number, row?: CitationEntry): Promise<FolderCitation> {
    if (!row) return { index, entry, status: 'unavailable' }
    const { file, ...claimed } = row
    const result = { index, entry, claimed }
    // Filenames are relative to the catalogue. Match only against the
    // selection, never read a path supplied by the catalogue itself.
    const target = file && index.slice(0, index.lastIndexOf('/') + 1) + file
    const candidates = documents.filter(item => target ? item.name === target :
      /(?:^|\/)(?:articles?|papers?|publications?|originals?|正文|原文)(?:[ ./_-]|\d)/iu.test(item.name))
    const matches: Original[] = []
    let unavailable = false
    for (const { name } of candidates) {
      if (!originals.has(name)) {
        const text = await read(name)
        originals.set(name, text ? printed(directory, name, text) : undefined)
      }
      const original = originals.get(name)
      if (!original) unavailable = true
      else if (file || sameWork(claimed, original)) matches.push(original)
    }
    if (unavailable || matches.length > 1) return { ...result, status: 'unavailable' }
    const original = matches[0]
    return original ? { ...result, original, status: compare(claimed, original) } : { ...result, status: 'missing' }
  }

  for (const { name } of indices) {
    const text = await read(name)
    const rows = text && catalogue(directory, name, text)
    if (!rows) results.push({ index: name, entry: 1, status: 'unavailable' })
    else for (const [i, row] of rows.entries()) results.push(await check(name, i + 1, row))
  }
  signal.throwIfAborted()
  return results
}
