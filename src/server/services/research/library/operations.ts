import { z } from 'zod/v4'
import { randomUUID } from 'node:crypto'
import { ApiError } from '../../../middleware/errorHandler.js'
import { migrationMaintenance } from '../../../migrationMaintenance.js'
import { researchIdSchema as id } from '../../../../shared/research.js'
import { type PaperToolRequest } from '../../../../tools/ResearchLibraryTool/input.js'
import { importRecords, importPaper, importSchema, type PdfImport } from './ingest.js'
import { type PaperAccess, addNote, discoverPapers, paperRun, selected, selectedCatalog, visibleNotes, readSection, resolveWithAnchor } from './reading.js'
import { figureEvidence } from './figures.js'
import { inspectFigure } from './figureImage.js'
import { fingerprint } from './model.js'
import { type PaperHost } from './host.js'
import { comparePapers, paperReferences, relatedPapers } from './relationships.js'
import { exportSelection } from './bibliography.js'

export const selectionSchema = z.array(z.strictObject({
  id, revision: id, sourceId: id, sourceRevision: id.optional(),
})).max(64)

export const batchSchema = z.strictObject({
  requestId: id, items: z.array(importSchema).min(1).max(100),
}).refine(value => new Set(value.items.map(i => i.requestId)).size === value.items.length)

export async function executePaperTool(op: PaperAccess, input: PaperToolRequest) {
  op.check()
  switch (input.action) {
    case 'catalog':
      return selectedCatalog(op, input)
    case 'search': {
      const { action: _action, ...query } = input
      return paperRun(op).search('papers', 'paper', query)
    }
    case 'discover':
      return discoverPapers(op, input)
    case 'figures':
      return figureEvidence(op, input)
    case 'inspectFigure':
      return inspectFigure(op, input)
    case 'resolve': {
      const result = await resolveWithAnchor(op, input.ref)
      if (result.status !== 'verified') return result
      const { workId } = selected(op, result.ref.sourceId).paper
      const { page, paragraph, section, method, minOcrConfidence } = result.anchor
      return { status: result.status, ref: result.ref, quote: result.quote, workId, page, paragraph, section, method, minOcrConfidence }
    }
    case 'read':
      return readSection(op, input)
    case 'notes':
    case 'note': {
      const pick = op.picks.find(s => s.id === input.id)
      if (!pick) throw ApiError.notFound('Paper unavailable')
      const { paper } = selected(op, pick.sourceId)
      if (input.action === 'notes') return visibleNotes(op, paper, input.offset, input.limit)
      return addNote(op, input, 'agent')
    }
    case 'related':
      return relatedPapers(op, input.sourceIds)
    case 'compare':
      return comparePapers(op, input.sourceIds)
    case 'references':
      return paperReferences(op, input.sourceIds, input.cursor)
    case 'export':
      return exportSelection(input.sourceIds.map(s => selected(op, s).paper), input.format)
    case 'import':
      // A write can add a new record but never return information about an
      // existing unselected item or expand the set the tool can subsequently read.
      importRecords(op, input, true)
      return { accepted: true, selectionChanged: false }
  }
}

type ItemReceipt = Awaited<ReturnType<typeof importPaper>>['items'][number]
type ImportJob = {
  id: string; key: string; digest: string
  status: 'running' | 'completed' | 'cancelled' | 'failed'
  controller: AbortController
  total: number
  results: Array<{ index: number; items?: ItemReceipt[]; error?: string }>
}

// No daemon or task scheduler. One bounded user-initiated operation at a time
// per open library. Completed items are committed independently for safe retry.
export class PaperImports {
  private jobs = new WeakMap<PaperHost, Map<string, ImportJob>>()

  private view(job: ImportJob) {
    const { id, status, total, results } = job
    return { id, status, total, results }
  }

  async start(host: PaperHost, session: string, revision: string, requestId: string, items: PdfImport[]) {
    const key = session + ':' + revision + ':' + requestId
    const digest = fingerprint(JSON.stringify(items))
    const jobs = this.jobs.get(host) ?? new Map<string, ImportJob>()
    this.jobs.set(host, jobs)
    for (const job of jobs.values()) {
      if (job.key === key) {
        if (job.digest !== digest) throw ApiError.conflict('Import request changed')
        return this.view(job)
      }
      if (job.status === 'running' && job.key.startsWith(session + ':')) throw ApiError.conflict('Import in progress')
    }
    if (jobs.size >= 64) {
      for (const [id, job] of jobs) {
        if (job.status !== 'running') { jobs.delete(id); break }
      }
      if (jobs.size >= 64) throw new ApiError(429, 'Import capacity reached', 'LIMIT')
    }
    const job: ImportJob = {
      id: randomUUID(), key, digest, total: items.length, results: [], status: 'running', controller: new AbortController(),
    }
    jobs.set(job.id, job)
    const work = async () => {
      let op: PaperAccess | undefined
      try {
        for (const [index, input] of items.entries()) {
          await new Promise<void>(resolve => setImmediate(resolve))
          op = await host.access(session, revision, job.controller.signal, true)
          try {
            const result = await importPaper(op, input)
            if (op.store.committed) host.imported(op.store.ownerId, result.items)
            job.results.push({ index, items: result.items })
          } catch (error) {
            op.check()
            job.results.push({ index, error: error instanceof ApiError ? error.code : 'UNAVAILABLE' })
          }
          op.store.close()
          op = undefined
        }
        job.status = 'completed'
      } catch {
        job.status = op?.signal.aborted || job.controller.signal.aborted ? 'cancelled' : 'failed'
      } finally {
        op?.store.close()
      }
    }
    void migrationMaintenance.track(work())
    return this.view(job)
  }

  get(host: PaperHost, session: string, revision: string, jobId: string, cancel: boolean) {
    const job = this.jobs.get(host)?.get(jobId)
    if (!job || !job.key.startsWith(session + ':' + revision + ':')) throw ApiError.notFound('Import unavailable')
    if (cancel && job.status === 'running') job.controller.abort()
    return this.view(job)
  }
}
