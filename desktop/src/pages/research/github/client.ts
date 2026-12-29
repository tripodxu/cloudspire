import { api, ApiError, getApiUrl, getAuthToken, getBaseUrl } from '@/api/client'
import { connectionSignal } from '@/api/connectionScope'
import { changeSelection, closeSelection, readSelection, selectionWatchPath } from '@/api/researchSelection'
import { t } from '@/i18n'
import { notifyDesktop } from '@/lib/desktopNotifications'
import { getDesktopHost } from '@/lib/desktopHost'
import { useServerConnectionStore } from '@/stores/serverConnectionStore'
import { isLoopbackHostname } from '@/lib/desktopRuntime'
import type {
  ConnectionState, ControlState, EventSummary, Job, NetworkUsage, ReviewMeter,
} from '../../../../../src/server/services/research/github/types'

export type {
  AccessMode, AgentInfo, Change, Comparison, ConnectionState, ControlState, Detail, Digest, EventKind,
  EventSummary, Feed, Gap, Job, NetworkUsage, Preferences, Ranked, ReviewLimits, ReviewMeter, Subscription, Target, TargetKind, Trend,
} from '../../../../../src/server/services/research/github/types'

const pinned = { pinServer: true, timeout: 30_000 }
const fresh = () => crypto.randomUUID()
type Notice = { type: 'notify'; ids: string[]; count: number }
type Message = Notice | { type: 'network'; epoch: string; usage: NetworkUsage }
  | { type: 'meter'; meter: ReviewMeter } | { type: 'changed'; job?: Job } | { type: 'ready' | 'revoked' | 'agentClosed' }
type Listener = (event: Exclude<Message, Notice>) => void

function expired(): never { throw new DOMException('Access ended', 'AbortError') }

export function messageFor(error: unknown) {
  if (error instanceof ApiError) {
    if (error.status === 400 || error.status === 413) return 'research.github.invalid'
    if (error.status === 409) return 'research.github.busy'
    if (error.status === 429) return 'research.github.gap.rate'
    if (error.status === 403 || error.status === 404) return 'research.github.revoked'
  }
  return 'research.github.failed'
}

function local() {
  const state = useServerConnectionStore.getState()
  return getDesktopHost().isDesktop && state.activeMode !== 'remote' && !state.switching
}

export class GitHubClient {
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

  constructor(readonly sessionId: string, private readonly onMessage: Listener) {
    this.scope.addEventListener('abort', () => this.revoke(), { once: true, signal: this.controller.signal })
  }

  get closed() { return this.controller.signal.aborted }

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
    return this.release ?? Promise.resolve()
  }

  async enable() {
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
    if (!result.available.includes('github') || !result.access?.epoch || result.access.mode !== 'offline' ||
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
    return result.access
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

  async request<T>(action: string, data?: unknown, signal?: AbortSignal): Promise<T> {
    const { epoch, revision, sessionId } = this
    this.check(epoch)
    if (!this.ready || !revision || !epoch) expired()
    const path = '/api/research/github/' + action + '?' + new URLSearchParams({ sessionId, revision, epoch })
    if (signal?.aborted) expired()
    const controller = new AbortController()
    const abort = () => controller.abort()
    const options = { ...pinned, signal: controller.signal }
    this.controller.signal.addEventListener('abort', abort, { once: true })
    signal?.addEventListener('abort', abort, { once: true })
    try {
      const result = await (data === undefined ? api.get<T>(path, options) : api.post<T>(path, data, options))
      this.check(epoch)
      if (controller.signal.aborted) expired()
      return result
    } finally {
      this.controller.signal.removeEventListener('abort', abort)
      signal?.removeEventListener('abort', abort)
    }
  }

  async configure(action: 'access' | 'preferences', data: object) {
    // Ending quiet hours can deliver an already authorized notice before
    // the preferences response arrives. A scope change always stops delivery.
    const choice = action === 'preferences' && 'preferences' in data
      ? (data.preferences as ConnectionState['preferences'])?.notify : 'off'
    const allow = choice === 'all' || choice === 'important'
    this.notifications = this.notifications && allow
    const result = await this.request<ConnectionState>(action, { ...data, requestId: fresh() })
    if (!result.epoch || !['public', 'private', 'offline'].includes(result.mode) ||
      action === 'preferences' && result.epoch !== this.epoch) expired()
    this.epoch = result.epoch
    this.host = result.host
    this.notifications = allow && result.preferences.notify === choice
    return result
  }

  async verify(event: EventSummary) {
    const value = await this.request<{ status: string; url?: string; quote?: string }>('resolve', { ref: event.ref })
    if (value.status !== 'verified' || !value.url || value.url !== event.url || value.quote !== event.quote) return false
    const uri = new URL(value.url)
    return uri.protocol === 'https:' && uri.host === this.host && !uri.username && !uri.password && !uri.search &&
      (uri.pathname.startsWith('/' + event.repo + '/') || uri.pathname === '/' + event.repo)
  }
}
