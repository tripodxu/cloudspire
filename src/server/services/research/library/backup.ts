import { z } from 'zod/v4'
import { ApiError } from '../../../middleware/errorHandler.js'
import { researchIdSchema as id, MAX_RESEARCH_UNIT_CHARS } from '../../../../shared/research.js'
import { rebindArchivedNotes } from './source.js'
import { fingerprint, digestSchema, MAX_ARCHIVE_PART_BYTES, paperSchema, type Paper } from './model.js'
import { decoding, parsingRevision, type Operation } from './ingest.js'

const box = z.strictObject({
  x: z.number(), y: z.number(), width: z.number().nonnegative(), height: z.number().nonnegative(),
  start: z.int().nonnegative(), end: z.int().positive(), confidence: z.number().optional(),
})
const unit = z.strictObject({
  unitId: id, text: z.string().min(1).max(MAX_RESEARCH_UNIT_CHARS),
  page: z.int().positive(), paragraph: z.int().positive(), section: z.string().min(1).max(128),
  boxes: z.array(box).max(100000), pageWidth: z.number().positive().optional(),
  pageHeight: z.number().positive().optional(), method: z.enum(['text', 'ocr']).optional(),
}).refine(u => u.unitId === 'page.' + u.page + '.part.' + u.paragraph && u.text.isWellFormed() &&
  u.boxes.every(b => b.end <= u.text.length && b.end > b.start))
export const archiveSchema = z.strictObject({
  version: z.literal(1), scopeId: id, records: z.array(paperSchema).max(10000),
  files: z.array(z.strictObject({ hash: digestSchema, data: z.string() })).max(10000),
  parsed: z.array(z.strictObject({ sourceId: id, units: z.array(unit).max(32768) })).max(10000),
  merges: z.array(z.strictObject({
    id, target: id, original: id, at: z.string(), editions: z.array(id).max(10000), undone: z.literal([0, 1]),
  })).max(10000),
})

export function boundArchivePart(size: number) {
  if (size > MAX_ARCHIVE_PART_BYTES) throw new ApiError(413, 'Archive exceeds limit', 'TOO_LARGE')
}

export function countArchivedFiles(previous: number, paper: Paper) {
  const count = previous + paper.attachments.filter(a => !a.revoked || a.storage === 'external' && a.pendingScope).length
  if (count > 10000) throw new ApiError(413, 'Too many files', 'TOO_LARGE')
  return count
}

export function backupLibrary(op: Operation) {
  op.check()
  return op.store.atomic(() => {
    const store = op.store
    const count = store.count()
    if (count > 10000) throw new ApiError(413, 'Too many records', 'TOO_LARGE')
    boundArchivePart(store.encodedOriginalBytes())
    let totalFiles = 0
    const files = new Map<string, string>()
    const parsed = []
    const records = []
    let size = 0
    for (const paperId of store.recordIds(count)) {
      op.check()
      const paper = store.require(paperId)
      size += Buffer.byteLength(JSON.stringify(paper))
      boundArchivePart(size)
      totalFiles = countArchivedFiles(totalFiles, paper)
      records.push(paper)
      for (const a of paper.attachments) {
        // Never turn another workspace's path or bytes into a portable grant.
        if (a.revoked || a.storage !== 'managed') continue
        if (!files.has(a.fingerprint)) {
          const bytes = store.managed(a.fingerprint)
          if (!bytes || fingerprint(bytes) !== a.fingerprint) throw ApiError.conflict('Incomplete backup')
          size += Math.ceil(bytes.length / 3) * 4
          boundArchivePart(size)
          files.set(a.fingerprint, Buffer.from(bytes).toString('base64'))
        }
        const units = store.units(a.sourceId, 0, a.count)
        size += Buffer.byteLength(JSON.stringify(units))
        boundArchivePart(size)
        if (units.length !== a.count || parsingRevision(a.fingerprint, a.parser, a.options, units) !== a.revision) {
          throw ApiError.conflict('Parsed content changed')
        }
        parsed.push({ sourceId: a.sourceId, units })
      }
    }
    const archive = archiveSchema.parse({
      version: 1, scopeId: store.scopeId, records, parsed,
      files: [...files].map(([hash, data]) => ({ hash, data })), merges: store.mergeRecords(),
    })
    const payload = JSON.stringify(archive)
    boundArchivePart(Buffer.byteLength(payload))
    return { archive, digest: fingerprint(payload) }
  })
}

export function prepareRecord(paper: Paper, from: string, seen: Set<string>, rebind: string[]) {
  if (seen.has(paper.id)) throw ApiError.badRequest('Duplicate edition')
  seen.add(paper.id)
  for (const a of paper.attachments) {
    if (seen.has(a.sourceId)) throw ApiError.badRequest('Duplicate source')
    seen.add(a.sourceId)
    if (a.storage === 'external') {
      if (!a.revoked) a.pendingScope = from
      if (a.pendingScope) rebind.push(a.sourceId)
      a.revoked = true
    } else delete a.pendingScope
  }
}

export function restoreLibrary(op: Operation, request: { archive: unknown; digest: string; requestId: string }) {
  op.check()
  const payload = JSON.stringify(request.archive)
  boundArchivePart(Buffer.byteLength(payload))
  if (fingerprint(payload) !== request.digest) throw ApiError.badRequest('Invalid archive checksum')
  const data = archiveSchema.parse(request.archive)
  const store = op.store
  return store.receipt(op.actor, request.requestId, ['restore', request.digest], () => {
    if (store.count()) throw ApiError.conflict('Restore only into an empty library')
    store.clearOrphanMerges()
    const files = new Map(data.files.map(f => [f.hash, decoding(f.data)]))
    const contents = new Map(data.parsed.map(p => [p.sourceId, p.units]))
    const seen = new Set<string>()
    const rebind: string[] = []
    let totalFiles = 0
    for (const p of data.records) {
      op.check()
      totalFiles = countArchivedFiles(totalFiles, p)
      prepareRecord(p, data.scopeId, seen, rebind)
      store.save(p)
      for (const a of p.attachments) {
        if (a.revoked) continue
        const bytes = files.get(a.fingerprint)
        const units = contents.get(a.sourceId)
        if (!bytes || bytes.length !== a.size || !units || units.some(u => u.page > a.pageCount) ||
            parsingRevision(a.fingerprint, a.parser, a.options, units) !== a.revision) {
          throw ApiError.conflict('Invalid source archive')
        }
        store.publish(p.id, a, units, bytes)
      }
    }
    for (const merge of data.merges) store.restoreMerge(merge)
    for (const p of data.records) {
      op.check()
      if (rebindArchivedNotes(store, p, data.scopeId)) store.save(p)
    }
    op.check()
    return { count: store.count(), rebind }
  })
}
