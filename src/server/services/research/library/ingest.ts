import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import { z } from 'zod/v4'
import { ApiError } from '../../../middleware/errorHandler.js'
import { researchIdSchema as id } from '../../../../shared/research.js'
import { citationSchema, parseBibliographyRows, type BibliographyRow, type ImportFormat } from './bibliography.js'
import {
  combineFields, compareIdentifiers, disputedDraft, disputedTitle, editionKind, fingerprint, importFormat, labelPatch,
  labelsSchema, makePaper, parseOptions, recordAlternative,
  type Attachment, type Paper, type ParseOptions,
} from './model.js'
import { originalBytes, rebindArchivedNotes, type ReadExternal } from './source.js'
import { PaperStore } from './storage.js'
import { PAPER_PDF_MAX_BYTES, parsePaperPdf, type ParsedPdf, type PaperUnit } from './pdf.js'

export const importSchema = z.strictObject({
  requestId: id,
  format: importFormat.default('auto'),
  input: z.string().max(8 * 1024 * 1024).optional(),
  pdf: z.discriminatedUnion('storage', [
    z.strictObject({
      storage: z.literal('managed'), name: z.string().trim().min(1).max(512),
      data: z.string().min(1).max(Math.ceil(PAPER_PDF_MAX_BYTES / 3) * 4),
    }),
    z.strictObject({ storage: z.literal('external'), relative: z.string().min(1).max(4096) }),
  ]).optional(),
  target: z.strictObject({ id, expectedRevision: id, sourceId: id.optional() }).optional(),
  labels: labelPatch.optional(),
  options: parseOptions.prefault({}),
}).refine(i => !!(i.pdf || i.input) && (!i.target || !!i.pdf && !i.input))

export type PdfImport = z.output<typeof importSchema>
export type Operation = {
  store: PaperStore
  actor: string
  check(): void
  external: ReadExternal
  projectPath?: (path: string) => string
  signal: AbortSignal
}

export function decoding(data: string, limit = PAPER_PDF_MAX_BYTES) {
  if (data.length > Math.ceil(limit / 3) * 4 || data.length % 4 !== 0) throw ApiError.badRequest('Invalid payload size')
  const bytes = Buffer.from(data, 'base64')
  if (bytes.length > limit || bytes.toString('base64') !== data) throw ApiError.badRequest('Invalid payload')
  return bytes
}

export function parsingRevision(hash: string, parser: string, options: ParseOptions, units: PaperUnit[]) {
  const content = units.map(u => [
    u.unitId, u.page, u.paragraph, u.section, u.text, u.method, u.pageWidth, u.pageHeight,
    u.boxes.map(b => [b.x, b.y, b.width, b.height, b.start, b.end, b.confidence]),
  ])
  return fingerprint(JSON.stringify([hash, parser, options.layout, options.ocr, content]))
}

function describe(result: ParsedPdf, options: ParseOptions, hash: string, size: number, name: string, external?: string): Attachment {
  const { units, ...info } = result
  return {
    sourceId: randomUUID(), name, fingerprint: hash, size, importedAt: new Date().toISOString(),
    storage: external ? 'external' : 'managed', parser: info.parser, quality: info.quality, pageCount: info.pageCount,
    options, count: units.length, sections: [...new Set(units.map(u => u.section))],
    failedPages: info.failedPages, warnings: info.warnings, revoked: false,
    revision: parsingRevision(hash, info.parser, options, units),
  }
}

function compatible(existing: Paper, { citation: candidate, edition }: BibliographyRow, hash?: string) {
  const c = existing.citation
  // An explicit exchange type may refine an unclassified DOI, but it
  // must never redirect a file into another known edition.
  if (edition && existing.edition !== edition && (existing.edition !== 'other' || existing.provenance.edition)) return false
  const match = compareIdentifiers(existing, candidate, edition ?? editionKind(candidate))
  if (match !== undefined) return match
  if (hash && existing.attachments.some(a => a.fingerprint === hash && !a.revoked)) return true
  // A generic paper URL is only a lead. Keep snapshots separate when a
  // publication page is reused or presents different versions.
  return !!candidate.url && candidate.url === c.url && !!candidate.raw && candidate.raw === c.raw
}

function chooseEdition(store: PaperStore, row: BibliographyRow, hash?: string, agent = false) {
  const { citation: c, edition } = row
  const candidates = store.candidates(c, hash)
  const strong = candidates.filter(p => compatible(p, row, hash))
  // An incoming row can point at two unrelated works. A matching DOI
  // must not silently absorb the other work's draft or attachment.
  const primary = strong.length === 1 ? strong[0] : undefined
  const crossed = primary && c.doi && c.arxiv && candidates.some(p => p.workId !== primary.workId &&
    (primary.citation.arxiv !== c.arxiv && p.citation.arxiv === c.arxiv ||
     primary.citation.doi !== c.doi && p.citation.doi === c.doi))
  if (strong.length > 1 || candidates.length > 64 || crossed) {
    // An arXiv version or a bare publication DOI can disambiguate a
    // shared identifier. Never create a third edition to resolve a tie.
    const incoming = edition ?? editionKind(c)
    const exact = strong.filter(p => c.arxiv
      ? c.arxiv === p.citation.arxiv && (!c.doi || c.doi === p.citation.doi)
      : c.doi && c.doi === p.citation.doi && p.edition === 'published')
    const sameType = edition || incoming !== 'other' ? exact.filter(p => p.edition === incoming) : []
    const matches = sameType.length ? sameType : exact
    if (!crossed && matches.length === 1 && candidates.length <= 64) return { paper: matches[0]!, fresh: false }
    // Agent receipts never disclose whether an unselected item exists.
    if (agent) return { paper: candidates[0]!, fresh: false }
    throw new ApiError(409, 'Ambiguous edition, choose a target', 'AMBIGUOUS_EDITION')
  }
  if (strong.length === 1) return { paper: strong[0]!, fresh: false }
  const family = store.workFamily(c)
  return { paper: makePaper(c, c.source ?? 'pdf', family?.workId), fresh: true, parent: family?.id }
}

type ImportReceipt = {
  id: string
  revision: string
  outcome: 'created' | 'updated' | 'unchanged' | 'conflict'
  sourceId?: string
  quality?: Attachment['quality']
  reparseSuggested?: boolean
  candidates?: string[]
  revised?: { id: string; revision: string }[]
}

function retainedParsing(file: Attachment, options: ParseOptions) {
  return file.quality !== 'text' || !file.count || file.options.layout !== options.layout || file.options.ocr !== options.ocr
    ? { reparseSuggested: true } : {}
}

function relinkMismatch(): never {
  throw new ApiError(409, 'External source does not match a unique pending attachment', 'RELINK_MISMATCH')
}

function requireTarget(store: PaperStore, target: NonNullable<PdfImport['target']>) {
  if (!target.sourceId) return store.require(target.id, target.expectedRevision)
  const paper = store.get(target.id)
  if (!paper || paper.revision !== target.expectedRevision) relinkMismatch()
  return paper
}

function pendingExternal(file: Attachment, options: ParseOptions) {
  return file.storage === 'external' && file.revoked && !!file.pendingScope &&
    file.options.layout === options.layout && file.options.ocr === options.ocr
}

function importOne(store: PaperStore, row: BibliographyRow, input: {
  attachment?: Attachment; external?: string; units?: PaperUnit[]; bytes?: Uint8Array
  labels?: PdfImport['labels']; target?: PdfImport['target']; agent?: boolean
}): ImportReceipt {
  const { citation, edition } = row
  const { attachment, bytes, units, external, target } = input
  const { paper, fresh, parent } = target
    ? { paper: requireTarget(store, target), fresh: false }
    : chooseEdition(store, row, attachment?.fingerprint, input.agent)
  // A tool import cannot probe whether an unselected edition exists or
  // update it. The host returns only a count for the whole import.
  if (input.agent && !fresh) return { id: paper.id, revision: paper.revision, outcome: 'unchanged' }
  const old = JSON.stringify(paper)
  const origin = citation.source ?? 'pdf'
  const before = paper.citation
  const titleConflict = !fresh && disputedTitle(before, citation)
  // A conflicting bibliographic record cannot assign an incoming file to
  // an existing edition. Embedded metadata is reviewed separately below.
  if (titleConflict && attachment && citation.source) {
    throw new ApiError(409, 'Ambiguous edition, choose a target', 'AMBIGUOUS_EDITION')
  }
  const disputed = !fresh && (disputedDraft(before, citation) || !!(before.doi && citation.doi && before.doi !== citation.doi))
  if (edition && !titleConflict && !disputed && !paper.provenance.edition && (fresh || paper.edition === 'other')) {
    paper.edition = edition
    paper.provenance.edition = origin
  }
  if (disputed) {
    if (attachment) throw new ApiError(409, 'Ambiguous edition, choose a target', 'AMBIGUOUS_EDITION')
    recordAlternative(paper, citation, origin)
  }
  const conflict = disputed || !fresh && combineFields(paper, citation, origin)
  if (!fresh) store.reconcileWork(paper, before)
  if (input.labels && fresh) paper.labels = labelsSchema.parse(input.labels)
  // A restored file retains its original identity even when another attachment
  // now points to the same path. Decide ownership again inside the transaction.
  const pending = target && external && attachment ? paper.attachments.filter(a =>
    (!target.sourceId || a.sourceId === target.sourceId) && pendingExternal(a, attachment.options) &&
    a.fingerprint === attachment.fingerprint && a.revision === attachment.revision) : []
  if (pending.length > 1 || target?.sourceId && !pending.length) relinkMismatch()
  const [relink] = pending
  const same = !relink && attachment ? paper.attachments.find(a => !a.revoked && a.fingerprint === attachment.fingerprint &&
    a.storage === attachment.storage && (!external || store.source(a.sourceId)?.external === external)) : undefined
  if (attachment && !same) {
    if (relink) {
      attachment.sourceId = relink.sourceId
      const restored = { ...relink, ...attachment }
      delete restored.pendingScope
      paper.attachments[paper.attachments.indexOf(relink)] = restored
    } else paper.attachments.push(attachment)
  }
  const changed = JSON.stringify(paper) !== old
  if (fresh) {
    store.save(paper)
    if (parent) store.inheritMerges(parent, paper.id)
  } else if (changed) store.update(paper)
  if (attachment && bytes && units && !same) store.publish(paper.id, attachment, units, bytes, external)
  const revised: { id: string; revision: string }[] = []
  if (relink?.pendingScope && relink.pendingScope !== store.scopeId) {
    for (const { id } of store.notesCiting(relink.sourceId)) {
      const owner = id === paper.id ? paper : store.require(id)
      if (!rebindArchivedNotes(store, owner, relink.pendingScope, relink.sourceId)) continue
      if (owner === paper) store.save(owner)
      else revised.push(store.update(owner))
    }
  }
  return {
    ...(revised.length ? { revised } : {}),
    id: paper.id, revision: paper.revision, outcome: fresh ? 'created' : conflict ? 'conflict' : changed ? 'updated' : 'unchanged',
    sourceId: same?.sourceId ?? attachment?.sourceId,
    quality: same?.quality ?? attachment?.quality,
    ...(same && attachment ? retainedParsing(same, attachment.options) : {}),
    candidates: fresh ? store.relatedVersions(paper).filter(item => !item.sameWork).map(item => item.id) : undefined,
  }
}

export function importRecords(op: Operation, request: {
  requestId: string; input: string; format: ImportFormat; labels?: PdfImport['labels']
}, agent = false) {
  op.check()
  const { store, actor } = op
  const records = parseBibliographyRows(request.input, request.format)
  return store.receipt(actor, request.requestId, ['import', request], () => {
    const items = records.map(row => importOne(store, row, { labels: request.labels, agent }))
    op.check()
    return { items }
  })
}

// A repeat drop is idempotent even with a new request ID. Replacing text
// requires a separate, revision-bound reparse of the chosen attachment.
function reusableAttachment(store: PaperStore, input: PdfImport, hash: string, relative?: string) {
  const candidates = input.target
    ? [store.require(input.target.id, input.target.expectedRevision)]
    : store.candidates({}, hash)
  if (candidates.length !== 1) return
  const paper = candidates[0]!
  if (input.target && relative && paper.attachments.some(a =>
    a.fingerprint === hash && pendingExternal(a, input.options))) return
  for (const file of paper.attachments) {
    if (file.revoked || file.fingerprint !== hash || file.storage !== input.pdf?.storage) continue
    const source = store.source(file.sourceId)
    if (source?.id === paper.id && source.external === (relative ?? null)) {
      return { paper, source }
    }
  }
}

export async function importPaper(op: Operation, input: PdfImport): Promise<{ items: ImportReceipt[] }> {
  op.check()
  const { store, external, signal } = op
  const { pdf, requestId, options, target, labels } = input
  if (target?.sourceId && pdf?.storage !== 'external') relinkMismatch()
  if (!pdf) return importRecords(op, { ...input, input: input.input! })
  const identity = ['pdf', fingerprint(JSON.stringify(input))]
  const replay = store.replay<{ items: ImportReceipt[] }>(op.actor, requestId, identity)
  if (replay) return replay
  const paper = target && requireTarget(store, target)
  const requested = target?.sourceId ? paper?.attachments.find(a => a.sourceId === target.sourceId) : undefined
  if (target?.sourceId && (!requested || !pendingExternal(requested, options))) relinkMismatch()
  const entries = input.input ? parseBibliographyRows(input.input, input.format) : []
  if (entries.length > 1) throw ApiError.badRequest('Choose one edition per PDF')
  const relative = pdf.storage === 'external' ? (op.projectPath?.(pdf.relative) ?? pdf.relative) : undefined
  const bytes = pdf.storage === 'managed' ? decoding(pdf.data) : await external(relative!, signal)
  op.check()
  if (bytes.length > PAPER_PDF_MAX_BYTES) throw new ApiError(413, 'PDF too large', 'TOO_LARGE')
  const hash = fingerprint(bytes)
  if (requested && requested.fingerprint !== hash) relinkMismatch()
  const reuse = !requested && reusableAttachment(store, input, hash, relative)
  const entry = entries[0]
  if (reuse && (!entry || chooseEdition(store, entry, hash).paper.id === reuse.paper.id)) {
    const { paper, source } = reuse
    if (!await originalBytes(store, source, external, signal)) throw ApiError.conflict('Original changed')
    op.check()
    return store.receipt(op.actor, requestId, identity, () => {
      const { id, revision } = store.require(paper.id, paper.revision)
      const { sourceId, quality } = source.attachment
      const hint = retainedParsing(source.attachment, options)
      if (entry) {
        // The candidate set may have changed while rechecking an external file.
        if (chooseEdition(store, entry, hash).paper.id !== id) throw ApiError.conflict('Library changed')
        const item = importOne(store, entry, { target: { id, expectedRevision: revision } })
        return { items: [{ ...item, sourceId, quality, ...hint }] }
      }
      return { items: [{ id, revision, sourceId, quality, outcome: 'unchanged', ...hint }] }
    })
  }
  const name = basename(pdf.storage === 'managed' ? pdf.name : pdf.relative).split(/[\\/]/).pop()!
  const result = await parsePaperPdf(bytes, options, signal)
  op.check()
  if (relative && fingerprint(await external(relative, signal)) !== hash) {
    if (requested) relinkMismatch()
    throw ApiError.conflict('File changed')
  }
  const attachment = describe(result, options, hash, bytes.length, name, relative)
  const metadata = citationSchema.parse({ title: result.title, authors: result.authors })
  op.check()
  return store.receipt(op.actor, requestId, identity, () => {
    const saved = importOne(store, entry ?? { citation: metadata }, {
      labels, attachment, bytes, units: result.units, external: relative, target,
    })
    if (entry && (metadata.title || metadata.authors)) {
      const p = store.require(saved.id)
      const before = JSON.stringify(p)
      if (combineFields(p, metadata, 'pdf')) saved.outcome = 'conflict'
      if (JSON.stringify(p) !== before) saved.revision = store.update(p).revision
    }
    op.check()
    return { items: [saved] }
  })
}

export async function reparsePaper(op: Operation, request: {
  sourceId: string; expectedRevision: string; options: ParseOptions; requestId: string
}) {
  op.check()
  const { store, signal } = op
  const replay = store.replay<{ id: string; sourceId: string; quality: string; revision: string }>(
    op.actor, request.requestId, ['reparse', request],
  )
  if (replay) return replay
  const source = store.source(request.sourceId)
  if (!source) throw ApiError.notFound('Source unavailable')
  store.require(source.id, request.expectedRevision)
  const bytes = await originalBytes(store, source, op.external, signal)
  if (!bytes) throw ApiError.conflict('Original changed')
  op.check()
  const result = await parsePaperPdf(bytes, request.options, signal)
  op.check()
  const { fingerprint: hash, sourceId, name, importedAt } = source.attachment
  const next = {
    ...source.attachment,
    ...describe(result, request.options, hash, bytes.length, name, source.external ?? undefined),
    sourceId, importedAt,
  }
  // Older builds could label an image with a selectable page number as
  // complete. Correct its quality when the same parser and options produced
  // the exact same text, methods and coordinates. Never drop prior evidence.
  const identical = next.revision === source.attachment.revision && next.pageCount === source.attachment.pageCount
  if (source.attachment.count && !identical) {
    const nextPages = new Set(result.units.map(u => u.page))
    // A surviving page number can mask the loss of an entire OCR layer.
    // Also preserve readable pages when improving an already partial PDF.
    const failed = new Set(result.failedPages)
    for (const page of source.attachment.failedPages) failed.delete(page)
    if (!nextPages.size || store.readablePages(request.sourceId).some(page => !nextPages.has(page) || failed.has(page))) {
      throw new ApiError(409, 'Previous text retained', 'REPARSE_INCOMPLETE')
    }
  }
  if (source.external && !await originalBytes(store, source, op.external, signal)) throw ApiError.conflict('Source changed')
  op.check()
  return store.receipt(op.actor, request.requestId, ['reparse', request], () => {
    const paper = store.require(source.id, request.expectedRevision)
    paper.attachments = paper.attachments.map(a => a.sourceId === sourceId ? next : a)
    const receipt = store.update(paper)
    store.publish(source.id, next, result.units, bytes, source.external ?? undefined)
    op.check()
    return { ...receipt, sourceId, quality: next.quality }
  })
}
