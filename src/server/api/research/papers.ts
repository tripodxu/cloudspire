import { z } from 'zod/v4'
import { evidenceRefSchema, researchIdSchema as id, researchQuerySchema } from '../../../shared/research.js'
import { PAPER_TOOL_RESULT_BYTES, paperToolRequestSchema } from '../../../tools/ResearchLibraryTool/input.js'
import { isLocalAccessAuthorized } from '../../localAccessAuth.js'
import type { ApiRequestContext } from '../../remoteBrowserPolicy.js'
import { ApiError, errorResponse } from '../../middleware/errorHandler.js'
import { paperHost, type PaperHost } from '../../services/research/library/host.js'
import { batchSchema, executePaperTool, PaperImports, selectionSchema } from '../../services/research/library/operations.js'
import { BibliographyError, exportSelection } from '../../services/research/library/bibliography.js'
import { importPaper, importSchema, reparsePaper } from '../../services/research/library/ingest.js'
import { ArchiveRestores, archiveInput, archivePart } from '../../services/research/library/archive.js'
import { backupLibrary, restoreLibrary } from '../../services/research/library/backup.js'
import { editBase, editPaper, editSchema, enrichmentSchema, enrichPaper, organizePapers, organizeSchema, revokeAttachment } from '../../services/research/library/edits.js'
import { catalogFilter, digestSchema, exportFormat, noteInput, parseOptions } from '../../services/research/library/model.js'
import { libraryNavigation } from '../../services/research/library/navigation.js'
import { getPaperOcrCapabilities } from '../../services/research/library/pdf.js'
import { originalBytes } from '../../services/research/library/source.js'
import { addNote, annotationRef, catalog, details, editNote, paperHistory, paperOverview, paperRun, readSection, resolvePageWithAnchors, resolveWithAnchor, reviewPicks, selected, type PaperAccess } from '../../services/research/library/reading.js'
import { PAPER_READER_PAGE_SIZE } from '../../services/research/library/textMatch.js'
import { comparePapers, paperReferences } from '../../services/research/library/relationships.js'

const selection = editBase.extend({ module: z.literal('papers'), value: z.boolean() })
const sourceIds = z.array(id).min(1).max(64)
const location = z.union([
  z.strictObject({ ref: evidenceRefSchema }),
  z.strictObject({ refs: z.array(evidenceRefSchema).min(1).max(PAPER_READER_PAGE_SIZE) }),
])
const note = noteInput.extend(editBase.shape)
const noteEdit = editBase.extend({ text: noteInput.shape.text })
const jobs = new PaperImports()
const restores = new WeakMap<PaperHost, ArchiveRestores>()
const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }
const MiB = 1024 * 1024

function reply(value: unknown, status = 200, max = 8 * MiB) {
  const data = JSON.stringify(value)
  if (Buffer.byteLength(data) > max) throw new ApiError(413, 'Narrow the selection', 'TOO_LARGE')
  return new Response(data, { status, headers: { ...headers, 'Content-Type': 'application/json' } })
}

async function body(req: Request, max = MiB): Promise<unknown> {
  if (Number(req.headers.get('Content-Length')) > max) throw new ApiError(413, 'Input too large', 'TOO_LARGE')
  if (!req.headers.get('Content-Type')?.toLowerCase().startsWith('application/json') || !req.body) {
    throw ApiError.badRequest('JSON required')
  }
  const parts: Uint8Array[] = []
  let length = 0
  for await (const part of req.body) {
    req.signal.throwIfAborted()
    length += part.byteLength
    if (length > max) throw new ApiError(413, 'Input too large', 'TOO_LARGE')
    parts.push(part)
  }
  return JSON.parse(Buffer.concat(parts).toString('utf8'))
}

function failure(error: unknown) {
  if (error instanceof ApiError || error instanceof Error && error.name === 'AbortError') return errorResponse(error)
  if (error instanceof BibliographyError && error.code === 'too-large') return errorResponse(new ApiError(413, 'Input too large', 'TOO_LARGE'))
  if (error instanceof z.ZodError || error instanceof SyntaxError || error instanceof BibliographyError || error instanceof RangeError) {
    return errorResponse(ApiError.badRequest('Invalid paper request'))
  }
  // Never forward parser diagnostics, local filesystem paths or private queries.
  return errorResponse(new ApiError(503, 'Paper library unavailable', 'UNAVAILABLE'))
}

/** Internal route only. The server verifies this caller's active SDK token before dispatch. */
export async function handlePaperToolApi(req: Request, caller: string, host = paperHost): Promise<Response> {
  let op: PaperAccess | undefined
  try {
    if (req.method !== 'POST') throw ApiError.notFound('Unknown operation')
    const grant = req.headers.get('X-Paper-Grant') ?? ''
    const input = paperToolRequestSchema.parse(await body(req, 256 * 1024))
    op = await host.toolAccess(caller, grant, req.signal, input.action === 'import')
    const result = await executePaperTool(op, input)
    op.check()
    if (op.store.committed && input.action === 'note' && 'revision' in result && typeof result.revision === 'string') {
      host.invalidate(op.store.ownerId, input.id, { actor: op.actor, revision: result.revision })
    }
    return reply(result, 200, PAPER_TOOL_RESULT_BYTES)
  } catch (error) {
    return failure(error)
  } finally {
    op?.store.close()
  }
}

export async function handlePapersApi(
  req: Request, url: URL, segments: string[], context: ApiRequestContext, host: PaperHost = paperHost,
): Promise<Response> {
  let op: PaperAccess | undefined
  try {
    // Ordinary loopback, remote clients and the SDK bridge do not hold the
    // desktop process credential needed for UI control and private content.
    if (context.requestKind !== 'local-trusted' || context.remoteBrowser || !isLocalAccessAuthorized(req)) {
      throw ApiError.forbidden('Local desktop only')
    }
    const [, , , action, part, sub] = segments
    if (segments.length > 6 || !action) throw ApiError.notFound('Unknown operation')
    const { method } = req
    if (action === 'selection' && part && sub === 'watch' && method === 'GET') {
      const stream = host.watch(id.parse(part), id.parse(url.searchParams.get('revision')), req.signal)
      return new Response(stream, { headers: { ...headers, 'Content-Type': 'application/octet-stream' } })
    }
    if (action === 'selection' && part && !sub) {
      const sessionId = id.parse(part)
      if (method === 'GET') return reply(host.state(sessionId))
      if (method === 'PATCH') {
        const input = selection.parse(await body(req))
        return reply(await host.select(sessionId, input))
      }
      throw ApiError.badRequest('Invalid selection method')
    }
    const session = id.parse(url.searchParams.get('sessionId'))
    const revision = id.parse(url.searchParams.get('revision'))
    if (action === 'restore-part' && method === 'POST' && !part) {
      await host.assertCurrent(session, revision)
      const active = restores.get(host) ?? new ArchiveRestores()
      restores.set(host, active)
      return reply(await active.accept(host, session, revision, await body(req, 52 * MiB), req.signal))
    }
    const writing = method === 'POST' && (action === 'import' || action === 'restore')
    op = await host.access(session, revision, req.signal, writing)
    return await perform({ req, action, part, sub, session, revision, op, host })
  } catch (error) {
    return failure(error)
  } finally {
    op?.store.close()
  }
}

async function perform({ req, action, part, sub, session, revision, op, host }: {
  req: Request; action: string; part?: string; sub?: string; session: string; revision: string
  op: PaperAccess; host: PaperHost
}) {
  const { method } = req
  const { store, actor, signal } = op
  const respond = (data: unknown, max?: number) => {
    op.check()
    return reply(data, 200, max)
  }
  const saved = (data: { id: string; revision: string }) => {
    op.check()
    if (store.committed) host.imported(store.ownerId, [data])
    return reply(data)
  }
  const changed = (data: unknown, editionId?: string) => {
    op.check()
    if (store.committed) host.invalidate(store.ownerId, editionId)
    return reply(data)
  }
  if (action === 'jobs' && part && !sub && (method === 'GET' || method === 'DELETE')) {
    return respond(jobs.get(host, session, revision, id.parse(part), method === 'DELETE'))
  }
  if (method === 'GET' && !part) {
    if (action === 'capabilities') return respond({ ocr: getPaperOcrCapabilities(), indexed: store.index })
    if (action === 'navigation') return respond(await libraryNavigation(op))
    // One legacy edition can exceed the catalog limit. Keep its controls
    // reachable, bounded by the same envelope as an individual archive part.
    return respond(details(op, id.parse(action)), 52 * MiB)
  }
  if (method === 'GET' && action === 'file' && part && !sub) {
    const sourceId = id.parse(part)
    selected(op, sourceId)
    const source = store.source(sourceId)
    const bytes = source && await originalBytes(store, source, op.external, signal)
    if (!bytes) throw ApiError.notFound('PDF unavailable')
    selected(op, sourceId)
    return new Response(new Uint8Array(bytes), { headers: { ...headers, 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment' } })
  }
  if (method === 'DELETE' && !part) {
    const input = editBase.parse(await body(req))
    op.check()
    return changed(store.receipt(actor, input.requestId, ['delete', id.parse(action), input], () =>
      store.remove(action, input.expectedRevision)), action)
  }
  if (method !== 'POST' && method !== 'PATCH') throw ApiError.notFound('Unknown operation')
  const data = await body(req, action === 'import' || action === 'restore' ? 60 * MiB : MiB)
  op.check()
  if (method === 'PATCH') {
    if (!part) return saved(editPaper(op, id.parse(action), editSchema.parse(data)))
    if (part === 'notes' && sub) return changed(await editNote(op, id.parse(action), id.parse(sub), noteEdit.parse(data)), action)
  }
  if (method !== 'POST') throw ApiError.notFound('Unknown operation')
  if (part) {
    const paperId = id.parse(action)
    if (part === 'history' && !sub) {
      const input = z.strictObject({
        expectedRevision: id, kind: z.enum(['notes', 'alternatives']), offset: z.int().min(0).max(5000),
      }).parse(data)
      return respond(paperHistory(op, paperId, input), 52 * MiB)
    }
    if (part === 'notes' && !sub) {
      return changed(await addNote(op, { ...note.parse(data), id: paperId }, 'user'), paperId)
    }
    if (part === 'notes' && sub) {
      const input = editBase.parse(data)
      return changed(store.receipt(actor, input.requestId, ['removeNote', paperId, sub, input], () => {
        const paper = store.require(paperId, input.expectedRevision)
        if (!paper.notes.some(n => n.id === sub)) throw ApiError.notFound('Note unavailable')
        paper.notes = paper.notes.filter(n => n.id !== sub)
        return store.update(paper)
      }), paperId)
    }
    if (part === 'revoke' && sub) return changed(revokeAttachment(op, paperId, id.parse(sub), editBase.parse(data)), paperId)
    if (part === 'enrich' && !sub) {
      const result = await enrichPaper(op, paperId, enrichmentSchema.parse(data))
      if (result.status === 'rate-limited') return reply(result, 429)
      return result.status === 'ok' ? saved(result) : respond(result)
    }
    throw ApiError.notFound('Unknown operation')
  }
  switch (action) {
    case 'catalog':
      return respond(await catalog(op, catalogFilter.parse(data)))
    case 'organize': {
      const result = organizePapers(op, organizeSchema.parse(data))
      op.check()
      if (store.committed) {
        for (const changedId of result.changedIds) host.invalidate(store.ownerId, changedId)
      }
      return reply(result)
    }
    case 'choose': {
      const input = z.strictObject({ requestId: id, picks: selectionSchema }).parse(data)
      return reply(host.choose(session, op, input.picks, input.requestId))
    }
    case 'overview': {
      const { expectedPicks } = z.strictObject({ expectedPicks: selectionSchema.min(1) }).parse(data)
      reviewPicks(op, expectedPicks)
      const page = await paperOverview(op)
      reviewPicks(op, expectedPicks)
      return respond(page)
    }
    case 'figures': {
      // Only the server supplies the discriminator. The strict figures branch
      // rejects image regions, rendering requests and any other tool fields.
      if (!data || typeof data !== 'object' || !('expectedPicks' in data) || 'action' in data) {
        throw ApiError.badRequest('Invalid paper request')
      }
      const { expectedPicks, ...query } = data
      const picks = selectionSchema.min(1).parse(expectedPicks)
      const input = paperToolRequestSchema.parse({ ...query, action: 'figures' })
      reviewPicks(op, picks)
      const page = await executePaperTool(op, input)
      reviewPicks(op, picks)
      return respond(page, PAPER_TOOL_RESULT_BYTES)
    }
    case 'review': {
      const { expectedPicks } = z.strictObject({ expectedPicks: selectionSchema.min(1) }).parse(data)
      return respond(reviewPicks(op, expectedPicks))
    }
    case 'chat': {
      const input = z.strictObject({
        requestId: id, targetSessionId: id, shareWithModel: z.literal(true), expectedPicks: selectionSchema.min(1),
      }).parse(data)
      return reply(await host.allowChat(session, op, input.targetSessionId, input.requestId, input.expectedPicks))
    }
    case 'import': {
      if (data && typeof data === 'object' && 'items' in data) {
        const batch = batchSchema.parse(data)
        return reply(await jobs.start(host, session, revision, batch.requestId, batch.items), 202)
      }
      const input = importSchema.parse(data)
      if (input.pdf) return reply(await jobs.start(host, session, revision, input.requestId, [input]), 202)
      const receipt = await importPaper(op, input)
      op.check()
      if (store.committed) host.imported(store.ownerId, receipt.items)
      return reply(receipt)
    }
    case 'search':
      return respond(await paperRun(op).search('papers', 'paper', researchQuerySchema.parse(data)))
    case 'resolve':
      return respond(await paperRun(op).resolve('papers', z.strictObject({ ref: evidenceRefSchema }).parse(data).ref))
    case 'locate': {
      const request = location.parse(data)
      return respond('refs' in request
        ? await resolvePageWithAnchors(op, request.refs)
        : await resolveWithAnchor(op, request.ref))
    }
    case 'annotate':
      return respond(await annotationRef(op, z.strictObject({
        sourceId: id, unitId: id, start: z.int().nonnegative(), end: z.int().positive(),
      }).parse(data)))
    case 'read':
      return respond(await readSection(op, z.strictObject({
        sourceId: id, section: z.string().max(80).optional(), page: z.int().positive().optional(),
        offset: z.int().nonnegative().optional(), charOffset: z.int().min(0).max(65535).optional(), limit: z.int().min(1).max(20).optional(),
      }).parse(data)))
    case 'references': {
      const input = z.strictObject({ sourceIds, cursor: id.optional() }).parse(data)
      return respond(await paperReferences(op, input.sourceIds, input.cursor))
    }
    case 'compare': {
      const input = z.strictObject({ sourceIds, embedding: z.boolean().default(false) }).parse(data)
      return respond(await comparePapers(op, input.sourceIds, input.embedding))
    }
    case 'export': {
      const input = z.strictObject({ ids: z.array(id).min(1).max(1000), format: exportFormat }).parse(data)
      const papers = new Map(input.ids.map(key => [key, store.require(key)]))
      const output = exportSelection([...papers.values()], input.format)
      const omitted = output.omitted.map(key => ({
        id: key, name: papers.get(key)?.attachments.find(file => !file.revoked)?.name,
      }))
      return respond({ ...output, omitted }, 16 * MiB)
    }
    case 'backup-part':
      return respond(archivePart(op, archiveInput.parse(data).cursor), 52 * MiB)
    case 'backup':
      z.strictObject({}).parse(data)
      return respond(backupLibrary(op), 52 * MiB)
    case 'restore': {
      const input = z.strictObject({ requestId: id, digest: digestSchema, archive: z.unknown() }).parse(data)
      return changed(restoreLibrary(op, input))
    }
    case 'merge': {
      const input = editBase.extend({ id, targetId: id, targetRevision: id }).parse(data)
      return changed(store.receipt(actor, input.requestId, [action, input], () =>
        store.changeWork(input.id, input.targetId, input.expectedRevision, input.targetRevision)))
    }
    case 'undo': {
      const input = z.strictObject({ requestId: id, mergeId: id }).parse(data)
      return changed(store.receipt(actor, input.requestId, [action, input], () => store.undo(input.mergeId)))
    }
    case 'rebuild': {
      const input = z.strictObject({ requestId: id }).parse(data)
      return respond(await store.rebuild(op.check, { actor, requestId: input.requestId }))
    }
    case 'reparse': {
      const input = editBase.extend({ sourceId: id, options: parseOptions }).parse(data)
      const result = await reparsePaper(op, input)
      return changed(result, result.id)
    }
    default:
      throw ApiError.notFound('Unknown operation')
  }
}
