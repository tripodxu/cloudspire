import { resolveResearchSelection, type EvidenceRef, type ResearchPage } from '../../../../shared/research.js'
import type { GitHubToolInput } from '../../../../tools/GitHubIntelligenceTool/schema.js'
import { ApiError } from '../../../middleware/errorHandler.js'
import { reviewBudget } from './budget.js'
import { changeSchema, hash, invalid, parse, repoName, unavailable } from './domain.js'
import { agentEvents, githubReader, publicActivityOverview, resolve, type AuthorizedSource, type View } from './operations.js'
import { GitHubGrant, projectForSession } from './scope.js'
import { GitHubSession, type Register } from './session.js'
import { hostRuntime, type GitHubRuntime } from './transport.js'
import type { AgentInfo, ControlState, ModelEstimate, ReviewLimits } from './types.js'

export type ClientScope = { sessionId: string; revision: string; epoch: string }
type Intent = { requestId: string; expectedRevision: string; module: 'github'; value: boolean }
type AgentBridge = Pick<typeof import('./agent.js'), 'openGitHubAgent' | 'consumeGitHubApproval'>
type Borrowed = AuthorizedSource & {
  overview?(signal: AbortSignal): Promise<ResearchPage>
  locate(ref: EvidenceRef, signal: AbortSignal): Promise<{ host: string; repo: string; url: string; sha?: string }>
}
type Options = {
  runtime?: GitHubRuntime
  project?: typeof projectForSession
  register?: Register
  bridge?: AgentBridge
}

function conflict(): never { throw ApiError.conflict('GitHub selection changed') }

// Only a trusted, connected renderer can grant access. These choices are never
// restored from a session, a subscription, a scheduled task or the model.
export class GitHubHost {
  private readonly sessions = new Map<string, GitHubSession>()
  private readonly disabled = new Map<string, string>()
  private readonly receipts = new Map<string, { intent: string; revision: string }>()
  private readonly opening = new Map<GitHubSession, AbortController>()

  constructor(private readonly options: Options = {}) {}

  state(sessionId: string): ControlState {
    const session = this.sessions.get(sessionId)
    if (session) {
      try { session.grant.guard() } catch { session.grant.revoke() }
    }
    const current = this.sessions.get(sessionId)
    return {
      version: 1, sessionId, available: ['github'],
      selection: current?.grant.selection ?? resolveResearchSelection(undefined),
      revision: current?.grant.revision ?? this.disabled.get(sessionId) ?? 'off',
      ...(current ? { access: current.state() } : {}),
    }
  }

  async select(sessionId: string, input: Intent, authorized: () => boolean, signal: AbortSignal) {
    if (!authorized() || input.module !== 'github' || typeof input.value !== 'boolean') invalid()
    signal.throwIfAborted()
    const state = this.state(sessionId)
    const key = hash(sessionId, input.requestId)
    const receipt = this.receipts.get(key)
    if (receipt) {
      if (receipt.intent !== hash(input) || receipt.revision !== state.revision) conflict()
      return state
    }
    if (input.expectedRevision !== state.revision) conflict()
    if (!input.value) {
      this.sessions.get(sessionId)?.grant.revoke()
    } else if (!state.selection.github) {
      const project = await (this.options.project ?? projectForSession)(sessionId)
      signal.throwIfAborted()
      if (!authorized() || !project.current() || this.state(sessionId).revision !== input.expectedRevision) conflict()
      const grant = new GitHubGrant(sessionId, project, authorized)
      const session = new GitHubSession(grant, this.options.runtime ?? hostRuntime, this.options.register,
        (owner, id, generation) => {
          for (const active of this.sessions.values()) active.invalidateSource(owner, id, generation)
        })
      this.sessions.set(sessionId, session)
      this.disabled.delete(sessionId)
      grant.controller.signal.addEventListener('abort', () => {
        if (this.sessions.get(sessionId) !== session) return
        this.sessions.delete(sessionId)
        if (this.disabled.size >= 256) this.disabled.delete(this.disabled.keys().next().value!)
        this.disabled.set(sessionId, crypto.randomUUID())
      }, { once: true })
    }
    const result = this.state(sessionId)
    if (this.receipts.size >= 512) this.receipts.delete(this.receipts.keys().next().value!)
    this.receipts.set(key, { intent: hash(input), revision: result.revision })
    return result
  }

  sourceGrant(sessionId: string) {
    return this.sessions.get(sessionId)?.sourceGrant()
  }

  revoke(sessionId: string) {
    this.sessions.get(sessionId)?.grant.revoke()
  }

  closeAll() {
    for (const session of this.sessions.values()) session.grant.revoke()
  }

  watch(sessionId: string, revision: string, signal: AbortSignal) {
    const session = this.sessions.get(sessionId)
    if (!session || session.grant.revision !== revision) unavailable()
    return session.grant.watch(signal)
  }

  session(scope: ClientScope) {
    const session = this.sessions.get(scope.sessionId)
    if (!session || session.grant.revision !== scope.revision) unavailable()
    session.check(scope.epoch)
    return session
  }

  // 06 receives a read-only capability, scoped to the callback lifetime.
  async withSource<T>(scope: ClientScope, sourceIds: readonly string[], signal: AbortSignal,
    read: (access: Borrowed, lifetime: AbortSignal) => Promise<T>) {
    if (!sourceIds.length || sourceIds.length > 64) invalid()
    const session = this.session(scope)
    const ids = [...new Set(sourceIds)]
    return session.borrow(ids, signal, async lifetime => {
      // A consumer may await other sources. Hold neither the database nor an
      // account lock during that time, and never reuse a previous credential check.
      const generations = await session.view(lifetime, ids, view => view.selected.map(sub => sub.generation))
      const use = <R>(caller: AbortSignal, action: (view: View) => Promise<R>) =>
        session.view(AbortSignal.any([lifetime, caller]), ids, view => {
          if (view.selected.some((sub, i) => sub.generation !== generations[i])) unavailable()
          return action(view)
        })
      const source: AuthorizedSource['source'] = {
        kind: 'github',
        readUnit: (key, caller) => use(caller, view => githubReader(view).source.readUnit(key, view.signal)),
        search: (query, caller) => use(caller, view => githubReader(view).source.search(query, view.signal)),
      }
      const locate: Borrowed['locate'] = (ref, caller) => use(caller, async view => {
        if (!ids.includes(ref.sourceId)) unavailable()
        const result = await resolve(view, ref)
        if (result.status !== 'verified') unavailable()
        const event = view.store.event(ref.sourceId, ref.unitId)
        if (!event || event.revision !== ref.revision || !repoName(event.repo)) unavailable()
        const host = session.state().host
        const url = new URL(result.url)
        if (url.protocol !== 'https:' || url.host !== host || url.username || url.password || url.search ||
          !(url.pathname === '/' + event.repo || url.pathname.startsWith('/' + event.repo + '/'))) unavailable()
        return { host, repo: event.repo, url: url.href, sha: event.sha }
      })
      const overview = session.state().mode === 'private' ? undefined
        : (caller: AbortSignal) => use(caller, async view => publicActivityOverview(view))
      return read({ scopeId: session.grant.project.scopeId, sourceIds: [...ids], source, locate, overview }, lifetime)
    })
  }

  async openAgent(scope: ClientScope, sourceIds: string[], privateConsent: boolean, limits: ReviewLimits, signal: AbortSignal): Promise<AgentInfo> {
    const session = this.session(scope)
    if (session.agent || this.opening.has(session)) conflict()
    if ((session.state().mode === 'private') !== privateConsent) throw ApiError.forbidden('Confirm scope')
    const cancel = new AbortController()
    const lifetime = AbortSignal.any([session.accessSignal, cancel.signal])
    const budget = reviewBudget(session.grant.project.scopeId, session.grant.selection, lifetime, limits)
    this.opening.set(session, cancel)
    const abort = () => cancel.abort()
    signal.addEventListener('abort', abort, { once: true })
    try {
      signal.throwIfAborted()
      const bridge = this.options.bridge ?? await import('./agent.js')
      const sources = [...new Set(sourceIds)]
      const authorize = async (turn: AbortSignal) => {
        try {
          const task = AbortSignal.any([lifetime, turn])
          task.throwIfAborted()
          const current = session.agent
          if (!current || current.cancel !== cancel) unavailable()
          session.check(scope.epoch)
          if (current.sources.length) await session.view(task, current.sources, () => {})
          session.check(scope.epoch)
        } catch (error) {
          if (!turn.aborted && session.agent?.cancel === cancel) session.stopAgent()
          throw error
        }
      }
      const open = () => bridge.openGitHubAgent(scope.sessionId, lifetime, authorize)
      const info = sources.length ? await session.view(lifetime, sources, open, true) : await open()
      lifetime.throwIfAborted()
      session.check(scope.epoch)
      session.agent = { sessionId: info.sessionId, sources, cancel, budget, authorize }
      return info
    } catch (error) {
      cancel.abort()
      throw error
    } finally {
      signal.removeEventListener('abort', abort)
      this.opening.delete(session)
    }
  }

  async admit(caller: string, signal: AbortSignal, estimate: ModelEstimate) {
    const session = [...this.sessions.values()].find(s => s.agent?.sessionId === caller)
    const agent = session?.agent
    if (!session || !agent) unavailable()
    const task = AbortSignal.any([signal, agent.cancel.signal])
    task.throwIfAborted()
    try {
      agent.budget.check(estimate)
      await agent.authorize(task)
      task.throwIfAborted()
      if (session.agent !== agent) unavailable()
      agent.budget.admit(estimate)
    } finally {
      if (session.agent === agent) session.grant.send({ type: 'meter', meter: agent.budget.meter(caller) })
    }
  }

  stopAgent(scope: ClientScope) {
    const session = this.session(scope)
    this.opening.get(session)?.abort()
    session.stopAgent()
  }

  async tool(caller: string, requestId: string, input: GitHubToolInput, signal: AbortSignal) {
    signal.throwIfAborted()
    const session = [...this.sessions.values()].find(s => s.agent?.sessionId === caller)
    const agent = session?.agent
    if (!session || !agent) unavailable()
    const epoch = session.epoch
    session.check(epoch)
    const bridge = this.options.bridge ?? await import('./agent.js')
    const turn = bridge.consumeGitHubApproval(caller, requestId, input)
    if (!turn) throw ApiError.forbidden('GitHub approval required')
    const task = AbortSignal.any([signal, agent.cancel.signal, turn])
    task.throwIfAborted()
    const source = input.action === 'resolve' ? input.ref.sourceId : 'subscriptionId' in input ? input.subscriptionId : undefined
    if (source && !agent.sources.includes(source)) unavailable()
    const ids = source ? [source] : agent.sources
    const execute = async () => {
      switch (input.action) {
        case 'list':
          if (!ids.length) return { subscriptions: [] }
          return session.view(task, ids, view => ({ subscriptions: view.selected }), true)
        case 'follow': case 'pause': case 'resume': case 'unfollow': {
          // A follow is not permission to share a new project's contents.
          return session.change(task, requestId, parse(changeSchema, input), true)
        }
        case 'sync':
          return session.wait(session.start(input.subscriptionId, requestId, task).id)
        case 'resolve':
          return session.view(task, ids, view => resolve(view, input.ref))
        case 'trace':
          return session.trace(task, input)
        case 'events': case 'search': case 'analyze':
          return session.view(task, ids, view => agentEvents(view, input))
      }
    }
    const result = await execute()
    task.throwIfAborted()
    session.check(epoch)
    if (session.agent !== agent) unavailable()
    // The subprocess can retain previously returned excerpts. Drop the entire
    // conversation when any of its grants is withdrawn, including by an approved tool.
    if (input.action === 'pause' || input.action === 'unfollow') session.stopAgent()
    return result
  }
}

export const githubHost = new GitHubHost()
