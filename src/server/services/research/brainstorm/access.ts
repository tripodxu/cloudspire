import { resolveResearchSelection, type ResearchSelection } from '../../../../shared/research.js'
import { brainstormGuide } from '../../../../tools/ResearchBrainstormTool/skill.js'
import { areWorkflowsEnabled } from '../../../../utils/workflows/enabled.js'
import { ApiError } from '../../../middleware/errorHandler.js'
import { migrationMaintenance } from '../../../migrationMaintenance.js'
import { fingerprint } from './artifacts.js'
import { localTrialFor, type RunInput, type SelectionView, type SourceLoss } from './contracts.js'
import { denied, type Project } from './project.js'
import { sourceFingerprint, type SourceContext, type SourceGrant, type SourcePorts } from './sources.js'

export function off(sessionId: string): SelectionView {
  return {
    version: 1, sessionId, revision: 'off', selection: resolveResearchSelection(undefined),
    available: areWorkflowsEnabled() ? ['brainstorm'] : [], recent: [],
  }
}

/** A connection to the explicitly enabled desktop owns all volatile data. */
export class Access {
  readonly controller = new AbortController()
  readonly revision = crypto.randomUUID()
  readonly selection: ResearchSelection
  readonly owner: string
  private readonly grants: SourceGrant[] = []
  private readonly expire: ReturnType<typeof setTimeout>
  private heartbeat?: ReturnType<typeof setInterval>
  private stream?: ReadableStreamDefaultController<Uint8Array>

  constructor(
    readonly sessionId: string, readonly requestId: string, readonly project: Project, readonly ports: SourcePorts,
    private readonly authorized: () => boolean, private readonly onClose: () => void,
    private readonly removeTasks: (kind: SourceLoss['kind'], id?: string) => string[],
  ) {
    if (!project.projectKey || !project.scopeId || !project.principal) denied()
    this.owner = fingerprint(project.principal, project.projectKey, project.scopeId, sessionId)
    this.selection = resolveResearchSelection({ ...project.selection, version: 1, brainstorm: true })
    for (const kind of ['paper', 'github'] as const) {
      if (kind === 'paper' ? !this.selection.papers || !ports.paperHost : !this.selection.github || !ports.githubHost) continue
      const grant = ports.grant?.(kind, sessionId)
      if (!grant) continue
      if (grant.kind !== kind || grant.sessionId !== sessionId || grant.projectKey !== project.projectKey ||
        grant.principal !== project.principal || grant.signal.aborted) denied()
      // A subscription may change visibility or generation without changing its opaque ID.
      // Retain the exact choices shown to the human, including the original revocation signal.
      this.grants.push(grant.kind === 'paper'
        ? { ...grant, expectedPicks: grant.expectedPicks.map(row => ({ ...row })),
            editions: grant.editions?.map(row => ({ ...row })) }
        : { ...grant, subscriptions: grant.subscriptions.map(row => ({ ...row })) })
    }
    this.expire = setTimeout(this.close, 30_000)
    this.expire.unref?.()
    const listener = { once: true, signal: this.controller.signal }
    project.signal?.addEventListener('abort', this.close, listener)
    for (const grant of this.grants) {
      grant.signal.addEventListener('abort', () => this.lose(grant.kind), listener)
      if (grant.kind === 'github') {
        for (const { signal, sourceId } of grant.subscriptions) {
          signal?.addEventListener('abort', () => this.lose('github', sourceId), listener)
        }
      }
    }
  }

  // The desktop connection owns many runs. A revoked source is not a revocation
  // of a separate, local-only run or of another subscription in this session.
  lose(kind: SourceLoss['kind'], id?: string) {
    if (this.controller.signal.aborted) return
    if (kind !== 'run') {
      const index = this.grants.findIndex(grant => grant.kind === kind)
      const grant = this.grants[index]
      if (!grant) return
      if (grant.kind === 'github' && id) {
        grant.subscriptions = grant.subscriptions.filter(row => row.sourceId !== id)
      } else this.grants.splice(index, 1)
    }
    // Before ready, a PATCH receipt may already be on its way. Do not accept
    // an unseen change to the user's choices during the watch handshake.
    if (!this.stream) return this.close()
    try {
      const runs = this.removeTasks(kind, id)
      const notice: SourceLoss = { type: 'source-revoked', kind, sourceId: kind === 'github' ? id : undefined, runs }
      this.stream.enqueue(new TextEncoder().encode(JSON.stringify(notice) + '\n'))
    } catch { this.close() }
  }

  get connected() { return !!this.stream }

  current = () => {
    try {
      return !this.controller.signal.aborted && !migrationMaintenance.isActive && this.selection.brainstorm &&
        !this.project.signal?.aborted && this.authorized() && this.project.current()
    } catch { return false }
  }

  guard() {
    if (this.current() && areWorkflowsEnabled()) return
    this.close()
    denied()
  }

  async renew() {
    this.guard()
    if (this.project.renew && !await this.project.renew().catch(() => false)) {
      this.close()
      denied()
    }
    this.guard()
  }

  close = () => {
    if (this.controller.signal.aborted) return
    clearTimeout(this.expire)
    clearInterval(this.heartbeat)
    this.controller.abort()
    this.onClose()
    try { this.stream?.close() } catch { /* already disconnected */ }
    this.stream = undefined
  }

  watch(signal: AbortSignal) {
    this.guard()
    if (this.stream) throw ApiError.conflict('Already connected')
    signal.throwIfAborted()
    return new ReadableStream<Uint8Array>({
      start: controller => {
        clearTimeout(this.expire)
        this.stream = controller
        controller.enqueue(new TextEncoder().encode('{"type":"ready"}\n'))
        signal.addEventListener('abort', this.close, { once: true, signal: this.controller.signal })
        this.heartbeat = setInterval(() => {
          try {
            this.guard()
            if ((controller.desiredSize ?? 0) < -4) return this.close()
            controller.enqueue(Uint8Array.of(10))
          } catch { this.close() }
        }, 5000)
        this.heartbeat.unref?.()
      },
      cancel: this.close,
    })
  }

  async view(recent: SelectionView['recent']): Promise<SelectionView> {
    const guide = await brainstormGuide()
    this.guard()
    const result: SelectionView = {
      version: 1, sessionId: this.sessionId, revision: this.revision,
      selection: this.selection, available: ['brainstorm'], guide, recent, localTrialVersion: 1, treeVersion: 1,
    }
    for (const grant of this.grants) {
      if (grant.kind === 'paper' && grant.expectedPicks.length) {
        result.papers = { revision: grant.revision, expectedPicks: grant.expectedPicks.map(
          ({ id, revision, sourceId, sourceRevision }) => ({ id, revision, sourceId, sourceRevision }),
        ) }
        result.available.push('papers')
      } else if (grant.kind === 'github' && grant.subscriptions.length) {
        result.github = {
          revision: grant.revision, epoch: grant.epoch,
          subscriptions: grant.subscriptions.map(({ sourceId, label, visibility }) =>
            ({ id: sourceId, label: label || sourceId, private: visibility === 'private' })),
        }
        result.available.push('github')
      }
    }
    const model = this.project.model
    if (model) result.model = { id: model.id, label: model.label }
    return result
  }

  context(input: RunInput, signal = this.controller.signal): SourceContext {
    localTrialFor(input)
    const { chosen, model } = input
    if ((model && this.project.model?.id !== model.id) ||
      (chosen.papers && !this.grants.some(g => g.kind === 'paper')) ||
      (chosen.github?.sourceIds.length && !this.grants.some(g => g.kind === 'github'))) denied()
    const context: SourceContext = {
      sessionId: this.sessionId, projectKey: this.project.projectKey, principal: this.project.principal,
      selection: this.selection, chosen, current: this.current, signal,
    }
    const displayed = { ...this.ports, grant: (kind: SourceGrant['kind']) => this.grants.find(g => g.kind === kind) }
    try {
      if (sourceFingerprint(displayed, context) === sourceFingerprint(this.ports, context)) return context
    } catch { /* revoked, reordered or no longer owned */ }
    throw ApiError.conflict('Source selection changed')
  }
}
