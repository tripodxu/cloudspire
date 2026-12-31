import { api, ApiError, getApiUrl, getAuthToken, getBaseUrl } from '@/api/client'
import { connectionSignal } from '@/api/connectionScope'
import { changeSelection, closeSelection, readSelection, selectionWatchPath } from '@/api/researchSelection'
import { t } from '@/i18n'
import { notifyDesktop } from '@/lib/desktopNotifications'
import { getDesktopHost } from '@/lib/desktopHost'
import { useServerConnectionStore } from '@/stores/serverConnectionStore'
import { isLoopbackHostname } from '@/lib/desktopRuntime'
import type {
  ConnectionState, ControlState, Detail, EventSummary, HistoryCommit, Job, NetworkUsage, ReviewMeter, Subscription,
} from '../../../../../src/server/services/research/github/types'

export type {
  AccessMode, AgentInfo, Change, CommitHistory, Comparison, ConnectionState, ControlState, Detail, Digest, EventKind, HistoryCommit,
  EventSummary, Feed, Gap, Job, NetworkUsage, Preferences, Ranked, ReviewLimits, ReviewMeter, Subscription, SubscriptionList, Target, TargetKind, Trend,
} from '../../../../../src/server/services/research/github/types'

const pinned = { pinServer: true, timeout: 30_000 }
const fresh = () => crypto.randomUUID()
type Notice = { type: 'notify'; ids: string[]; count: number }
type Message = Notice | { type: 'network'; epoch: string; usage: NetworkUsage }
  | { type: 'meter'; meter: ReviewMeter } | { type: 'changed'; job?: Job } | { type: 'ready' | 'revoked' }
  | { type: 'agentClosed'; sessionId?: string }
type Update = Exclude<Message, Notice> | { type: 'access'; access: ConnectionState; rotated: boolean }
type Listener = (event: Update) => void

function expired(): never { throw new DOMException('Access ended', 'AbortError') }

// A transport failure can arrive after the local server accepted a write.
// A rejected request (e.g. 409 while another refresh runs) did not start it.
function uncertainWrite(error: unknown) {
  return !(error instanceof ApiError) || error.status >= 500
}

export function messageFor(error: unknown) {
  if (error instanceof ApiError) {
    if (error.status === 400 || error.status === 413) return 'research.github.invalid'
    if (error.status === 409) return 'research.github.busy'
    if (error.status === 429) return 'research.github.gap.rate'
    if (error.status === 503 && error.body && typeof error.body === 'object' && 'error' in error.body) {
      if (error.body.error === 'GITHUB_MISSING') return 'research.github.gap.missing'
      if (error.body.error === 'GITHUB_DENIED') return 'research.github.gap.revoked'
      if (error.body.error === 'GITHUB_NETWORK') return 'research.github.gap.network'
    }
    if (error.status === 403 || error.status === 404) return 'research.github.revoked'
  }
  return 'research.github.failed'
}

export function retryAtFor(error: unknown) {
  if (!(error instanceof ApiError) || ![429, 503].includes(error.status) ||
    !error.body || typeof error.body !== 'object' || !('retryAt' in error.body)) return 0
  const { retryAt } = error.body
  return typeof retryAt === 'number' && Number.isSafeInteger(retryAt) && retryAt > 0 && retryAt <= 8.64e15 ? retryAt : 0
}

function local() {
  const state = useServerConnectionStore.getState()
  return getDesktopHost().isDesktop && state.activeMode !== 'remote' && !state.switching
}

// The server permits a single watch per session. Only consumers inside this
// renderer can share its acknowledged grant. Neither a saved tab nor another
// window can join a grant by knowing the session ID.
const channels = new Map<string, GitHubChannel>()

class GitHubChannel {
  private readonly controller = new AbortController()
  private readonly origin = getBaseUrl()
  private readonly token = getAuthToken()
  private readonly owner = useServerConnectionStore.getState().activeProfileId
  private readonly scope = connectionSignal()
  private selectionRevision?: string
  private revision?: string
  private epoch?: string
  private host = 'github.com'
  private notifications = false
  private ready = false
  private release?: Promise<void>
  private opening?: Promise<void>
  private access?: ConnectionState
  private running?: Job
  private readonly listeners = new Set<Listener>()

  constructor(readonly sessionId: string) {
    this.scope.addEventListener('abort', () => this.revoke(), { once: true, signal: this.controller.signal })
  }

  get closed() { return this.controller.signal.aborted }

  async join(listener: Listener) {
    this.check()
    this.listeners.add(listener)
    this.opening ??= this.open()
    await this.opening
    this.check()
    if (!this.listeners.has(listener) || !this.access) expired()
    if (this.running) listener({ type: 'changed', job: this.running })
    return this.access
  }

  leave(listener: Listener, jobs: Set<string>, reviewId?: string) {
    this.listeners.delete(listener)
    if (!this.listeners.size || this.closed) return this.close()
    // A retained chat may keep the underlying grant alive. Do not let it
    // inherit a cancelled turn's refresh or an abandoned budgeted review.
    const pending = [...jobs].map(jobId => this.request('cancel', { jobId }))
    if (reviewId) pending.push(this.request('agent', { action: 'close', expectedSessionId: reviewId }))
    return Promise.allSettled(pending).then(() => {})
  }

  started(job: Job, owner: Listener) {
    this.running = job
    this.onMessage({ type: 'changed', job }, owner)
  }

  private onMessage(message: Update, except?: Listener) {
    if (message.type === 'network' && this.access) this.access = { ...this.access, network: message.usage }
    if (message.type === 'changed' && message.job?.id === this.running?.id && message.job?.status !== 'running') this.running = undefined
    if (message.type === 'access' && message.rotated) this.running = undefined
    for (const listener of [...this.listeners]) if (listener !== except) listener(message)
  }

  private sameServer() {
    return !this.scope.aborted && !!this.token && local() && isLoopbackHostname(new URL(this.origin).hostname) &&
      this.origin === getBaseUrl() && this.token === getAuthToken() &&
      useServerConnectionStore.getState().activeProfileId === this.owner
  }

  private check(epoch?: string) {
    if (this.closed) expired()
    if (!this.sameServer()) {
      this.revoke()
      expired()
    }
    if (epoch && epoch !== this.epoch) expired()
  }

  private revoke() {
    if (this.closed) return
    this.close()
    this.onMessage({ type: 'revoked' })
  }

  close(): Promise<void> {
    if (this.closed) return this.release ?? Promise.resolve()
    this.notifications = false
    // Stop streaming and in-flight work first. The pinned CAS below is
    // independent of this controller and tolerates a watch-first revocation.
    this.controller.abort()
    if (this.revision && this.selectionRevision && this.sameServer()) {
      this.release = closeSelection('github', this.sessionId, this.revision, this.selectionRevision, fresh()).catch(() => {})
    }
    // An in-flight PATCH has its own cleanup path in open(). A new owner
    // must not race it or close the replacement selection with an old CAS.
    this.release ??= this.opening?.catch(() => {}) ?? Promise.resolve()
    void this.release.then(() => {
      if (channels.get(this.sessionId) === this) channels.delete(this.sessionId)
    })
    return this.release
  }

  private async open() {
    this.check()
    const signal = this.controller.signal
    const current = await readSelection(this.sessionId, { ...pinned, signal })
    this.check()
    if (!current.available.includes('github') || current.selection.github) expired()
    const result = await changeSelection<ControlState>(this.sessionId, {
      expectedRevision: current.revision, requestId: fresh(), module: 'github', value: true,
    }, { ...pinned, signal: this.scope })
    if (this.closed && this.sameServer()) {
      await closeSelection('github', this.sessionId, result.moduleRevisions.github, result.revision, fresh())
    }
    this.check()
    this.selectionRevision = result.revision
    this.revision = result.moduleRevisions.github
    if (!result.available.includes('github') || !result.access?.epoch || result.access.mode !== 'offline' || result.access.login ||
      result.access.preferences.auto !== 'off' || result.access.preferences.notify !== 'off' || result.access.agent) expired()
    this.epoch = result.access.epoch
    const timeout = setTimeout(() => this.revoke(), 10_000)
    try {
      const response = await fetch(getApiUrl(selectionWatchPath(this.sessionId, 'github', this.revision)), {
        headers: { Authorization: 'Bearer ' + this.token }, cache: 'no-store', redirect: 'error', signal,
      })
      this.check()
      if (!response.ok || !response.body) expired()
      const stream = response.body.getReader()
      // Both the headers and the ready acknowledgment share the deadline.
      await new Promise<void>((resolve, reject) => {
        const cancel = () => {
          void stream.cancel().catch(() => {})
          if (!this.ready) reject(new Error())
        }
        signal.addEventListener('abort', cancel, { once: true })
        const end = () => {
          signal.removeEventListener('abort', cancel)
          if (!this.ready) reject(new Error())
          this.revoke()
        }
        void this.watch(stream, () => { this.ready = true; resolve() }).then(end, end)
      })
    } finally {
      clearTimeout(timeout)
    }
    this.check()
    this.access = result.access
  }

  private async watch(reader: ReadableStreamDefaultReader<Uint8Array>, ready: () => void) {
    const decoder = new TextDecoder('utf-8', { fatal: true })
    let pending = ''
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) return
        this.check()
        pending += decoder.decode(value, { stream: true })
        if (pending.length > 131_072) return
        const lines = pending.split('\n')
        pending = lines.pop()!
        for (const line of lines) {
          const message = JSON.parse(line) as Message
          if (message.type === 'ready' && !this.ready) ready()
          else if (!this.ready || message.type === 'revoked') return
          else if (message.type === 'notify') void this.notice(message).catch(() => {})
          else if (message.type === 'network') {
            if (this.epoch === message.epoch) this.onMessage(message)
          } else if (message.type === 'meter' || message.type === 'changed' || message.type === 'agentClosed') this.onMessage(message)
          else return
        }
      }
    } finally { await reader.cancel().catch(() => {}) }
  }

  private async notice({ ids, count }: Notice) {
    const epoch = this.epoch
    if (!this.notifications || !Array.isArray(ids) || !ids.length || ids.length > 64 ||
        new Set(ids).size !== ids.length || ids.some(id => typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) ||
        !Number.isSafeInteger(count) || count < 1) return
    this.check(epoch)
    const accepted = await notifyDesktop({
      title: t('research.github.title'), body: t('research.github.notice', { count }),
      dedupeKey: 'github-' + ids.join('.'), cooldownMs: 0,
    })
    this.check(epoch)
    if (accepted && this.notifications) await this.request('ack', { ids })
  }

  async request<T>(action: string, data?: unknown, signal?: AbortSignal, owner?: AbortSignal): Promise<T> {
    const { epoch, revision, sessionId } = this
    this.check(epoch)
    if (!this.ready || !revision || !epoch) expired()
    const path = '/api/research/github/' + action + '?' + new URLSearchParams({ sessionId, revision, epoch })
    if (signal?.aborted || owner?.aborted) expired()
    const controller = new AbortController()
    const abort = () => controller.abort()
    const options = { ...pinned, signal: controller.signal }
    this.controller.signal.addEventListener('abort', abort, { once: true })
    signal?.addEventListener('abort', abort, { once: true })
    owner?.addEventListener('abort', abort, { once: true })
    try {
      const result = await (data === undefined ? api.get<T>(path, options) : api.post<T>(path, data, options))
      this.check(epoch)
      if (controller.signal.aborted) expired()
      return result
    } finally {
      this.controller.signal.removeEventListener('abort', abort)
      signal?.removeEventListener('abort', abort)
      owner?.removeEventListener('abort', abort)
    }
  }

  async configure(action: 'access' | 'preferences', data: object, initiator: Listener) {
    // Ending quiet hours can deliver an already authorized notice before
    // the preferences response arrives. A scope change always stops delivery.
    const choice = action === 'preferences' && 'preferences' in data
      ? (data.preferences as ConnectionState['preferences'])?.notify : 'off'
    const allow = choice === 'all' || choice === 'important'
    this.notifications = this.notifications && allow
    const epoch = this.epoch
    const result = await this.request<ConnectionState>(action, { ...data, requestId: fresh() }).catch(error => {
      // Account or scheduled network access may have changed on the server.
      // End this watch unless a newer account already owns the connection.
      if (this.epoch === epoch && uncertainWrite(error)) this.revoke()
      throw error
    })
    const expected = action === 'preferences' ? this.access : data
    if (!expected || !('mode' in expected) || !('host' in expected) || !result?.epoch ||
      !['public', 'private', 'offline'].includes(result.mode) || result.mode !== expected.mode || result.host !== expected.host ||
      result.mode !== 'private' && result.login ||
      (action === 'preferences' ? result.epoch !== this.epoch || result.login !== this.access?.login : result.epoch === this.epoch)) {
      // No peer should see, or keep using, an unrequested account.
      this.revoke()
      throw new ApiError(403, null)
    }
    this.epoch = result.epoch
    this.host = result.host
    this.notifications = allow && result.preferences.notify === choice
    this.access = result
    this.onMessage({ type: 'access', access: result, rotated: action === 'access' }, initiator)
    return result
  }

  async verify(event: EventSummary, owner: AbortSignal) {
    const value = await this.request<{ status: string; url?: string; quote?: string }>('resolve', { ref: event.ref }, owner)
    if (value.status !== 'verified' || !value.url || value.url !== event.url || value.quote !== event.quote) return false
    const uri = new URL(value.url)
    return uri.protocol === 'https:' && uri.host === this.host && !uri.username && !uri.password && !uri.search &&
      (uri.pathname.startsWith('/' + event.repo + '/') || uri.pathname === '/' + event.repo)
  }

  async commitUrl(sub: Subscription, item: HistoryCommit, owner: AbortSignal) {
    // Re-check authorization after the details view has been open. Never
    // launch a URL from a commit message or accept an arbitrary host.
    const { subscription } = await this.request<Detail>('detail', { subscriptionId: sub.id }, owner)
    if (subscription.id !== sub.id || subscription.generation !== sub.generation || !subscription.active ||
        subscription.frozen || !sub.repoId || subscription.repoId !== sub.repoId ||
        !subscription.repo || !/^[\w-]+\/(?!\.{1,2}$)[\w.-]+$/.test(subscription.repo) || !/^[a-f0-9]{40,64}$/.test(item.sha)) expired()
    return 'https://' + this.host + '/' + subscription.repo + '/commit/' + item.sha
  }
}

export class GitHubClient {
  private readonly controller = new AbortController()
  private readonly scope = connectionSignal()
  private readonly jobs = new Set<string>()
  private reviewId?: string
  private endedReview?: string
  private channel?: GitHubChannel
  private release?: Promise<void>

  constructor(readonly sessionId: string, private readonly onMessage: Listener) {}

  private readonly listen: Listener = event => {
    if (this.closed) return
    if (event.type === 'revoked') void this.close()
    if (event.type === 'changed' && event.job && event.job.status !== 'running') this.jobs.delete(event.job.id)
    if (event.type === 'agentClosed') {
      this.endedReview = event.sessionId
      if (event.sessionId && event.sessionId !== this.reviewId) return
      this.reviewId = undefined
    }
    if (event.type === 'access' && event.rotated) this.dropWork()
    this.onMessage(event)
  }

  private dropWork() {
    this.jobs.clear()
    this.reviewId = undefined
  }

  get closed() { return this.controller.signal.aborted }

  async enable() {
    let channel = channels.get(this.sessionId)
    while (channel?.closed) {
      await channel.close()
      channel = channels.get(this.sessionId)
    }
    if (this.closed || this.scope.aborted) expired()
    if (!channel) {
      channel = new GitHubChannel(this.sessionId)
      channels.set(this.sessionId, channel)
    }
    this.channel = channel
    try {
      const access = await channel.join(this.listen)
      if (this.closed) expired()
      return access
    } catch (error) {
      await this.close()
      throw error
    }
  }

  close(): Promise<void> {
    if (!this.release) {
      this.controller.abort()
      this.release = this.channel?.leave(this.listen, this.jobs, this.reviewId) ?? Promise.resolve()
      this.dropWork()
    }
    return this.release
  }

  async request<T>(action: string, data?: unknown, signal?: AbortSignal): Promise<T> {
    if (!this.channel || this.closed || signal?.aborted) expired()
    const id = action === 'sync' && data && typeof data === 'object' && 'requestId' in data &&
      typeof data.requestId === 'string' ? data.requestId : undefined
    if (id) this.jobs.add(id)
    try {
      // The server may have created the budgeted session before an opening
      // response reaches us. If a peer keeps the watch open, receive its ID
      // and dispose of just that session. Last-lease close still aborts all.
      const opening = action === 'agent' && data && typeof data === 'object' && 'action' in data && data.action === 'open'
      const result = await this.channel.request<T>(action, data, signal, opening ? undefined : this.controller.signal)
      if (opening) {
        const { sessionId } = result as { sessionId?: string }
        if (!sessionId || sessionId === this.endedReview) expired()
        if (this.closed) await this.channel.request('agent', { action: 'close', expectedSessionId: sessionId }).catch(() => {})
      }
      if (this.closed) expired()
      if (id && this.jobs.has(id)) {
        const job = result as Job
        if (job.id === id && job.status === 'running') this.channel.started(job, this.listen)
        else this.jobs.delete(id)
      }
      if (action === 'agent') this.reviewId = (result as { sessionId?: string }).sessionId
      return result
    } catch (error) {
      // The sync outlives its HTTP request. Losing its reply must not leave
      // an invisible job running on a shared watch. Never cancel by scope.
      if (id && this.jobs.delete(id) && uncertainWrite(error)) {
        void this.channel.request('cancel', { jobId: id }).catch(() => {})
      }
      throw error
    }
  }

  async configure(action: 'access' | 'preferences', data: object) {
    if (!this.channel || this.closed) expired()
    const access = await this.channel.configure(action, data, this.listen)
    if (this.closed) expired()
    if (action === 'access') this.dropWork()
    return access
  }

  async verify(event: EventSummary) {
    if (!this.channel || this.closed) expired()
    return this.channel.verify(event, this.controller.signal)
  }

  async commitUrl(sub: Subscription, item: HistoryCommit) {
    if (!this.channel || this.closed) expired()
    return this.channel.commitUrl(sub, item, this.controller.signal)
  }
}
