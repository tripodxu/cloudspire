import { z } from 'zod/v4'
import { researchIdSchema as id } from '../../../../shared/research.js'
import { ApiError } from '../../../middleware/errorHandler.js'
import { migrationMaintenance } from '../../../migrationMaintenance.js'
import { archiveSchema, boundArchivePart, countArchivedFiles, prepareRecord } from './backup.js'
import type { PaperHost } from './host.js'
import { decoding, parsingRevision, type Operation } from './ingest.js'
import { digestSchema, fingerprint, paperSchema, type Paper } from './model.js'
import type { PaperAccess } from './reading.js'
import { rebindArchivedNotes } from './source.js'

// The small, single-response JSON archive remains readable. For larger
// libraries every line of a JSONL archive fits the same transport limit.
// Recompute the chain from the exact wire objects on restore. It detects
// truncation and reordering, and makes no claim about authorship.
const start = z.strictObject({
  kind: z.literal('start'), version: z.literal(2), scopeId: id,
  count: z.int().min(0).max(10000), merges: archiveSchema.shape.merges,
})
const page = z.discriminatedUnion('kind', [
  start,
  z.strictObject({ kind: z.literal('records'), records: z.array(paperSchema).min(1).max(32) }),
  archiveSchema.shape.files.element.extend({ kind: z.literal('file'), sourceId: id }),
  archiveSchema.shape.parsed.element.extend({ kind: z.literal('parsed') }),
  z.strictObject({ kind: z.literal('finish'), digest: digestSchema }),
])
type Page = z.infer<typeof page>
const cursor = z.strictObject({
  generation: id, scopeId: id, digest: digestSchema, offset: z.int().min(0).max(10000),
  after: id.optional(), pending: id.optional(), files: z.int().min(0).max(10000),
  remainingManaged: z.int().min(0).max(10000),
})
type Cursor = z.infer<typeof cursor>
export const archiveInput = z.strictObject({ cursor: cursor.optional() })
const maxBytes = 2 * 1024 ** 3
const maxParts = 32002

function chain(previous: string, frame: unknown) {
  const text = JSON.stringify(frame)
  const size = Buffer.byteLength(text)
  boundArchivePart(size)
  return { digest: fingerprint(previous + '\n' + text), size: size + 1 }
}

export function archivePart(op: Operation, previous?: Cursor) {
  op.check()
  const { store } = op
  const generation = store.generation()
  const scopeId = store.scopeId
  const count = store.count()
  if (previous && (previous.generation !== generation || previous.scopeId !== scopeId)) {
    throw ApiError.conflict('Library changed during backup')
  }
  const next = {
    ...previous, generation, scopeId, offset: previous?.offset ?? 0, files: previous?.files ?? 0,
    remainingManaged: previous?.remainingManaged ?? 0,
  }
  const emit = (frame: Page) => {
    op.check()
    if (generation !== store.generation()) throw ApiError.conflict('Library changed during backup')
    return { frame, cursor: { ...next, digest: chain(previous?.digest ?? '', frame).digest } }
  }
  if (!previous) {
    if (count > 10000) throw new ApiError(413, 'Too many records', 'TOO_LARGE')
    return emit(start.parse({ kind: 'start', version: 2, count, scopeId, merges: store.mergeRecords() }))
  }
  if (next.offset < count) {
    const records: Paper[] = []
    let size = 0
    for (const key of store.recordIds(count, next.offset, 32)) {
      const record = store.require(key)
      const bytes = Buffer.byteLength(JSON.stringify(record))
      // Leave a large record for a frame of its own before counting any
      // of its attachments. Advancing the cursor here would skip it.
      if (records.length && size + bytes > 512 * 1024) break
      next.files = countArchivedFiles(next.files, record)
      next.remainingManaged += record.attachments.filter(a => !a.revoked && a.storage === 'managed').length
      records.push(record)
      size += bytes
      if (size >= 512 * 1024) break
    }
    next.offset += records.length
    return emit({ kind: 'records', records })
  }
  if (next.offset !== count) throw ApiError.conflict('Incomplete library')
  const item = store.nextManaged(next.after ?? '')
  if (!item) {
    if (previous.pending || next.remainingManaged) throw ApiError.conflict('Original unavailable')
    return { frame: { kind: 'finish' as const, digest: previous.digest } }
  }
  const source = store.source(item.source)
  if (!next.remainingManaged || !source || source.external) throw ApiError.conflict('Missing managed original')
  const { sourceId, fingerprint: hash, count: length, parser, options, revision } = source.attachment
  if (!item.duplicate && !next.pending) {
    const bytes = store.managed(hash)
    if (!bytes || fingerprint(bytes) !== hash) throw ApiError.conflict('Incomplete backup')
    next.pending = sourceId
    return emit({ kind: 'file', sourceId, hash, data: Buffer.from(bytes).toString('base64') })
  }
  if (next.pending && next.pending !== sourceId) throw ApiError.conflict('Attachment changed')
  const units = store.units(sourceId, 0, length)
  if (units.length !== length || parsingRevision(hash, parser, options, units) !== revision) {
    throw ApiError.conflict('Parsed content changed')
  }
  next.remainingManaged--
  next.after = sourceId
  delete next.pending
  return emit({ kind: 'parsed', sourceId, units })
}

const requestSchema = z.discriminatedUnion('cancel', [
  z.strictObject({ requestId: id, index: z.int().min(0).max(maxParts), frame: z.unknown(), cancel: z.literal(false) }),
  z.strictObject({ requestId: id, cancel: z.literal(true) }),
])

type Restored = { count: number; rebind: string[] }
const receiptKey = (index: number, digest: string) => ['restore-part', index, digest]

// One uncommitted database connection per active restore, bound to the same
// desktop session, selection revision and project throughout. No client
// controls database paths. Closing this connection rolls back on every error.
class Restore {
  readonly done: Promise<void>
  private release!: () => void
  private idle?: ReturnType<typeof setTimeout>
  private checksum = ''
  private size = 0
  private records = 0
  private readonly seen = new Set<string>()
  private readonly sources = new Map<string, string>()
  private readonly linked: string[] = []
  private readonly cited = new Set<string>()
  private original?: { sourceId: string; bytes: Uint8Array }
  private readonly commit: () => void
  index = 0
  closed = false

  constructor(
    readonly op: PaperAccess, readonly requestId: string,
    private readonly header: z.infer<typeof start>,
    private readonly remove: () => void,
  ) {
    op.check()
    this.commit = op.store.beginRestore()
    for (const merge of header.merges) op.store.restoreMerge(merge)
    this.done = new Promise<void>(resolve => { this.release = resolve })
    op.signal.addEventListener('abort', this.close, { once: true })
  }

  close = () => {
    if (this.closed) return
    this.closed = true
    this.op.signal.removeEventListener('abort', this.close)
    clearTimeout(this.idle)
    this.remove()
    try { this.op.store.close() } finally { this.release() }
  }

  accept(index: number, frame: unknown, part: Page) {
    this.op.check()
    if (this.closed || index !== this.index || (part.kind === 'start') !== (index === 0)) {
      throw ApiError.conflict('Out of order')
    }
    clearTimeout(this.idle)
    this.idle = setTimeout(this.close, 60_000)
    const { store } = this.op
    if (part.kind === 'finish') {
      if (this.checksum !== part.digest || this.records !== this.header.count || this.sources.size || this.original) {
        throw ApiError.conflict('Incomplete archive')
      }
      for (const key of this.cited) {
        const paper = store.require(key)
        if (rebindArchivedNotes(store, paper, this.header.scopeId)) store.save(paper)
      }
      this.op.check()
      const result = { count: this.records, rebind: this.linked }
      // The acknowledgement is part of this transaction. A dropped
      // response must never require publishing the private data again.
      store.receipt(this.op.actor, this.requestId, receiptKey(index, part.digest), () => result)
      if (!store.committed) throw ApiError.conflict('Restore already applied')
      this.commit()
      return result
    }

    const step = chain(this.checksum, frame)
    this.size += step.size
    if (this.size > maxBytes) throw new ApiError(413, 'Archive too large', 'TOO_LARGE')
    if (this.original && part.kind !== 'parsed') throw ApiError.badRequest('Expected parsed data')
    if (part.kind === 'records') {
      this.records += part.records.length
      if (this.records > this.header.count) throw ApiError.badRequest('Record count changed')
      for (const paper of part.records) {
        prepareRecord(paper, this.header.scopeId, this.seen, this.linked)
        store.save(paper)
        if (paper.notes.some(note => note.links.length)) this.cited.add(paper.id)
        for (const a of paper.attachments) {
          if (!a.revoked) this.sources.set(a.sourceId, paper.id)
        }
      }
      if (this.sources.size + this.linked.length > 10000) throw new ApiError(413, 'Too many files', 'TOO_LARGE')
    }
    if (part.kind === 'file' || part.kind === 'parsed') {
      const owner = this.sources.get(part.sourceId)
      const a = owner && store.require(owner).attachments.find(file => file.sourceId === part.sourceId)
      if (!owner || !a || this.records !== this.header.count) throw ApiError.badRequest('Invalid attachment')
      if (part.kind === 'file') {
        const bytes = decoding(part.data)
        if (part.hash !== a.fingerprint || fingerprint(bytes) !== part.hash) throw ApiError.conflict('Original changed')
        this.original = { sourceId: part.sourceId, bytes }
      } else {
        const bytes = this.original?.bytes ?? store.managed(a.fingerprint)
        const { units } = part
        if (!bytes || this.original && this.original.sourceId !== a.sourceId || bytes.length !== a.size ||
            units.some(u => u.page > a.pageCount) ||
            parsingRevision(a.fingerprint, a.parser, a.options, units) !== a.revision) {
          throw ApiError.conflict('Invalid source archive')
        }
        store.publish(owner, a, units, bytes)
        this.sources.delete(a.sourceId)
        this.original = undefined
      }
    }
    this.checksum = step.digest
    return { next: ++this.index }
  }
}

export class ArchiveRestores {
  private readonly pending = new Map<string, Restore>()

  async accept(host: PaperHost, session: string, revision: string, data: unknown, signal: AbortSignal) {
    const request = requestSchema.parse(data)
    const key = session + ':' + revision
    await host.assertCurrent(session, revision)
    signal.throwIfAborted()
    let job = this.pending.get(key)
    if (job && job.requestId !== request.requestId) throw ApiError.conflict('Another restore is active')
    if (request.cancel === true) {
      job?.close()
      return { cancelled: true }
    }
    try {
      const part = page.parse(request.frame)
      if (!job && part.kind === 'finish') {
        const op = await host.access(session, revision, signal)
        try {
          op.check()
          const saved = op.store.replay<Restored>(op.actor, request.requestId, receiptKey(request.index, part.digest))
          if (!saved) throw ApiError.conflict('Restore unavailable')
          return saved
        } finally {
          op.store.close()
        }
      }
      if (!job) {
        if (request.index || part.kind !== 'start') throw ApiError.conflict('Restore unavailable')
        if (this.pending.size >= 4) throw new ApiError(429, 'Too many restores', 'LIMIT')
        const op = await host.access(session, revision, new AbortController().signal, true)
        try {
          signal.throwIfAborted()
          if (this.pending.has(key)) throw ApiError.conflict('Restore already active')
          job = new Restore(op, request.requestId, part, () => this.pending.delete(key))
        } catch (error) {
          op.store.close()
          throw error
        }
        this.pending.set(key, job)
        void migrationMaintenance.track(job.done)
      }
      const result = job.accept(request.index, request.frame, part)
      if ('count' in result) {
        const owner = job.op.store.ownerId
        job.close()
        host.invalidate(owner)
      }
      return result
    } catch (error) {
      job?.close()
      throw error
    }
  }
}
