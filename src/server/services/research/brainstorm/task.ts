import type { WorkflowJournalSnapshot } from '../../../../utils/workflows/journal.js'
import { ApiError } from '../../../middleware/errorHandler.js'
import { migrationMaintenance } from '../../../migrationMaintenance.js'
import type { Access } from './access.js'
import { createArtifacts, fingerprint } from './artifacts.js'
import { recoverUsage } from './budget.js'
import type { Original, ReviewInput, RunInput, RunView } from './contracts.js'
import { denied } from './project.js'
import { type Receipts, receiptView } from './receipts.js'
import {
  materialFingerprint, sourceFingerprint, withSources, type SourceContext,
} from './sources.js'
import { executeBrainstorm, initialView, workflowPermissions } from './workflow.js'

type Row = ReturnType<Receipts['get']>

/** A new permission revision may authorize the same material, never a different model or budget. */
export function identify(access: Access, input: RunInput) {
  const context = access.context(input)
  try {
    return {
      authorization: sourceFingerprint(access.ports, context),
      binding: fingerprint(materialFingerprint(access.ports, context), input.question, input.language,
        input.materials, input.model, input.strategy, input.budget,
        ...(input.paperOverview ? ['paper-overview'] : []), ...(input.githubOverview ? ['github-overview'] : []),
        ...(input.exploration ? ['exploration', input.exploration.directions] : [])),
    }
  } catch { return denied() }
}

export class BrainstormTask {
  readonly view: RunView
  private readonly controller = new AbortController()
  private readonly deadline: ReturnType<typeof setTimeout>
  private evidence?: string
  private requests: number
  private started = false
  private published = false
  private announced = false
  private readonly context: SourceContext

  constructor(
    readonly access: Access, private readonly db: Receipts, private readonly row: Row,
    readonly input: RunInput, readonly authorization: string,
    readonly journal: WorkflowJournalSnapshot = { results: new Map(), started: new Map() },
    readonly onTreeUpdate?: (view: RunView) => void,
  ) {
    this.view = initialView(row.runId, input, receiptView(row).usage)
    this.evidence = row.evidence ?? undefined
    this.requests = row.networkRequests
    this.context = access.context(input, AbortSignal.any([access.controller.signal, this.controller.signal]))
    this.context.onRevalidation = () => {
      this.view.usage.networkRequests = ++this.requests
      this.save()
    }
    this.context.current = this.current
    this.deadline = setTimeout(() => this.stop('deadline'), Math.max(0, row.deadline - Date.now()))
    this.deadline.unref?.()
  }

  private current = () => {
    try {
      return !this.context.signal.aborted && this.access.current() &&
        (this.view.status !== 'running' || Date.now() < this.row.deadline) &&
        sourceFingerprint(this.access.ports, this.context) === this.authorization
    } catch { return false }
  }

  private save() {
    this.db.save(this.view, this.row.lease, this.evidence)
  }

  get resumable() {
    return (this.view.status === 'stopped' || this.view.status === 'failed') && Date.now() < this.row.deadline
  }

  start() {
    this.started = true
    migrationMaintenance.track(this.run()).catch(() => this.access.close())
  }

  private publish() {
    if (!this.started || this.published || this.view.status === 'running') return
    this.published = true
    this.onTreeUpdate?.(this.view)
  }

  private async run() {
    try {
      // A private withSource may perform online verification before entering its callback.
      if (!workflowPermissions().search) {
        this.view.status = 'failed'
        this.view.reasons = ['not-authorized']
        this.save()
        return
      }
      const result = await withSources(this.access.ports, this.context, readers =>
        executeBrainstorm({
          runId: this.row.runId, input: this.input, selection: this.access.selection,
          scopeId: this.access.project.scopeId, signal: this.context.signal, current: this.current,
          model: this.access.project.model, readers, journal: this.journal,
          prior: receiptView(this.row).usage,
          renew: () => this.access.renew(),
          evidenceSnapshot: digest => {
            if (!this.current() || (this.evidence && digest !== this.evidence)) {
              this.access.lose('run', this.row.runId)
              denied()
            }
            this.evidence = digest
            this.save()
          },
          checkpoint: next => {
            if (this.view.status !== 'running' || this.context.signal.aborted) return
            // On each physical call, the durable precharge must succeed before transport starts.
            Object.assign(this.view, next)
            this.view.usage.networkRequests = this.requests
            this.save()
            if (!this.announced && this.input.exploration?.directions.length === 0 && this.view.exploration?.length) {
              this.announced = true
              this.onTreeUpdate?.(this.view)
            }
          },
        }),
      )
      if (this.view.status !== 'running') return
      if (Date.now() >= this.row.deadline) return this.stop('deadline')
      if (!this.current() || result.reasons.includes('stale')) return this.access.lose('run', this.row.runId)
      result.usage.networkRequests = this.requests
      this.db.save(result, this.row.lease, this.evidence)
      Object.assign(this.view, result)
    } catch {
      if (this.view.status !== 'running') return
      if (Date.now() >= this.row.deadline) return this.stop('deadline')
      if (!this.current() || this.input.chosen.github?.sourceIds.length || this.input.chosen.papers) {
        this.access.lose('run', this.row.runId)
        return
      }
      this.view.status = 'failed'
      this.view.usage = recoverUsage(this.view.usage)
      this.view.reasons = ['unavailable']
      this.save()
    } finally {
      clearTimeout(this.deadline)
      this.publish()
    }
  }

  stop(reason: 'deadline' | 'cancelled' | 'interrupted', requestId?: string) {
    const intent = fingerprint('stop', this.row.runId)
    if (this.view.status !== 'running') {
      if (requestId) this.db.command(this.access.owner, requestId, intent)
      return
    }
    const next: RunView = { ...this.view, status: 'stopped', reasons: [reason], usage: recoverUsage(this.view.usage) }
    if (requestId) {
      try {
        if (!this.db.saveCommand(this.access.owner, requestId, intent, next, this.row.lease)) return
      } catch (error) {
        // Loss of storage or the writer lease must not leave a paid operation running.
        this.access.close()
        throw error
      }
    }
    clearTimeout(this.deadline)
    Object.assign(this.view, next)
    this.controller.abort()
    if (!requestId) {
      try { this.save() } catch { this.access.close() }
    }
    // The session can close the project DB before an uncooperative model returns.
    // Publish the durable stop immediately and never write from that late callback.
    this.publish()
  }

  revoke() {
    clearTimeout(this.deadline)
    this.view.status = 'revoked'
    this.view.reasons = ['stale']
    this.view.usage = recoverUsage(this.view.usage)
    this.dispose()
    this.save()
  }

  dispose() {
    try { this.stop('interrupted') } finally {
      this.publish()
      this.controller.abort()
      this.journal.results.clear()
      this.journal.started.clear()
      delete this.view.report
      delete this.view.exploration
    }
  }

  /** Resolve only stored references. A caller cannot select arbitrary units or edit evidence. */
  async read(signal: AbortSignal, digest?: string): Promise<Original | undefined> {
    if (!this.view.report) {
      if (digest) throw ApiError.notFound('No report')
      return
    }
    if (!workflowPermissions().verify) {
      this.access.close()
      denied()
    }
    const evidence = this.view.report.evidence
    const selected = digest ? evidence.filter(q => q.ref.digest === digest) : evidence
    if (digest && selected.length !== 1) throw ApiError.notFound('Unknown reference')
    const lifetime = AbortSignal.any([signal, this.context.signal])
    const local = createArtifacts(this.access.project.scopeId, this.input.materials, this.access.selection, lifetime)
    try {
      const result = await withSources(this.access.ports, { ...this.context, signal: lifetime }, async readers => {
        for (const { ref, quote, title } of selected) {
          const owner = ref.kind === 'artifact' ? local : readers
          if (digest) {
            const original = await owner.original(ref)
            if (!original || original.slice(ref.start, ref.end) !== quote) denied()
            const github = ref.kind === 'github' ? await readers.githubAnchor?.(ref) : undefined
            return { ref, quote, title, original, ...(github && { github }) }
          }
          const resolved = await owner.resolve(ref)
          if (resolved.status !== 'verified' || resolved.quote !== quote) denied()
        }
      })
      if (!this.current()) denied()
      return result
    } catch {
      signal.throwIfAborted()
      this.access.guard()
      if (this.view.status !== 'revoked') this.access.lose('run', this.row.runId)
      throw ApiError.conflict('Source changed')
    }
  }

  review(input: ReviewInput) {
    const intent = fingerprint('review', this.row.runId, input)
    if (this.db.replay(this.access.owner, input.requestId, intent)) return
    const item = this.view.report?.candidates.find(c => c.id === input.candidateId)
    if (!item || this.view.revision !== input.expectedRevision) throw ApiError.conflict('Report changed')
    const next = { ...this.view, revision: this.view.revision + 1 }
    if (!this.db.saveCommand(this.access.owner, input.requestId, intent, next, this.row.lease)) return
    item.decision = input.decision
    item.statement = input.statement
    item.edited = item.original !== item.statement
    if (item.edited || item.decision === 'reject') delete item.trialDraft
    this.view.revision = next.revision
  }
}
