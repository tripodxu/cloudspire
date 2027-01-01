import { getClaudeConfigHomeDir } from '../../../../utils/envUtils.js'
import { ApiError } from '../../../middleware/errorHandler.js'
import { migrationMaintenance } from '../../../migrationMaintenance.js'
import { openDatabase, type Identity } from './database.js'
import { acknowledge, claimNotifications, inQuietHours, notificationCount, recordDigest } from './digest.js'
import { hash, initialPreferences, invalid, SyncFailure, unavailable } from './domain.js'
import { commitHistory, type HistoryQuery } from './history.js'
import { traceSource, type TraceInput } from './trace.js'
import type { View } from './operations.js'
import type { GitHubGrant } from './scope.js'
import { GitHubStore } from './store.js'
import { syncSubscription } from './sync.js'
import { counters, GitHubConnection, type GitHubRuntime } from './transport.js'
import type { AccessMode, Change, ConnectionState, Job, Preferences, Subscription, SubscriptionList } from './types.js'

type Access = {
  id: string
  controller: AbortController
  connection: GitHubConnection
  mode: AccessMode
  ready: boolean
}

type Selected = {
  sourceId: string
  generation: number
  label?: string
  repositoryId?: string
  controller: AbortController
}

type Schedule = { kind: 'cron'; timeZone: string; expression: string }
export type Register = (action: {
  taskId: string; schedule: Schedule; signal: AbortSignal
  execute(signal: AbortSignal, scheduledAt: number): Promise<void>
}) => () => void

const queues = new Map<string, Promise<unknown>>()

// Share admission by account across sessions. Neither a queued turn nor a cached
// validator carries authority to read after a grant was revoked.
async function serialized<T>(key: string, run: () => Promise<T>): Promise<T> {
  const prior = queues.get(key) ?? Promise.resolve()
  const value = prior.catch(() => {}).then(run)
  queues.set(key, value)
  try { return await value } finally {
    if (queues.get(key) === value) queues.delete(key)
  }
}

export class GitHubSession {
  private access: Access
  private preferences = initialPreferences
  private readonly pending = new Map<string, string>()
  private readonly selected = new Map<string, Selected>()
  private readonly borrowers = new Map<AbortController, readonly string[]>()
  private schedule?: AbortController
  get accessSignal() { return this.access.controller.signal }

  private activeJob?: { job: Job; subscriptionId?: string; cancel: AbortController; promise: Promise<void> }
  private jobs = new Map<string, { job: Job; hash: string }>()
  private requests = new Map<string, { key: string; promise: Promise<unknown> }>()
  agent?: {
    sessionId: string
    sources: string[]
    cancel: AbortController
    budget: ReturnType<typeof import('./budget.js').reviewBudget>
    authorize(signal: AbortSignal): Promise<void>
  }

  constructor(
    readonly grant: GitHubGrant,
    readonly runtime: GitHubRuntime,
    private readonly register?: Register,
    private readonly changed?: (owner: Identity, sourceId: string, generation?: number) => void,
  ) {
    this.access = this.partition('github.com', 'offline')
    grant.controller.signal.addEventListener('abort', () => this.reset(), { once: true })
  }

  private partition(host: string, mode: AccessMode): Access {
    return {
      id: crypto.randomUUID(), controller: new AbortController(), connection: new GitHubConnection(host, this.runtime),
      mode, ready: mode !== 'private',
    }
  }

  get epoch() { return this.access.id }

  state(): ConnectionState {
    this.grant.guard()
    const { connection, mode } = this.access
    return {
      epoch: this.epoch, mode, host: connection.host, login: connection.login, network: connection.snapshot(),
      preferences: this.preferences, agent: this.agent?.sessionId,
    }
  }

  private owner(access: Access): Identity {
    const { connection } = access
    return {
      scopeId: this.grant.project.scopeId, projectKey: this.grant.project.projectKey,
      host: connection.host, principal: connection.principal,
      visibility: connection.private ? 'private' : 'public',
    }
  }

  // A list reflects successful views only. Inspecting it must not open a store,
  // ask for credentials, reveal cached private labels or make a network request.
  sourceGrant() {
    if (!this.grant.connected || !this.access.ready || this.accessSignal.aborted || !this.selected.size) return
    this.check(this.epoch)
    const { projectKey, scopeId, principal, host, visibility } = this.owner(this.access)
    const home = getClaudeConfigHomeDir()
    if (!projectKey || scopeId !== hash(home, projectKey)) return
    return {
      kind: 'github' as const, sessionId: this.grant.sessionId, revision: this.grant.revision,
      projectKey, scopeId, principal: hash('local-desktop', home), account: hash(host, principal, visibility),
      epoch: this.epoch, signal: this.accessSignal,
      subscriptions: [...this.selected.values()].map(({ controller, ...item }) =>
        ({ ...item, visibility, signal: controller.signal })),
    }
  }

  invalidateSource(owner: Identity, sourceId: string, generation?: number) {
    const current = this.owner(this.access)
    if (owner.host !== current.host || owner.scopeId !== current.scopeId ||
      owner.principal !== current.principal || owner.visibility !== current.visibility) return
    const prior = this.selected.get(sourceId)
    if (generation !== undefined && prior?.generation === generation) return
    if (prior) {
      this.selected.delete(sourceId)
      prior.controller.abort()
    }
    for (const [reader, ids] of this.borrowers) if (ids.includes(sourceId)) reader.abort()
  }

  private notifySource(sourceId: string, generation?: number) {
    const owner = this.owner(this.access)
    if (this.changed) this.changed(owner, sourceId, generation)
    else this.invalidateSource(owner, sourceId, generation)
  }

  private rememberSource(sub: Subscription) {
    if (!sub.active || sub.frozen || (this.access.connection.private && !sub.repoId)) {
      if (this.selected.has(sub.id)) this.notifySource(sub.id)
      return
    }
    const prior = this.selected.get(sub.id)
    if (prior?.generation === sub.generation) return
    if (prior) this.notifySource(sub.id, sub.generation)
    this.selected.set(sub.id, {
      sourceId: sub.id, generation: sub.generation, controller: new AbortController(),
      label: this.access.connection.private ? undefined : sub.repo || sub.target.value,
      repositoryId: sub.repoId ?? undefined,
    })
  }

  private reset() {
    this.access.controller.abort()
    this.selected.clear()
    this.schedule?.abort()
    this.schedule = undefined
    this.preferences = initialPreferences
    this.pending.clear()
    this.cancel()
    this.stopAgent()
    this.jobs.clear()
    this.requests.clear()
  }

  stopAgent() {
    if (!this.agent) return
    const agent = this.agent
    this.agent = undefined
    agent.cancel.abort()
    if (!this.grant.controller.signal.aborted) this.grant.send({ type: 'agentClosed', sessionId: agent.sessionId })
  }

  check(epoch: string) {
    this.grant.guard()
    if (!this.grant.connected || !this.access.ready || this.access.id !== epoch || this.access.controller.signal.aborted) unavailable()
  }

  async connect(host: string, mode: AccessMode, signal: AbortSignal) {
    signal.throwIfAborted()
    const expected = this.epoch
    await this.grant.renew()
    signal.throwIfAborted()
    this.check(expected)
    const access = this.partition(host, mode)
    this.reset()
    this.access = access
    try {
      if (mode === 'private') await access.connection.bindPrivate(AbortSignal.any([signal, access.controller.signal]))
      access.ready = true
      this.check(access.id)
      return this.state()
    } catch (error) {
      if (this.access === access) this.grant.revoke()
      throw error
    }
  }

  // A request ID can only be replayed in this epoch with the same normalized input.
  once<T>(id: string, input: unknown, run: () => Promise<T>): Promise<T> {
    const key = hash(input)
    const entry = this.requests.get(id)
    if (entry) {
      if (entry.key !== key) throw ApiError.conflict('Request changed')
      return entry.promise as Promise<T>
    }
    const promise = run()
    if (this.requests.size >= 256) this.requests.delete(this.requests.keys().next().value!)
    this.requests.set(id, { key, promise })
    return promise
  }

  private async using<T>(signal: AbortSignal, write: boolean, action: (store: GitHubStore, task: AbortSignal, guard: () => void) => Promise<T>) {
    const access = this.access
    const task = AbortSignal.any([signal, access.controller.signal])
    const guard = () => {
      task.throwIfAborted()
      this.check(access.id)
    }
    guard()
    const identity = this.owner(access)
    const run = async () => {
      guard()
      const before = access.connection.snapshot()
      try {
        await this.grant.renew()
        guard()
        await access.connection.checkCredential(task)
        guard()
        const store = new GitHubStore(openDatabase(identity, write), identity)
        try {
          const value = await action(store, task, guard)
          guard()
          await this.grant.renew()
          await access.connection.checkCredential(task)
          guard()
          return value
        } finally { store.close() }
      } catch (error) {
        if (error instanceof SyncFailure && access.connection.private && !task.aborted && error.gap !== 'rate') this.grant.revoke()
        throw error
      } finally {
        const usage = access.connection.snapshot()
        if (usage.requests !== before.requests && !access.controller.signal.aborted) {
          this.grant.send({ type: 'network', epoch: access.id, usage })
        }
      }
    }
    return access.connection.private ? serialized(hash(identity.host, identity.principal), run) : run()
  }

  async borrow<T>(ids: readonly string[], signal: AbortSignal, use: (lifetime: AbortSignal) => Promise<T>) {
    const controller = new AbortController()
    const lifetime = AbortSignal.any([signal, this.accessSignal, controller.signal])
    this.borrowers.set(controller, ids)
    try {
      lifetime.throwIfAborted()
      const value = await use(lifetime)
      lifetime.throwIfAborted()
      this.check(this.epoch)
      return value
    } finally {
      this.borrowers.delete(controller)
      controller.abort()
    }
  }

  private async verify(store: GitHubStore, selected: Subscription[], task: AbortSignal, guard: () => void) {
    const connection = this.access.connection
    if (!connection.private) return
    const active = selected.filter(sub => sub.active && !sub.frozen && sub.repoId)
    const ids = [...new Set(active.map(sub => sub.repoId!))]
    if (!ids.length) return
    const reader = connection.reader(task, counters(), 1, store)
    let visible: Set<string> | undefined
    guard()
    try {
      if (ids.length > 1) {
        visible = await reader.visible(ids)
        if (visible.size !== ids.length) throw new SyncFailure('revoked')
      } else {
        const sub = active[0]!
        await reader.verify(sub.repo ?? sub.target.value, sub.repoId)
      }
    } catch (error) {
      guard()
      // Leave inert removable rows on reconnect. If an error cannot be
      // attributed to one node, do not assume access to the rest of the batch.
      if (error instanceof SyncFailure && (error.gap === 'revoked' || error.gap === 'missing')) {
        const gap = error.gap
        store.db.transaction(() => {
          for (const sub of active) if (!visible?.has(sub.repoId!)) store.stop(sub, gap)
        }).immediate()
      }
      throw error
    }
  }

  async view<T>(
    signal: AbortSignal, ids: readonly string[] | undefined, run: (view: View) => T | Promise<T>, includeInactive = false,
  ): Promise<T> {
    const access = this.access
    const { value, rows } = await this.using(signal, false, async (store, task, guard) => {
      const selected = ids
        ? [...new Set(ids)].map(id => store.get(id, !includeInactive))
        : store.list().filter(sub => includeInactive || sub.active && !sub.frozen)
      if (ids && !selected.length) invalid()
      await this.verify(store, selected, task, guard)
      if (this.access.connection.private && includeInactive) {
        for (const sub of selected) {
          if (!sub.active || sub.frozen) Object.assign(sub, {
            repoId: null, repo: null, head: null, lastAttempt: null, lastSuccess: null, gaps: [],
          })
        }
      }
      guard()
      const lifetime = new AbortController()
      try {
        const result = await run({
          guard, signal: AbortSignal.any([task, lifetime.signal]), store, selected,
          grantId: this.access.id, now: this.runtime.now(), selection: this.grant.selection,
        })
        guard()
        for (const sub of selected) {
          if (store.get(sub.id).generation !== sub.generation) throw ApiError.conflict('Selection changed')
        }
        return { value: result, rows: selected }
      } finally { lifetime.abort() }
    })
    signal.throwIfAborted()
    this.check(access.id)
    if (!ids) {
      const present = new Set(rows.map(row => row.id))
      for (const id of this.selected.keys()) if (!present.has(id)) this.notifySource(id)
    }
    for (const row of rows) this.rememberSource(row)
    return value
  }

  subscriptions(signal: AbortSignal): Promise<SubscriptionList> {
    return this.view(signal, undefined, ({ store, selected, now }) => {
      const until = Math.max(this.access.connection.retryAt, store.quota().untilMs)
      const retryAt = until > now ? until : 0
      const subscriptions = selected.map((sub): SubscriptionList['subscriptions'][number] => {
        if (!sub.active || sub.frozen || !sub.gaps.some(g => g === 'partial' || g === 'rate' || g === 'network')) return sub
        // Earlier builds recorded the first-page polling interval as a rate
        // gap. Its deadline lives in the checkpoint, not in the shared quota.
        const pollUntil = store.pollUntil(sub.id)
        if (pollUntil && (!sub.gaps.includes('rate') || !retryAt)) {
          const gaps = sub.gaps.includes('network') ? sub.gaps : ['poll'] as const
          return { ...sub, gaps: [...gaps], nextAt: pollUntil > now ? pollUntil : 0 }
        }
        return sub.gaps.includes('rate') ? { ...sub, nextAt: retryAt } : sub
      })
      return { subscriptions, ...(retryAt ? { retryAt } : {}) }
    }, true)
  }

  history(signal: AbortSignal, input: HistoryQuery) {
    const connection = this.access.mode === 'offline' ? undefined : this.access.connection
    return this.view(signal, [input.subscriptionId], view => commitHistory(view, input, connection))
  }

  trace(signal: AbortSignal, input: TraceInput) {
    const connection = this.access.mode === 'public' ? this.access.connection : undefined
    return this.view(signal, [input.subscriptionId], view => traceSource(view, input, connection))
  }

  async change(signal: AbortSignal, requestId: string, input: Change, fromAgent = false) {
    signal.throwIfAborted()
    this.check(this.epoch)
    // Revoke only a sync covering this subscription. An unscoped batch may
    // include it, while another explicitly targeted job can safely finish.
    if (input.action !== 'follow') {
      if (!this.activeJob?.subscriptionId || this.activeJob.subscriptionId === input.subscriptionId) this.cancel()
      for (const [id, source] of this.pending) if (source === input.subscriptionId) this.pending.delete(id)
      this.notifySource(input.subscriptionId)
      if (!fromAgent && this.agent?.sources.includes(input.subscriptionId)) this.stopAgent()
    }
    const result = await this.using(signal, true, async store => {
      const result = store.change(requestId, input)
      if (input.action !== 'follow') this.notifySource(input.subscriptionId)
      return result
    })
    this.grant.send({ type: 'changed' })
    return result
  }

  private async sendNotices(store: GitHubStore, task: AbortSignal, guard: () => void) {
    const prefs = this.preferences
    if (!this.grant.connected || prefs.notify === 'off' || !this.pending.size || inQuietHours(prefs, this.runtime.now())) return
    const sources = new Set(this.pending.values())
    const subs = store.list().filter(sub => sources.has(sub.id) && sub.active && !sub.frozen)
    await this.verify(store, subs, task, guard)
    guard()
    if (prefs !== this.preferences) return
    const active = new Set(subs.filter(sub => store.get(sub.id).generation === sub.generation).map(sub => sub.id))
    const ids = [...this.pending].filter(([, source]) => active.has(source)).map(([id]) => id)
    if (!ids.length) return
    const claims = claimNotifications(store, prefs, this.runtime.now(), 0, ids)
    for (const claim of claims) this.pending.delete(claim.id)
    if (claims.length) this.grant.send({
      type: 'notify', ids: claims.map(row => row.id), count: notificationCount(store, claims),
    })
  }

  async acknowledge(signal: AbortSignal, ids: string[]) {
    // Local status only. No additional repository query or evidence disclosure.
    await this.using(signal, false, async store => {
      store.db.transaction(() => {
        for (const id of ids) acknowledge(store, id)
      }).immediate()
    })
  }

  private async collect(job: Job, signal: AbortSignal, id: string | undefined, automatic: boolean) {
    const access = this.access
    const owner = this.owner(access)
    const run = () => this.using(signal, false, async (store, task, guard) => {
      const targets = id ? [store.get(id)] : store.list()
        .filter(sub => sub.active && !sub.frozen)
        .sort((a, b) => (a.lastAttempt ?? 0) - (b.lastAttempt ?? 0))
      if (targets.some(sub => !sub.active)) unavailable()
      job.total = targets.length
      const budget = automatic ? 20 : 40
      // The last slot is reserved for the final private outbox check.
      let remaining = budget - (access.connection.private && this.preferences.notify !== 'off' ? 1 : 0)
      for (const sub of targets) {
        guard()
        const result = await syncSubscription({
          store, signal: task, connection: access.connection, subscriptionId: sub.id, guard, limit: remaining,
          onComplete: (cursor, current) => {
            const id = recordDigest(store, current, cursor, this.preferences, this.runtime.now())
            if (id) this.pending.set(id, current.id)
          },
        })
        guard()
        if (access.connection.private && result.gaps.some(reason => ['revoked', 'missing'].includes(reason))) throw new SyncFailure('revoked')
        const updated = store.get(sub.id)
        if (sub.generation !== updated.generation) this.notifySource(sub.id, updated.generation)
        this.rememberSource(updated)
        job.reports.push(result)
        remaining -= result.requests
        if (remaining < 3 || result.gaps.includes('rate')) break
      }
      guard()
      if (!job.reports.some(report => report.gaps.includes('rate')) &&
        (!access.connection.private || job.reports.reduce((total, report) => total + report.requests, 0) < budget)) {
        await this.sendNotices(store, task, guard)
      }
    })
    if (access.connection.private) await run()
    else await serialized(hash(owner.host, owner.principal), run)
  }

  start(id: string | undefined, requestId: string, signal?: AbortSignal, automatic = false) {
    this.check(this.epoch)
    const key = hash(id, automatic)
    const previous = this.jobs.get(requestId)
    if (previous) {
      if (previous.hash !== key) throw ApiError.conflict('Request changed')
      return previous.job
    }
    if (this.access.mode === 'offline') throw ApiError.forbidden('Network opt-in required')
    if (this.activeJob) throw ApiError.conflict('Sync already running')
    const job: Job = { id: requestId, status: 'running', reports: [], total: 0 }
    const cancel = new AbortController()
    const signals = [this.access.controller.signal, cancel.signal, AbortSignal.timeout(120_000)]
    if (signal) signals.push(signal)
    const task = AbortSignal.any(signals)
    if (this.jobs.size >= 128) this.jobs.delete(this.jobs.keys().next().value!)
    this.jobs.set(requestId, { job, hash: key })
    const promise = this.collect(job, task, id, automatic).then(() => {
      job.status = 'done'
    }).catch(() => {
      job.status = task.aborted ? 'cancelled' : 'failed'
    }).finally(() => {
      if (this.activeJob?.job === job) this.activeJob = undefined
      if (!this.grant.controller.signal.aborted && this.jobs.has(job.id)) this.grant.send({ type: 'changed', job })
    })
    this.activeJob = { job, subscriptionId: id, cancel, promise: migrationMaintenance.track(promise) }
    return job
  }

  job(id: string) {
    const job = this.jobs.get(id)
    if (!job) unavailable()
    return job.job
  }

  async wait(id: string) {
    if (this.activeJob?.job.id === id) await this.activeJob.promise
    return this.job(id)
  }

  cancel(id?: string) {
    if (this.activeJob && (!id || id === this.activeJob.job.id)) this.activeJob.cancel.abort()
  }

  async configure(prefs: Preferences) {
    const access = this.access
    this.check(access.id)
    if (access.mode === 'offline' && prefs.auto !== 'off') throw ApiError.forbidden('Network opt-in required')
    this.schedule?.abort()
    this.preferences = { ...prefs, auto: 'off', notify: 'off' }
    // Bind notifications to this continuous user choice, even when the clock
    // repeats or other sessions share the same local database.
    const silenced = prefs.notify === 'off' ? [...this.pending.keys()] : []
    if (silenced.length) this.pending.clear()
    const controller = this.schedule = new AbortController()
    if (prefs.auto !== 'off' || prefs.notify !== 'off' && prefs.quietEnd !== prefs.quietStart) {
      const register = this.register ?? (await import('../../cronScheduler.js')).cronScheduler
      this.check(access.id)
      controller.signal.throwIfAborted()
      const schedule = (suffix: string, expression: string, execute: (signal: AbortSignal) => Promise<void>) => {
        const options = {
          taskId: 'github-' + hash(this.grant.revision, suffix), schedule: { kind: 'cron' as const, timeZone: prefs.zone, expression },
          signal: controller.signal, execute,
        }
        if (typeof register === 'function') register(options)
        else register.registerGitHubSync(options)
      }
      try {
        if (prefs.auto !== 'off') {
          const hour = prefs.auto === 'hourly' ? '*' : String(prefs.hour)
          schedule('collect', `0 ${hour} * * ${prefs.auto === 'weekly' ? '1' : '*'}`, async signal => {
            if (this.activeJob || signal.aborted) return
            const job = this.start(undefined, crypto.randomUUID(), signal, true)
            await this.wait(job.id)
          })
        }
        if (prefs.notify !== 'off' && prefs.quietEnd !== prefs.quietStart) {
          schedule('quiet', `0 ${prefs.quietEnd} * * *`, async signal => {
            if (!this.pending.size) return
            await this.using(signal, false, (store, task, guard) => this.sendNotices(store, task, guard))
          })
        }
      } catch (error) {
        controller.abort()
        throw error
      }
    }
    this.check(access.id)
    controller.signal.throwIfAborted()
    this.preferences = prefs
    if (silenced.length || this.pending.size && !inQuietHours(prefs, this.runtime.now())) {
      try {
        await this.using(controller.signal, false, async (store, task, guard) => {
          if (silenced.length) {
            store.db.query(`UPDATE digests SET delivery='silent' WHERE delivery='pending'
              AND id IN (SELECT value FROM json_each(?))`).run(JSON.stringify(silenced))
          } else await this.sendNotices(store, task, guard)
        })
      } catch (error) {
        if (this.schedule === controller) {
          controller.abort()
          this.preferences = initialPreferences
          this.pending.clear()
        }
        throw error
      }
    }
    return this.state()
  }
}
