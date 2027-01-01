import { createHash } from 'node:crypto'
import { z } from 'zod/v4'
import { normalizeArxiv, normalizeDoi } from '../../shared/researchIdentifiers.js'
import { mcpInfoFromString } from '../../services/mcp/mcpStringUtils.js'
import { fingerprint } from '../../services/research/context/history.js'
import { type StudyReceipt, verifiedReadBack } from './receipts.js'
import { fullAuthorNames, printedAuthors } from './authors.js'
import { knownInstant } from './timeAxis.js'

export const receiptId = z.string().regex(/^[a-f0-9]{24}$/)
export const forecastSources = z.strictObject({ estimate: receiptId, baseline: receiptId })
  .describe('For three separate original tables, supply the two forecast read IDs. source is the observation read. Use spatial keys, one valid window and explicit units and clocks.')

// Used by review projection before the calculation has been reconstructed.
export function calculationReads(input: { source?: string, forecastSources?: unknown }) {
  if (!input.source) return []
  if (input.forecastSources === undefined) return [input.source]
  const result = forecastSources.safeParse(input.forecastSources)
  return result.success ? [input.source, result.data.estimate, result.data.baseline] : []
}

const paper = z.strictObject({
  title: z.string().trim().min(4).max(512),
  doi: z.string().trim().min(1).max(512).optional(),
  arxiv: z.string().trim().min(1).max(128).optional().describe('Exact arXiv ID including the printed version, e.g. 2409.13740v2'),
  author: z.string().trim().min(2).max(200).optional(),
  year: z.int().min(1000).max(9999).optional(),
}).describe('Exact title plus DOI, arXiv ID or author and year from the same original document header. Omit guesses.')
const quoteLength = 'Use a unique verbatim passage of 6 to 640 characters after trimming.'
const quoteText = z.string().trim().min(6, quoteLength).max(640, quoteLength)
const scopeQuote = quoteText.optional().describe('If the paper defines the population, interval or statistic elsewhere, copy that separate body passage verbatim from the same read.')
export const evidenceLink = z.strictObject({
  id: receiptId,
  quote: quoteText.optional().describe('Unique verbatim passage or execution output'),
  scopeQuote,
  definition: z.strictObject({
    // JSON Schema has no JS /u flag. Keep Unicode identifier matching
    // local rather than sending a nonportable pattern to a model endpoint.
    label: z.string().min(1).max(80).refine(value => /^[\p{L}_][\p{L}\p{M}\p{N}_]*$/u.test(value)),
    code: quoteText,
  }).optional().describe('With a linked command quote, locate the output label in one line and in a unique code excerpt from the same program. This locates text only.'),
  metric: z.string().regex(/^[a-zA-Z]\w*(?:\.[a-zA-Z]\w*){0,4}$/).max(96).optional()
    .describe('For an analyze receipt, use an exact numeric path instead of quote, e.g. paired.rmse or aggregate.paired.mae'),
  value: z.number().optional().describe('Optional exact value asserted for metric. Omit for quotations or rounded estimates. Use the returned full-precision value when reporting.'),
  observation: z.strictObject({
    column: z.string().min(1).max(128), utc: z.string().min(1).max(32), value: z.number(),
  }).optional().describe('For an observed series.at point use the exact value column, ISO instant with offset and measured number instead of metric or quote.'),
  paper: paper.optional(),
})
export const paperFinding = z.strictObject({
  id: receiptId, quote: quoteText, paper, scopeQuote,
  relation: z.enum(['supports', 'contradicts', 'background', 'incomparable']),
  cohort: z.string().regex(/^[a-zA-Z0-9_-]{1,24}$/).optional()
    .describe('Use the same short ID for papers known to reuse a sample or dataset. Omit when unknown.'),
})
export type EvidenceLink = z.infer<typeof evidenceLink>
export type StudySource = Omit<StudyReceipt, 'kind'> & {
  kind: StudyReceipt['kind'] | 'calculation'
  superseded?: boolean
  /** Replay only. Index of the first receipt that retired this read. */
  supersededAt?: number
  parentDigest?: string
  /** Original read IDs in reference, estimate, baseline order. Never infer by filename. */
  tableInputs?: readonly string[]
  matchedRows?: readonly number[]
  /** Extra originals used in a replayed comparison. Never command-line arguments or paths. */
  forecasts?: Pick<StudyReceipt, 'digest' | 'fileKey' | 'artifact'>[]
  observedColumn?: string
  scope?: 'diagnostic'
  programRead?: string
  argumentDigests?: string[]
  objective?: string
  sourceHash?: string
}
export type StudySources = Map<string, StudySource>

export function originalTables(row: StudySource) {
  const first = { digest: row.parentDigest ?? row.digest, fileKey: row.fileKey, artifact: row.artifact }
  return [first, ...row.forecasts ?? []]
}

export function shareTable(a: StudySource, b: StudySource) {
  return originalTables(a).some(x => originalTables(b).some(y =>
    x.digest === y.digest || (x.fileKey && x.fileKey === y.fileKey) || (x.artifact && x.artifact === y.artifact)))
}

// Any connector can supply an intact document. A matching checksum only
// binds the response bytes. It is NOT independent publisher authentication.
const document = z.object({
  name: z.string().min(1).max(1024).refine(name => !!name.trim() && name.isWellFormed()),
  offset: z.int().nonnegative(), next: z.int().positive().nullable(),
  text: z.string().min(1).refine(text => text.isWellFormed()), sha256: z.string().regex(/^[a-f0-9]{64}$/),
})

type Pages = {
  tool: string, sha256: string, index: number, next: number, bytes: number, parts: string[]
}

// Legacy envelopes have no kind. Preserve article/document types while
// excluding explicitly derived material, even if it also includes "text".
function contextual(data: Record<string, unknown>) {
  const excluded = /^(context|review|history|output|draft|generated|truncated)$/i
  return [data.kind, data.type, data.role, data.origin].some(label =>
    typeof label === 'string' && excluded.test(label.trim())) ||
    Object.keys(data).some(key => (data[key] === true && excluded.test(key.replace(/^is(?=[A-Z])/, ''))) ||
      /^(context|review|output|draft|generated)Text$/i.test(key)) || data.truncatedByBytes === true
}

function source(row: StudyReceipt, pending: Map<string, Pages>, revisions: Map<string, string>): StudySource {
  // WebFetch often applies an LLM to markup. The output may help find a paper
  // but a quotation must come from readable original text.
  if (row.tool === 'WebFetch') return { ...row, kind: 'discovery' }
  if (row.tool === 'Read' && row.complete && !row.generated && row.state === 'ok') {
    return { ...row, sourceHash: createHash('sha256').update(row.text).digest('hex').slice(0, 12) }
  }
  if (row.kind !== 'other' || !row.tool.startsWith('mcp__')) return row
  // Revisions belong to a document on one connector. Pages still have
  // to come from the exact same tool, and identical bytes share a digest.
  const connector = mcpInfoFromString(row.tool)?.serverName ?? row.tool
  const documentKey = (name: string) => fingerprint(['document', connector, name])
  let data: Record<string, unknown> | undefined
  try { data = JSON.parse(row.text) } catch { /* Failed or elided pages may have no envelope. */ }
  const parsed = data && row.state === 'ok' && !row.generated && document.safeParse(data)
  if (!parsed || !parsed.success || !data || contextual(data)) {
    // With no reliable name, a failed read may have interrupted any chain
    // on this connector. Never bridge a missing page with a later retry.
    if (typeof data?.name === 'string') pending.delete(documentKey(data.name))
    else for (const [name, pages] of pending) if (pages.tool === row.tool) pending.delete(name)
    return row
  }
  const { name, sha256, offset, next, text: part } = parsed.data
  const artifact = documentKey(name)
  const prior = pending.get(artifact)
  pending.delete(artifact)
  if (next !== null && next !== offset + part.length) return row
  if (offset === 0) {
    if (next !== null && prior?.sha256 === sha256) return row
  } else if (!prior || prior.tool !== row.tool || prior.sha256 !== sha256 ||
      prior.next !== offset || prior.index >= row.started) return row

  // Cursors are UTF-16 positions, while the bounded assembly and its
  // checksum use UTF-8. Never size a buffer from a connector-supplied offset.
  const pages = offset === 0 ? undefined : prior
  const bytes = (pages?.bytes ?? 0) + Buffer.byteLength(part)
  if ((pages || next !== null) && bytes > 128 * 1024) return row
  const parts = pages?.parts ?? []
  parts.push(part)
  if (next !== null) {
    pending.set(artifact, { tool: row.tool, sha256, index: row.index, next, bytes, parts })
    const previous = revisions.get(artifact)
    revisions.set(artifact, sha256)
    return previous && previous !== sha256 ? { ...row, artifact, versionChanged: true } : row
  }
  const text = parts.join('')
  if (createHash('sha256').update(text).digest('hex') !== sha256) return row
  revisions.set(artifact, sha256)
  return { ...row, text, kind: 'read', complete: true, digest: fingerprint(text),
    sourceHash: sha256.slice(0, 12), artifact }
}

function commandKey(row: Pick<StudyReceipt, 'program' | 'requestDigest'>) {
  return row.program + ':' + row.requestDigest
}

export function studySources(rows: StudyReceipt[]): StudySources {
  const pending = new Map<string, Pages>()
  const revisions = new Map<string, string>()
  const items = rows.map(row => source(row, pending, revisions))
  // Walk the completed reads backwards. Once the bytes change, even an
  // eventual return to the first version needs a fresh analysis.
  const versions = new Map<string, { read?: StudySource, supersededAt?: number }>()
  const changed = new Map<string, number>()
  const unverified = new Map<string, number>()
  const completed = new Map<symbol, number>()
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!
    // Walk backwards so a complete TaskOutput resolves the pending launch
    // and earlier polls of that job. Keep its first observed success.
    if (item.kind === 'command' && item.program) {
      if (item.state === 'ok' && item.programOutput) {
        if (item.launchKey) completed.set(item.launchKey, item.index)
      } else if (item.state !== 'pending' || !item.launchKey || !completed.has(item.launchKey)) {
        const key = commandKey(item)
        unverified.set(key, Math.max(item.started, unverified.get(key) ?? -1))
      }
    }
    if (!item.artifact || item.state === 'failed') continue
    const revision = item.revisionKey ?? item.artifact
    const file = item.revisionKey ?? item.fileKey
    if (file && (item.kind === 'write' || item.versionChanged) && !changed.has(file)) {
      changed.set(file, item.index)
    }
    if (item.kind === 'write' || (item.kind === 'other' && item.versionChanged)) {
      versions.set(revision, { supersededAt: item.index })
    }
    if (item.kind !== 'read') continue
    // Repeats share the same expiry. A different digest places the boundary
    // at the nearest later complete read, even if it too was later retired.
    const next = versions.get(revision)
    const supersededAt = item.complete && next?.read && next.read.digest !== item.digest
      ? next.read.index : next?.supersededAt
    if (supersededAt !== undefined) items[i] = { ...item, superseded: true, supersededAt }
    // A conflicting fragment retires only earlier reads.
    if (item.versionChanged) versions.set(revision, { supersededAt: item.index })
    else if (item.complete && item.state === 'ok') versions.set(revision, { read: item, supersededAt })
  }
  // Link a command to an earlier complete Read of the exact program that
  // was invoked. A changed file invalidates its older results. A generated
  // file must also match the acknowledged Write in this turn.
  const scripts = new Map<string, StudyReceipt>()
  const originals = new Map<string, StudyReceipt>()
  const writes = new Map<string, StudyReceipt>()
  for (const [i, row] of rows.entries()) {
    if (row.tool === 'Write') writes.set(row.id, row)
    if (row.tool === 'Read' && row.artifact && row.complete && row.state === 'ok' && !items[i]?.superseded) {
      const write = row.writtenBy && writes.get(row.writtenBy)
      if (!row.generated || (write && verifiedReadBack(write, row))) scripts.set(row.artifact, row)
      if (!row.generated && row.fileKey) originals.set(row.fileKey, row)
    }
    if (row.kind !== 'command' || row.state !== 'ok' || !row.program || !row.programOutput) continue
    // Re-reading code or polling again cannot revive a result already
    // observed before a failed or unfinished repeat of the same command.
    // An overlapping job that only completed later is a separate result.
    const key = commandKey(row)
    const first = (row.launchKey && completed.get(row.launchKey)) ?? row.index
    if (first < (unverified.get(key) ?? -1)) {
      items[i] = { ...row, superseded: true }
      continue
    }
    const read = scripts.get(row.program)
    // An observed change to a named file retires a run. Arguments alone
    // do not certify which data a program used internally.
    if (row.argumentFiles?.some(key => (changed.get(key) ?? -1) > row.started)) {
      items[i] = { ...row, superseded: true }
      continue
    }
    if (read && row.started > read.index) {
      const argumentDigests = row.argumentFiles?.flatMap(key => {
        const original = originals.get(key)
        return original && original.index < row.started ? [original.digest] : []
      })
      items[i] = { ...row, programRead: read.id, parentDigest: read.digest, argumentDigests }
    }
  }
  return new Map(items.map(row => [row.id, row]))
}

export function usableForCheck(source: StudySource) {
  return usable(source) && (source.kind !== 'command' || !!source.programRead)
}

export function usable(source: StudySource | undefined) {
  return !!source && source.state === 'ok' && !source.generated && !source.superseded &&
    (source.kind === 'read' || source.kind === 'command' || source.kind === 'calculation')
}

const bibliography = /^[\t >#]*(?:(?:(?:\d+(?:\.\d+)*|[IVXLCDM]+|[一二三四五六七八九十]+)[.)、．]?|[(（]\d+[)）])[\t ]*)?(?:references(?:\s+(?:and|&)\s+notes)?|notes\s+(?:and|&)\s+references|bibliography|literature\s+cited|[参參]\s*考\s*文\s*[献獻]|引用文献|참고문헌)[\t #]*(?:[:：]|$)/imu
const heading = /^[\t >]*(?:(#{1,6})[\t ]*)?(?:(\d+(?:\.\d+)*[.)、．]?|[一二三四五六七八九十]+、)[\t ]*)?(abstract|summary|摘[\t ]*要|introduction|methods|results|discussion|conclusions?|引言|方法|[结結]果|[结結][论論])(?=[\s:：.。]|$)/gimu
const abstract = /^(?:abstract|summary|摘[\t ]*要)$/iu

// Structured abstracts can have their own Methods, Results and Conclusions
// labels. Only an unambiguous main heading ends the abstract for citation.
function startsBody(text: string, summary: RegExpExecArray, candidate: RegExpExecArray) {
  const after = candidate.index + candidate[0].length
  const newline = text.indexOf('\n', after)
  const tail = text.slice(after, newline < 0 ? text.length : newline)
  if (!/^[\t #.\r。]*$/u.test(tail)) return false
  if (candidate[2]) return true
  const depth = candidate[1]?.length
  if (depth && summary[1]) return depth <= summary[1].length
  if (!/^(?:introduction|引言)$/iu.test(candidate[3]!)) return false
  // An Introduction label immediately after Abstract is itself a subheading.
  return /[\p{L}\p{N}]/u.test(text.slice(summary.index + summary[0].length, candidate.index))
}
const compact = (value: string) => value.replace(/\s+/gu, ' ').trim()
const identifier = /(?<![\w.])(?:https?:\/\/(?:dx\.|www\.)?doi\.org\/)?10\.\d{4,9}(?:\.\d+)*(?:\/|%2f)[^\s<>"，。；]+/giu
const doiLine = /^(?:(?:article\s+)?doi\s*[:：]?\s*)?$/iu

// All DOI mentions in a front matter block must resolve to a single
// identity. A linked dataset alone cannot establish an article's DOI.
function headerDoi(lines: string[], standaloneOnly = false) {
  const ids = new Set<string>()
  let own: string | undefined
  let printed: string | undefined
  for (const [index, line] of lines.entries()) {
    if (!line.includes('10.')) continue
    for (const token of line.matchAll(identifier)) {
      const id = normalizeDoi(token[0].replace(/[.,;]+$/u, ''))
      if (!id) continue
      const prefix = line.slice(0, token.index).trim()
      const parts = prefix.split('|')
      const label = parts.pop()!.trim()
      const preceding = parts.at(-1)?.trim() || lines[index - 1] || ''
      const primary = doiLine.test(label) &&
        !/(?:\bdata(?:set)?|\bdata availability|\bsoftware|\bcode|\bsupplement(?:ary material)?|数据|附件)\s*[:：]?\s*$/iu.test(preceding)
      if (standaloneOnly && (!primary || /\p{L}/u.test(line.slice(token.index + token[0].length)))) continue
      ids.add(id)
      if (primary) own = id
      // Only infer an omitted DOI from an explicitly marked standalone line.
      const explicit = prefix ? doiLine.test(prefix) : /^https?:\/\//iu.test(token[0])
      if (primary && explicit && !line.slice(token.index + token[0].length).trim()) printed = id
    }
  }
  return { own, printed, ambiguous: ids.size > 1 }
}

// arXiv PDF stamps often precede the title, with a subject class and date.
// An inline citation or an arbitrary URL containing an ID cannot be a stamp.
const stamp = /^((?:arxiv\s*:\s*|https?:\/\/(?:www\.)?arxiv\.org\/(?:abs|pdf|html)\/)\S+)(?:\s+\[[a-z.-]+\])?(?:\s+\d{1,2}\s+[a-z]{3,9}\s+\d{4})?$/iu
function headerArxiv(lines: string[]) {
  const ids = new Set<string>()
  for (const line of lines) {
    const token = stamp.exec(line)?.[1]
    if (!token || /[?#]/u.test(token)) continue
    const id = normalizeArxiv(token)
    if (id) ids.add(id)
  }
  return { own: ids.values().next().value, ambiguous: ids.size > 1 }
}

function hasField(line: string, value: string) {
  const start = line.indexOf(value)
  return start >= 0 && !/[\p{L}\p{N}]/u.test(line[start - 1] ?? '') &&
    !/[\p{L}\p{N}]/u.test(line[start + value.length] ?? '')
}

function afterMasthead(line: string) {
  return /^(?:journal\b|proceedings\b|volume\b|vol\.)/iu.test(line) || !!headerDoi([line], true).own || !!headerArxiv([line]).own
}

function initialledNames(byline: string) {
  if (byline.length > 512) return
  const names = byline.split(/, (?:and |& )?| (?:and|&) /u)
  if (!names.every(name => /^(?:\p{Lu}\. ){1,4}\p{Lu}[\p{L}\p{M}'’\-]+$/u.test(name))) return
  return names
}

// A full name can also look like an ordinary phrase. Require a second
// attribution on the exported work before treating it as a byline.
function leadingByline(line: string) {
  if (!line.includes('). ')) return
  const match = /^(.{1,512}?) \(([1-9]\d{3})\)\. (.+)$/u.exec(line)
  if (!match) return
  const byline = match[1]!
  const initials = initialledNames(byline)
  const names = initials ?? fullAuthorNames(byline)
  if (!names) return
  return { byline, names, year: Number(match[2]), title: match[3]!, needsCredit: !initials }
}

type LeadingByline = NonNullable<ReturnType<typeof leadingByline>>

// A journal export can put the resolver after the journal name. Accept
// that layout only alongside matching rights, a licence and a real article
// section. This projection is for metadata only. Quote offsets stay raw.
function articleMetadata(lead: LeadingByline, raw: string[]) {
  const rows = raw.filter(Boolean)
  const [publication, rights, licence] = rows
  if (!lead.needsCredit && rows.length !== 3) return raw
  if (!publication || !rights || !licence || rows.length !== 3) return
  const credit = /^(?:Copyright\s*[:：]?\s*)?©\s*(\d{4})\s+(.+?)\.?$/iu.exec(rights)
  if (!credit || Number(credit[1]) !== lead.year) return
  if (credit[2] !== lead.byline &&
      (lead.names.length < 2 || credit[2] !== lead.names[0] + ' et al')) return

  const [id, other] = publication.matchAll(identifier)
  if (!id || other || id.index + id[0].length !== publication.length) return
  const label = publication.slice(0, id.index).trim()
  if (doiLine.test(label)) return [publication, licence]
  if (!/^https?:\/\/(?:dx\.|www\.)?doi\.org\//iu.test(id[0]) ||
      !/^\p{Lu}[\p{L}\p{M} &’'-]{1,180}\.$/u.test(label) ||
      /\b(?:data(?:sets?)?|software|codes?|supplement\p{L}*|appendix|repo(?:sitory)?|cit(?:ed|ations?)|reference\p{L}*|figures?|tables?|related)\b/iu.test(label)) return
  return [id[0], licence]
}

function articleTitle(lead: LeadingByline) {
  // Terminal sentence punctuation is common in author-first exports.
  // Do not fold abbreviations, internal punctuation, dashes or case.
  return lead.needsCredit ? lead.title.replace(/(?<=[\p{Ll}\d])\.$/u, '') : lead.title
}

function opensSection(afterHeading: string) {
  const standalone = /^[\t #.:：。]*(?:\r\n?|\n)/u.test(afterHeading)
  // A source export can label a separately delimited excerpt. Ordinary
  // prose beginning with a section word is not a section marker.
  const excerpt = /^[ \t]+(?:excerpt|extract|节选|節選|摘录|摘錄)(?:[ \t]*[,.:：、，。—–-][^\n\r]{0,240})?(?:\r\n?|\n)[ \t]*(?:\r\n?|\n)/iu.test(afterHeading)
  return standalone || excerpt
}

// A formatted reference alone is not an article. Require an independent
// DOI line, optional journal licence and a section heading on its own line.
function articleOpening(metadata: string[], afterHeading: string, year: number) {
  const [line, licence, extra] = metadata.filter(Boolean)
  if (!line || extra || !opensSection(afterHeading)) return false
  const [token] = line.matchAll(identifier)
  if (!token || !doiLine.test(line.slice(0, token.index).trim()) || token.index + token[0].length !== line.length ||
      !headerDoi([line], true).own) return false
  if (!licence) return true
  const publication = /^(.{1,384}?)https?:\/\/(?:www\.)?creativecommons\.org\/(?:licenses\/by(?:-nc)?(?:-nd|-sa)?|publicdomain\/zero)\/\d\.\d\/?[)>\].]*$/iu.exec(licence)?.[1]
  return !!publication && /\p{L}/u.test(publication) && !/https?:\/\//iu.test(publication) &&
    (publication.match(/\d{4}/gu) ?? []).every(value => Number(value) === year)
}

function titleRange(lines: string[], title: string) {
  // A soft line break inside a title is not a new title. Keep the range
  // so a date or a name in the title cannot double as publication metadata.
  for (const [i, line] of lines.entries()) {
    const prev = lines[i - 1]
    if (!line) continue
    if (!/^#{1,6}\s+/.test(line) && prev && !afterMasthead(prev)) {
      // A PDF reader can flatten the gap between a rights notice and the
      // article title. A phrase ending in "license" alone is not a masthead.
      if (!/\blicen[cs]e\.?$/iu.test(prev) ||
          !lines.slice(Math.max(0, i - 3), i).some(row => /^(?:©|copyright\b)/iu.test(row))) continue
    }
    let joined = ''
    for (let j = i; j < i + 8 && lines[j]; j++) {
      // PDF line breaks can add a space after a retained hyphen. Do not
      // remove the hyphen or change whitespace inside either printed line.
      const space = joined.endsWith('-') && !title.startsWith(joined + ' ') ? '' : ' '
      joined = joined ? joined + space + lines[j]! : lines[j]!.replace(/^#{1,6}\s+/, '')
      if (joined === title) return { start: i, end: j + 1 }
      if (!title.startsWith(joined + ' ') && !(joined.endsWith('-') && title.startsWith(joined))) break
    }
  }
}

function bylineText(lines: string[]) {
  // Restrict the match to the byline, including wrapped author lists.
  // A name in an affiliation or a later citation does not establish authorship.
  const i = lines.findIndex(line => !stamp.test(line) && /\p{L}/u.test(line.replace(identifier, '').replace(/^doi\s*[:：]?/iu, '')))
  if (i < 0) return ''
  let line = lines[i]!
  for (const next of lines.slice(i + 1, i + 8)) {
    if (!next || !/[,，、;&]$/u.test(line)) break
    line += ' ' + next
  }
  // Extractors often flatten affiliation superscripts into the author's
  // surname. Require a repeated pattern across names for plain digits.
  const marker = /(?<=\p{L})[1-9]\d?(?:,[1-9]\d?)*(?=\s*(?:$|[,，、;&*†]|\band\b))/gu
  const byline = (line.match(marker)?.length ?? 0) > 1 ? line.replace(marker, '') : line
  return byline.replace(/(?<=\p{L})[⁰¹²³⁴⁵⁶⁷⁸⁹]+(?=\s*(?:$|[,，、;&*†]|\band\b))/gu, '')
}

function publicationYear(lines: string[]) {
  const explicit = new Set<number>(), possible = new Set<number>()
  for (const line of lines) {
    const metadata = line.replace(stamp, (match, token: string) => match.slice(token.length)).replace(identifier, '')
    for (const token of metadata.matchAll(/(?<![\p{Script=Latin}\d])\d{4}(?![\p{Script=Latin}\d])/gu)) {
      const label = metadata.slice(0, token.index).split(/[;；|]|\d{4}/u).at(-1)!
      if (/\b(?:published|publication date)\b|出版|發行|発行|발행/iu.test(label)) explicit.add(Number(token[0]))
      else if (!/\b(?:received|accepted|revised|submitted|updated)\b|收稿|修订|修訂/iu.test(label)) possible.add(Number(token[0]))
    }
  }
  const years = explicit.size ? explicit : possible
  const year = years.size === 1 ? years.values().next().value : undefined
  // A requested year can be checked against a journal line. When the review
  // omitted it, never promote a page number or a datestamp to a new byline.
  const printed = explicit.size > 0 || lines.some(line => /^(?:\d{4}|\(\d{4}\))$/u.test(line))
  return { year, printed }
}

// Look for a distinct title / byline / year at a document boundary, even
// when the next extraction has no section heading or explicit DOI.
function otherByline(lines: string[], title: string) {
  if (lines.some(line => leadingByline(line))) return true
  for (let i = 2; i < lines.length; i++) {
    if (!/^\(?\d{4}\)?$/u.test(lines[i]!)) continue
    const previous = lines[i - 3]
    const candidate = lines[i - 2]!
    if (previous && !candidate.startsWith('#') && !/^\d{4}$/u.test(previous) && !afterMasthead(previous)) continue
    if (/\p{L}/u.test(candidate) && /\p{L}/u.test(lines[i - 1]!) &&
        candidate.replace(/^#{1,6}\s+/, '') !== title) return true
  }
  return false
}

function identityIssue(error: string) {
  return { code: 'identity' as const, error }
}

function sectionLayout(throughQuote: string) {
  // Mask only heading decorations, one UTF-16 code unit at a time. All
  // source offsets and the text used for identity and quote checks stay raw.
  return throughQuote.replace(/[*_\u0060~【】[\]]/gu, ' ').replace(/\f/g, '\n')
}

function checkHeader(input: NonNullable<EvidenceLink['paper']>, throughQuote: string, start: number) {
  const layout = sectionLayout(throughQuote)
  if (bibliography.test(layout)) return identityIssue('Choose a body passage before the references in the same paper.')
  const title = compact(input.title)
  const sections = layout.matchAll(heading)
  let first = sections.next().value
  // A title may itself start with a section word such as "Introduction".
  if (first && title.startsWith(first[3]! + ' ') &&
      compact(throughQuote.slice(first.index).split(/\r\n?|\n/u, 1)[0]!).replace(/^#{1,6}\s+/, '') === title) {
    first = sections.next().value
  }
  if (!first || first.index >= Math.min(3600, start)) {
    return identityIssue('No opening section heading verified before the quote. Check the header and body in one original read.')
  }
  const lines = throughQuote.slice(0, first.index).trim().split(/\r\n?|\n|\f/u).map(compact)
  const lead = leadingByline(lines[0]!)
  const range = lead
    ? (lead.title === title || articleTitle(lead) === title) && { start: 0, end: 1 }
    : titleRange(lines, title)
  if (!range) return identityIssue('Copy the exact title from this header, retaining case, punctuation and hyphens.')
  const raw = [...lines.slice(0, range.start), ...lines.slice(range.end)]
  const metadata = lead ? articleMetadata(lead, raw) : raw
  if (!metadata || (lead && !articleOpening(metadata, layout.slice(first.index + first[0].length), lead.year))) {
    return identityIssue('Use the original article with its standalone DOI and opening section, not a reference entry.')
  }
  if (otherByline(lead ? metadata : lines, title)) return identityIssue('The header may include another paper. Use a separate original read.')
  const doi = headerDoi(metadata)
  if (doi.ambiguous) return identityIssue('Multiple DOIs in the header. Use an original with one unambiguous article identifier.')
  const preprint = headerArxiv(metadata)
  const doiPreprint = doi.own && normalizeArxiv(doi.own)
  // A resolver DOI may omit the version of a printed preprint stamp.
  if (preprint.ambiguous || (doiPreprint && preprint.own && doiPreprint !== preprint.own &&
      doiPreprint !== preprint.own.replace(/v\d+$/, ''))) {
    return identityIssue('Conflicting arXiv identifiers. Use a single original and its exact printed version.')
  }
  if (input.arxiv && (!preprint.own || normalizeArxiv(input.arxiv) !== preprint.own)) {
    return identityIssue('Copy the exact arXiv identifier and version from the header of this original.')
  }
  if (input.doi) {
    if (!doi.own) return identityIssue('No verified article DOI in this header. Check the original byline and publication year.')
    if (normalizeDoi(input.doi) !== doi.own) return identityIssue('DOI does not match this article. Check the read ID and the printed article DOI.')
  } else if (!input.arxiv && (!input.author || !input.year)) {
    return identityIssue('Supply the article DOI, exact arXiv identifier or both author and publication year from this header.')
  }
  const byline = lead?.byline ?? bylineText(lines.slice(range.end))
  const date = lead ? { year: lead.year, printed: true } : publicationYear(metadata)
  const author = input.author && compact(input.author)
  if (author && author !== byline) {
    const matches = lead ? lead.names.some(name => name === author || name.split(' ').at(-1) === author) : hasField(byline, author)
    if (!matches) return identityIssue('Check the author against the byline of this paper.')
  }
  if (input.year && input.year !== date.year) return identityIssue('Check the publication year in this header. Exclude submission and revision dates.')
  const year = input.year ?? (date.printed ? date.year : undefined)

  // Keep direct header recovery and quote checks on the same document.
  // Running headers can repeat an ID. Ignore citations in running prose.
  const rest = throughQuote.slice(first.index + first[0].length)
  const body = (lead ? rest.replace(/^[^\n\r]*/u, '') : rest).trim().split(/\r\n?|\n|\f/u).map(compact)
  if (lead && !body.some(line => /\p{L}/u.test(sectionLayout(line).replace(heading, '')))) {
    return identityIssue('Use an article passage beyond the list of section headings.')
  }
  const repeated = headerDoi(body, true)
  const other = headerArxiv(body)
  if (other.ambiguous || (other.own && other.own !== preprint.own) ||
      repeated.ambiguous || (repeated.own && repeated.own !== doi.own) || otherByline(body, title)) {
    return identityIssue('Another paper may start before the quote. Use one original per read.')
  }
  return { title, layout, first, sections, doi, byline, year, preprint, doiPreprint }
}

export function paperHeader(input: NonNullable<EvidenceLink['paper']>, throughQuote: string, start = 3600) {
  const header = checkHeader(input, throughQuote, start)
  return 'code' in header ? false : header
}

// A reviewed plain excerpt has no model-supplied bibliography. Propose
// fields only from an explicit, single-line title and printed byline. The
// caller still has to audit the same quotation as a body link at its exact
// offsets. Never use the answer, a filename or an adjacent source as a hint.
export function excerptIdentity(text: string, start: number) {
  const prefix = text.slice(0, Math.min(3600, start))
  const layout = sectionLayout(prefix)
  const first = layout.matchAll(heading).next().value
  if (!first || !opensSection(layout.slice(first.index + first[0].length))) return
  const [line, ...raw] = prefix.slice(0, first.index).trim().split(/\r\n?|\n|\f/u).map(compact)
  if (!line) return
  const lead = leadingByline(line)
  const metadata = lead ? articleMetadata(lead, raw) : raw
  if (!metadata || (lead && !articleOpening(metadata, layout.slice(first.index + first[0].length), lead.year))) return
  const title = lead ? articleTitle(lead) : line.replace(/^#{1,6}\s+/, '')
  const byline = lead?.byline ?? bylineText(metadata)
  const author = lead?.names[0] ?? initialledNames(byline)?.[0] ?? printedAuthors(byline)
  const date = publicationYear(metadata)
  const year = lead?.year ?? (date.printed ? date.year : undefined)
  if (!author || !year) return
  const parsed = paper.safeParse({ title, author, year, doi: headerDoi(metadata).printed, arxiv: headerArxiv(metadata).own })
  if (parsed.success) return parsed.data
}

function passageSection(layout: string, start: number, first: RegExpExecArray, sections: Iterable<RegExpExecArray>) {
  let summary = abstract.test(first[3]!) ? first : undefined
  for (const section of sections) {
    if (abstract.test(section[3]!)) {
      if (!summary) return identityIssue('An abstract follows the body. Check for another paper and use its own original read.')
      summary = section
    } else if (summary && section.index < start && startsBody(layout, summary, section)) {
      summary = undefined
    }
  }
  return summary ? 'abstract' as const : 'body' as const
}

function locatePaper(input: NonNullable<EvidenceLink['paper']>, text: string, start: number, end: number) {
  const throughQuote = text.slice(0, end)
  const header = checkHeader(input, throughQuote, start)
  if ('code' in header) return header
  const { title, layout, first, sections, doi, preprint, doiPreprint } = header
  const section = passageSection(layout, start, first, sections)
  if (typeof section !== 'string') return section
  // Group using the actual document even when the model cites only a byline.
  // Collapse versions here only. Publication links retain the exact version.
  const workKeys = [fingerprint(['title', title.toLowerCase()])]
  if (doi.own) workKeys.push(fingerprint(['doi', doi.own]))
  const arxiv = preprint.own ?? doiPreprint
  if (arxiv) workKeys.push(fingerprint(['arxiv', arxiv.replace(/v\d+$/, '')]))
  return { section, workKeys }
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

type Passage = {
  id: string, start?: number, end?: number, metric?: string, value?: number, row?: number, utc?: string,
  paper?: 'located', section?: 'body' | 'abstract', line?: number, endLine?: number,
  scope?: { start: number, end: number, line: number, endLine: number },
  workKeys?: string[],
  programRead?: string, outputLine?: number, definition?: { status: 'located', line: number, endLine: number },
}
type LinkResult = (Passage & { error?: never }) | { error: string, code: 'source' | 'quote' | 'identity' }

// The reconstructed result is trusted only after the whole series has been
// recomputed from the original table. Match a single point, not several
// unrelated numbers in the serialized result.
function observationProof(item: StudySource, observed: NonNullable<EvidenceLink['observation']>): Passage | undefined {
  if (item.kind !== 'calculation' || item.observedColumn !== observed.column) return
  // Accept copied UTC output without weakening the whole-second input rule.
  const ms = knownInstant(observed.utc.replace(/(T\d\d:\d\d:\d\d)\.000Z$/, '$1Z'))
  if (ms === null) return
  const utc = new Date(ms).toISOString()
  const { points } = JSON.parse(item.text)
  for (const key of Object.keys(points)) {
    const point = points[key]
    if (point.status === 'ok' && point.utc === utc && point.value === observed.value) {
      return { id: item.id, metric: 'points.' + key + '.value', value: point.value, row: point.row, utc }
    }
  }
}

function metricValue(item: StudySource, metric: string) {
  let result: unknown = JSON.parse(item.text)
  for (const key of metric.split('.')) {
    if (!result || typeof result !== 'object' || !Object.hasOwn(result, key)) return
    result = (result as Record<string, unknown>)[key]
  }
  if (typeof result === 'number' && Number.isFinite(result)) return result
}

// A line wrap is layout, not a change to the printed words. Keep blank
// lines and page boundaries significant. Map back to the original offsets
// for clipping checks, section boundaries and reproducing the quotation.
function passageSearch(text: string, quote: string, paper: boolean) {
  const gaps = /[ \t\r\n\u00a0]+/gu
  const space = (gap: string) => /\n[^\n]*\n/u.test(gap.replace(/\r\n?/g, '\n')) ? '\n\n' : ' '
  const edits: { at: number, removed: number }[] = []
  let removed = 0
  const printed = paper ? text.replace(gaps, (gap, index: number) => {
    const replacement = space(gap)
    if (replacement.length !== gap.length) {
      removed += gap.length - replacement.length
      edits.push({ at: index + gap.length - removed, removed })
    }
    return replacement
  }) : text
  const normalize = (value: string) => paper ? value.replace(gaps, space) : value
  const key = normalize(quote)
  const raw = (i: number) => i + (edits.findLast(change => change.at <= i)?.removed ?? 0)
  function find(term: string) {
    const first = printed.indexOf(term)
    if (first < 0) return []
    const next = printed.indexOf(term, first + 1)
    return (next < 0 ? [first] : [first, next]).map(i => ({ start: raw(i), end: raw(i + term.length) }))
  }
  return { quote, key, find, normalize, matches: find(key) }
}

export function passage(text: string, quote: string, paper: boolean) {
  const { matches } = passageSearch(text, quote, paper)
  return matches.length === 1 ? matches[0] : undefined
}

// A library unit already classified as body can still include a printed
// abstract or references. Keep the original offsets for numeric boundaries.
export function bodyPassage(text: string, quote: string) {
  const match = passage(text, quote, true)
  if (!match || clipped(text, match.start, match.end)) return false
  const layout = sectionLayout(text.slice(0, match.end))
  if (bibliography.test(layout)) return false
  const sections = layout.matchAll(heading)
  const first = sections.next().value
  return !first || passageSection(layout, match.start, first, sections) === 'body'
}

// Coordinates refer to the decoded receipt, never to inferred PDF pages.
// Receipt offsets are UTF-16 indices into the complete original. Derive
// display locations from that exact text, preserving CRLF as one break.
export function passageLines(text: string, start: number, end: number) {
  return { line: receiptPoint(text, start).line, endLine: receiptPoint(text, end - 1).line }
}

function receiptPoint(text: string, offset: number) {
  let line = 1, first = 0
  for (const br of text.matchAll(/\r\n?|\n/g)) {
    if (br.index >= offset) break
    first = br.index + br[0].length
    line++
  }
  return { first, line, position: `${line}:${offset - first + 1}` }
}

// Try at most five exact windows of the trimmed field. Preserve its UTF-16
// offsets even when the ordinary line wraps in a receipt and quote differ.
function quoteLocator(text: string, { quote, key, find, normalize }: ReturnType<typeof passageSearch>,
  head?: number, tail?: number) {
  if (quote.length > 640 || !quote.isWellFormed() || /\f|\n\n/u.test(key)) return
  const words = [...quote.matchAll(/\p{L}[\p{L}\p{M}\p{N}]*(?:['’\p{Pd}][\p{L}\p{M}\p{N}]+)*/gu)]
  // Keep at least two possible starts for a short field.
  const width = Math.min(80, quote.length - 1, Math.max(36, Math.ceil(quote.length * 0.6)))
  const candidates: { start: number, end: number, from: number, to: number }[] = []
  const steps = Math.min(4, quote.length - width)
  for (let i = 0; i <= steps; i++) {
    const left = Math.floor((quote.length - width) * i / steps)
    const first = words.find(word => word.index >= left)
    const last = words.findLast(word => word.index + word[0].length <= left + width)
    if (!first || !last) continue
    const from = first.index, to = last.index + last[0].length
    if (to - from < 24 || candidates.some(candidate => candidate.from === from && candidate.to === to)) continue
    // Do not suggest discarding measurements or turning a negation positive.
    const omitted = quote.slice(0, from) + ' ' + quote.slice(to)
    if (/\p{N}|\b(?:no|not|never|without)\b|不|未|无|否/iu.test(omitted)) continue
    const part = normalize(quote.slice(from, to))
    if (part.replace(/[^\p{L}]/gu, '').length < 16 || clipped(quote, from, to)) continue
    const [match, repeated] = find(part)
    if (!match || repeated || clipped(text, match.start, match.end)) continue
    const boundary = /[\p{L}\p{N}\p{M}_'’\p{Pd}]/u
    if (boundary.test(text[match.start - 1] ?? '') || boundary.test(text[match.end] ?? '')) continue
    candidates.push({ ...match, from, to })
  }
  // All located fragments must follow the same order within one passage.
  const first = candidates[0], last = candidates.at(-1)
  if (!first || !last || candidates.some((hit, i) => i && hit.start < candidates[i - 1]!.start)) return
  const start = head ?? first.start, end = tail ?? last.end
  if (start > first.start || end < last.end || end - start > 2 * key.length) return
  const piece = candidates.reduce((best, hit) => hit.to - hit.from > best.to - best.from ? hit : best)
  return { start, end, piece }
}

// Only a complete original can supply hints. Report coordinates only.
function reread(item: StudySource, paper: EvidenceLink['paper'], search: ReturnType<typeof passageSearch>) {
  if (item.kind !== 'read' || !item.complete || !item.sourceHash || item.text.length > 128 * 1024) return ''
  const { text } = item
  const { key, find, matches } = search
  let ranges = matches
  let extent: { start: number, end: number } | undefined
  let hint = ''
  if (!matches.length) {
    if (!paper || key.length < 24) return ''
    const anchor = (end: string) => /\p{Cs}/u.test(end) || end.replace(/[^\p{L}]/gu, '').length < 6 ? [] : find(end)
    const [a, extraA] = anchor(key.slice(0, 12))
    const [b, extraB] = anchor(key.slice(-12))
    if (extraA || extraB) return ''
    if (a && b) {
      if (a.end > b.start || b.end - a.start > 2 * key.length) return ''
      ranges = [{ start: a.start, end: b.end }]
      hint = ' Only the two ends were located.'
    } else {
      const located = quoteLocator(text, search, a?.start, b?.end)
      if (!located) return ''
      const { piece } = located
      extent = located
      ranges = [piece]
      hint = ' Use the failed field’s trim().slice(' + piece.from + ', ' + piece.to +
        ') as a locator only (zero-based UTF-16, end exclusive). Recheck context, numbers and qualifications before quoting.'
    }
  }
  const bounds = ranges.flatMap(({ start, end }) => {
    // Check the complete region including any surviving endpoint, while
    // reporting only the exact fragment's position.
    const span = extent ?? { start, end }
    if (/\f|\n[^\S\n]*\n/u.test(text.slice(span.start, span.end).replace(/\r\n?/g, '\n'))) return []
    if (paper) {
      const found = locatePaper(paper, text, span.start, span.end)
      if ('code' in found || found.section !== 'body') return []
    }
    const from = receiptPoint(text, start)
    return [{ first: from.first, range: `${from.position}–${receiptPoint(text, end - 1).position}` }]
  })
  if (!bounds.length) return ''
  const starts = [...new Set(bounds.map(b => b.first))]
  return ` Reread receipt line:column (1-based UTF-16, inclusive) ${bounds.map(b => b.range).join(', ')}.` +
    hint +
    ` If the reader supports zero-based UTF-16 offsets, use line starts ${starts.join(', ')} for rereading only.`
}

function outputLocation(item: StudySource, sources: StudySources, link: EvidenceLink, start: number, end: number): LinkResult {
  const program = item.programRead && sources.get(item.programRead)
  const proof = { id: item.id, start, end }
  const line = (text: string, at: number) => text.slice(0, at).split(/\r\n?|\n/).length
  if (!program || program.kind !== 'read' || !program.complete || program.superseded ||
      program.digest !== item.parentDigest || program.index >= item.started) {
    return link.definition ? { code: 'source', error: 'Use output from the actual run of a previously read, unchanged program.' } : proof
  }
  const run = { ...proof, programRead: program.id, outputLine: line(item.text, start) }
  if (!link.definition) return run
  // Locate a label in the quoted output and source. Even exact matches
  // cannot prove the calculation was sound or that a code branch ran.
  const { code, label } = link.definition
  const snippet = passage(program.text, code, false)
  function labels(text: string, from: number, to: number) {
    const offset = Math.max(0, from - 2)
    return [...text.slice(offset, to + 2).matchAll(/[\p{L}\p{M}\p{N}_]+/gu)].filter(token =>
      offset + token.index >= from && offset + token.index + token[0].length <= to && token[0] === label)
  }
  if (!snippet || /[\r\n]/.test(item.text.slice(start, end)) || clipped(program.text, snippet.start, snippet.end) ||
      labels(item.text, start, end).length !== 1 || !labels(program.text, snippet.start, snippet.end).length) {
    return { code: 'quote', error: 'Copy one output line containing the exact label once, and one unique defining code passage with that label from the linked program. Do not guess a mapping.' }
  }
  return { ...run, definition: { status: 'located', line: line(program.text, snippet.start), endLine: line(program.text, snippet.end - 1) } }
}

// A plain excerpt is usable as a paper locator only when its printed header
// and the original bytes yield the very same body passage. Never substitute
// a guessed identity for an explicitly supplied one.
export function locatePaperQuote(link: EvidenceLink, sources: StudySources) {
  const source = sources.get(link.id)
  if (!link.quote || !source?.complete || source.kind !== 'read') return
  const seed = auditLink(link, sources)
  if ('code' in seed || seed.start === undefined || seed.end === undefined) return
  const identity = link.paper ?? excerptIdentity(source.text, seed.start)
  if (!identity) return
  const proof = link.paper ? seed : auditLink({ ...link, paper: identity }, sources)
  if ('code' in proof || proof.paper !== 'located' || proof.section !== 'body' ||
      proof.start !== seed.start || proof.end !== seed.end) return
  return { identity, proof: { ...proof, start: seed.start, end: seed.end } }
}

export function auditLink(link: EvidenceLink, sources: StudySources): LinkResult {
  const finding = auditSingle(link, sources)
  if ('code' in finding || link.scopeQuote === undefined) return finding
  if (!link.paper || !link.quote || finding.start === undefined || finding.end === undefined) {
    return { code: 'quote', error: 'Use scopeQuote only alongside a quotation from an original paper.' }
  }
  // Both locations must survive the same identity, section and version checks.
  // The additional passage supplies context, never a second vote or proof of meaning.
  const context = auditSingle({ id: link.id, paper: link.paper, quote: link.scopeQuote }, sources)
  if ('code' in context) return { ...context, error: 'scopeQuote: ' + context.error }
  const { start, end, line, endLine } = context
  if (context.section !== 'body' || finding.section !== 'body' ||
      start === undefined || end === undefined || !line || !endLine) {
    return identityIssue('Locate both the finding and its definition in the body of the same paper.')
  }
  if (start < finding.end && end > finding.start) {
    return { code: 'quote', error: 'Use a separate scopeQuote. Omit it if the result passage already contains the definition.' }
  }
  return { ...finding, scope: { start, end, line, endLine } }
}

function auditSingle(link: EvidenceLink, sources: StudySources): LinkResult {
  const item = sources.get(link.id)
  if (item?.superseded && item.kind === 'command') {
    return { code: 'source', error: 'A named input changed or a later attempt at the same command lacked a verified result. Check the current inputs and use a new verified result, or disclose the gap. Do not retry a denied command.' }
  }
  if (item?.superseded) return { code: 'source', error: 'The source changed. Read the current version and repeat any dependent analysis.' }
  if (!item || !usable(item)) return { code: 'source', error: 'Read original text or run the check successfully, then inspect its receipt.' }
  if (link.value !== undefined && !link.metric) {
    return { code: 'quote', error: 'Use value only with a numeric calculation metric. For an observed point put the value inside observation.' }
  }
  if (link.definition && (item.kind !== 'command' || !link.quote || link.paper || link.observation || link.metric)) {
    return { code: 'quote', error: 'Use definition only with an exact command output quote.' }
  }
  if (link.observation || (item.observedColumn && (link.quote || link.metric?.startsWith('points.')))) {
    if (link.observation && !link.metric && !link.quote && !link.paper) {
      const proof = observationProof(item, link.observation)
      if (proof) return proof
    }
    return { code: 'quote', error: 'Use observation with the same value column, UTC timestamp and numeric value from one ok point of this series.at receipt. Do not infer or substitute unavailable readings.' }
  }
  if (link.metric && !link.quote && !link.paper && item.kind === 'calculation') {
    if (item.scope === 'diagnostic' && link.metric !== 'combined.value' && !link.metric.startsWith('byArea.')) {
      return { code: 'quote', error: 'Use the applicable diagnostic only (reading, combined.value or byArea metric). Selection counts do not measure a physical difference.' }
    }
    const value = metricValue(item, link.metric)
    if (value !== undefined) {
      if (link.value !== undefined && value !== link.value) {
        return { code: 'quote', error: 'The asserted value differs from this metric. Check the source, formula and units. Use the exact computed value before rounding.' }
      }
      return { id: item.id, metric: link.metric, value }
    }
  }
  if (!link.quote || link.metric) return { code: 'quote', error: 'Use one exact passage or one finite numeric path from the calculated statistics.' }
  if (!/[\p{L}\p{N}]/u.test(link.quote)) return { code: 'quote', error: 'Include words or numbers from the original passage.' }
  const search = passageSearch(item.text, link.quote, !!link.paper && item.kind === 'read')
  const [match, repeated] = search.matches
  if (!match || repeated) {
    const reason = repeated
      ? 'This phrase occurs more than once. Extend it with unique adjacent words.'
      : 'No exact match. Copy one unique continuous phrase verbatim. Retain case, signs and hyphens.' +
        (link.paper ? ' Ordinary line wraps may be spaces. Do not join split words or separate paragraphs.' : '')
    const location = reread(item, link.paper, search)
    const advice = !location && !repeated && item.kind === 'read'
      ? ' Use a short direct quote with the original signs, multipliers and units. Do not convert values.'
      : ''
    return { code: 'quote', error: reason + location + advice }
  }
  const { start, end } = match
  // A ratio or percentage fragment changes the reported measurement.
  const cut = clipped(item.text, start, end) || (item.kind === 'command' && (
    (/\d$/u.test(link.quote) && /^[ \t]*(?:[%％‰]|\/[ \t]*\d)/u.test(item.text.slice(end))) ||
    (/^\d/u.test(link.quote) && /\d[ \t]*\/[ \t]*$/u.test(item.text.slice(0, start)))
  ))
  if (cut || (item.kind === 'calculation' && !/"\w+":-?\d/u.test(link.quote))) {
    const reason = cut ? 'A quote boundary cuts through a number. ' : ''
    return { code: 'quote', error: reason + 'Quote the full signed value with its metric, including precision and exponent.' +
      reread(item, link.paper, search) }
  }
  if (item.kind === 'command' && !link.paper) return outputLocation(item, sources, link, start, end)
  if (!link.paper) return { id: item.id, start, end }
  if (item.kind !== 'read' || !item.complete) return identityIssue('Use the complete original read containing the paper header and body.')
  const located = locatePaper(link.paper, item.text, start, end)
  if ('code' in located) return located
  return { id: item.id, start, end, paper: 'located', ...located,
    ...passageLines(item.text, start, end) }
}
