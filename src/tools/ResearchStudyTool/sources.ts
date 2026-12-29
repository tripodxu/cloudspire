import { createHash } from 'node:crypto'
import { z } from 'zod/v4'
import { normalizeDoi } from '../../shared/researchIdentifiers.js'
import { fingerprint } from '../../services/research/context/history.js'
import type { StudyReceipt } from './receipts.js'

export const receiptId = z.string().regex(/^[a-f0-9]{24}$/)
const paper = z.strictObject({
  title: z.string().trim().min(4).max(512),
  doi: z.string().trim().max(512).optional(),
  author: z.string().trim().min(2).max(200).optional(),
  year: z.int().min(1000).max(9999).optional(),
}).describe('Exact title plus DOI or author and year from the same original document header. Omit guesses.')
export const evidenceLink = z.strictObject({
  id: receiptId,
  quote: z.string().trim().min(6).max(640).optional().describe('Unique verbatim passage or execution output'),
  metric: z.string().regex(/^[a-zA-Z]\w*(?:\.[a-zA-Z]\w*){0,4}$/).max(96).optional()
    .describe('For an analyze receipt, use an exact numeric path instead of quote, e.g. paired.rmse or aggregate.paired.mae'),
  paper: paper.optional(),
})
export type EvidenceLink = z.infer<typeof evidenceLink>
export type StudySource = Omit<StudyReceipt, 'kind'> & {
  kind: StudyReceipt['kind'] | 'calculation'
  parentDigest?: string
  objective?: string
  sourceHash?: string
}
export type StudySources = Map<string, StudySource>

// Any connector can supply an intact document. A matching checksum only
// binds the response bytes. It is NOT independent publisher authentication.
const document = z.object({
  name: z.string().trim().min(1).max(1024), offset: z.literal(0), next: z.null(),
  text: z.string().min(1), sha256: z.string().regex(/^[a-f0-9]{64}$/),
})

function source(row: StudyReceipt): StudySource {
  // WebFetch often applies an LLM to markup. The output may help find a paper
  // but a quotation must come from readable original text.
  if (row.tool === 'WebFetch') return { ...row, kind: 'discovery' }
  if (row.tool === 'Read' && row.complete && !row.generated && row.state === 'ok') {
    return { ...row, sourceHash: createHash('sha256').update(row.text).digest('hex').slice(0, 12) }
  }
  if (row.state !== 'ok' || row.kind !== 'other' || !row.tool.startsWith('mcp__')) return row
  try {
    const parsed = document.safeParse(JSON.parse(row.text))
    if (parsed.success) {
      const { text, name, sha256 } = parsed.data
      if (createHash('sha256').update(text).digest('hex') === sha256) {
        return { ...row, text, kind: 'read', complete: true, digest: fingerprint(text),
          sourceHash: sha256.slice(0, 12), artifact: fingerprint(['document', name]) }
      }
    }
  } catch { /* Most tool results are not source documents. */ }
  return row
}

export function studySources(rows: StudyReceipt[]): StudySources {
  return new Map(rows.map(row => [row.id, source(row)]))
}

export function usable(source: StudySource | undefined) {
  return !!source && source.state === 'ok' && !source.generated &&
    (source.kind === 'read' || source.kind === 'command' || source.kind === 'calculation')
}

const bibliography = /^[\t #]*(?:references|bibliography|literature cited|参考文献|引用文献)\s*[:：]?\s*$/im
const heading = /^[\t #]*(?:\d+(?:\.\d+)*[.)]?\s+)?(abstract|summary|摘要|introduction|methods|results|discussion|conclusions?|引言|方法|结果|结论)(?=[\s:：.]|$)/gim
const compact = (value: string) => value.replace(/\s+/gu, ' ').trim()

function hasField(header: string, value: string) {
  const start = header.indexOf(value)
  return start >= 0 && !/[\p{L}\p{N}]/u.test(header[start - 1] ?? '') &&
    !/[\p{L}\p{N}]/u.test(header[start + value.length] ?? '')
}

function hasTitle(header: string, title: string) {
  const lines = header.trim().split(/\r?\n/).map(compact)
  // A soft line break inside a title is not a second, shorter title.
  return lines.some((line, i) => {
    const marked = /^#{1,6}\s+/.test(line)
    const prev = lines[i - 1] ?? ''
    if (!line || (!marked && prev && !/^(?:journal|proceedings|volume|vol\.|doi:|https?:\/\/doi\.org\/)/i.test(prev))) return false
    let joined = ''
    for (const current of lines.slice(i, i + 8)) {
      if (!current) break
      joined = joined ? joined + ' ' + current : current.replace(/^#{1,6}\s+/, '')
      if (joined === title) return true
      if (!title.startsWith(joined + ' ')) break
    }
    return false
  })
}

function locatePaper(input: NonNullable<EvidenceLink['paper']>, text: string, start: number): 'body' | 'abstract' | false {
  const preamble = text.slice(0, Math.min(3600, start))
  const marker = preamble.matchAll(heading).next().value
  if (!marker) return false
  const header = preamble.slice(0, marker.index)
  const title = compact(input.title)
  if (bibliography.test(text.slice(0, start)) || !hasTitle(header, title)) return false
  const fields = compact(header)
  if ((input.year && !hasField(fields, String(input.year))) ||
      (input.author && !hasField(fields, compact(input.author)))) return false
  const section = Array.from(text.slice(0, start).matchAll(heading)).at(-1)![1]!
  const location = /^(?:abstract|summary|摘要)$/i.test(section) ? 'abstract' : 'body'
  if (input.doi === undefined) return input.year && input.author ? location : false
  const doi = normalizeDoi(input.doi)
  const identifiers = fields.matchAll(/(?<![\w.])10\.\d{4,9}(?:\.\d+)*\/[^\s<>"，。]+/gu)
  return !!doi && Array.from(identifiers).some(([id]) => normalizeDoi(id.replace(/[.,;]+$/, '')) === doi) ? location : false
}

// Never accept a fragment of a signed quantity, decimal or exponent.
function clipped(text: string, start: number, end: number) {
  const around = text.slice(Math.max(0, start - 48), end + 48)
  const a = Math.min(48, start), b = a + end - start
  for (const match of around.matchAll(/[+−-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g)) {
    const finish = match.index + match[0].length
    if ((match.index < a && finish > a) || (match.index < b && finish > b)) return true
  }
  return false
}

export function samePaper(a: EvidenceLink, b: EvidenceLink) {
  if (!a.paper || !b.paper) return false
  const id = a.paper.doi && normalizeDoi(a.paper.doi)
  return (id && b.paper.doi && id === normalizeDoi(b.paper.doi)) ||
    compact(a.paper.title).toLowerCase() === compact(b.paper.title).toLowerCase()
}

type Passage = {
  id: string, start?: number, end?: number, metric?: string, value?: number,
  paper?: 'located', section?: 'body' | 'abstract',
}
type LinkResult = (Passage & { error?: never }) | { error: string, code: 'source' | 'quote' | 'identity' }

function metricValue(item: StudySource, metric: string) {
  let result: unknown = JSON.parse(item.text)
  for (const key of metric.split('.')) {
    if (!result || typeof result !== 'object' || !Object.hasOwn(result, key)) return
    result = (result as Record<string, unknown>)[key]
  }
  if (typeof result === 'number' && Number.isFinite(result)) return result
}

export function auditLink(link: EvidenceLink, sources: StudySources): LinkResult {
  const item = sources.get(link.id)
  if (!item || !usable(item)) return { code: 'source', error: 'Read original text or run the check successfully, then inspect its receipt.' }
  if (link.metric && !link.quote && !link.paper && item.kind === 'calculation') {
    const value = metricValue(item, link.metric)
    if (value !== undefined) return { id: item.id, metric: link.metric, value }
  }
  if (!link.quote || link.metric) return { code: 'quote', error: 'Use one exact passage or one finite numeric path from the calculated statistics.' }
  const start = item.text.indexOf(link.quote)
  if (start < 0 || item.text.indexOf(link.quote, start + 1) !== -1 || !/[\p{L}\p{N}]/u.test(link.quote)) {
    return { code: 'quote', error: 'Choose a unique exact passage from the stated receipt. Do not paraphrase or quote a search snippet.' }
  }
  if (clipped(item.text, start, start + link.quote.length) ||
      (item.kind === 'calculation' && !/"\w+":-?\d/u.test(link.quote))) {
    return { code: 'quote', error: 'Quote the full signed value with its metric, including precision and exponent.' }
  }
  const section = link.paper && item.kind === 'read' && item.complete && locatePaper(link.paper, item.text, start)
  if (link.paper && !section) {
    return { code: 'identity', error: 'Recover matching title and identifier from the original header and a passage outside the bibliography, or omit the paper.' }
  }
  return { id: item.id, start, end: start + link.quote.length, ...(section && { paper: 'located' as const, section }) }
}
