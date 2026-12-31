import { z } from 'zod/v4'
import { api, ApiError, getAuthToken, getBaseUrl } from '@/api/client'
import { connectionSignal } from '@/api/connectionScope'
import { changeSelection, closeSelection, readSelection, selectionWatchPath } from '@/api/researchSelection'
import { getDesktopHost } from '@/lib/desktopHost'
import { isLoopbackHostname } from '@/lib/desktopRuntime'
import { useServerConnectionStore } from '@/stores/serverConnectionStore'
import { evidenceRefSchema, researchIdSchema } from '../../../../../src/shared/research'
import type { TreeCommand, TreeCreate, TreeHeader, TreeView } from '../../../../../src/shared/researchTree'
import { translatedNode, treeTranslation, type TreeTranslation } from '../../../../../src/shared/researchTreeLanguage'
import type {
  Original, ResumeInput, ReviewInput, RunInput, RunView, SelectionView, SourceLoss,
} from '../../../../../src/server/services/research/brainstorm/contracts'

export type {
  Candidate, Kind, LocalTrial, Original, Report, ResumeInput, ReviewInput, RunInput, RunView, SelectionView,
} from '../../../../../src/server/services/research/brainstorm/contracts'

const pinned = { pinServer: true, timeout: 30_000 }
const path = '/api/research/brainstorm/'
const sourceLoss = z.strictObject({
  type: z.literal('source-revoked'), kind: z.enum(['paper', 'github', 'run']),
  sourceId: researchIdSchema.optional(), runs: z.array(researchIdSchema).max(32),
})

export function messageFor(error: unknown) {
  if (error instanceof ApiError) {
    if (error.status === 400 || error.status === 413) return 'research.brainstorm.invalid'
    if (error.status === 409) return 'research.brainstorm.changed'
    if (error.status === 429) return 'research.brainstorm.quota'
    if (error.status === 507) return 'research.tree.full'
    if (error.status === 503) return 'research.brainstorm.reason.unavailable'
    if (error.status === 403 || error.status === 404) return 'research.brainstorm.expired'
  }
  return 'research.brainstorm.failed'
}

function expired(): never {
  throw new DOMException('Session access ended', 'AbortError')
}

/** One connection per explicit opt-in. No state is shared with ordinary chat or other sessions. */
export class BrainstormClient {
  private readonly controller = new AbortController()
  private readonly origin = getBaseUrl()
  private readonly token = getAuthToken()
  private readonly owner = useServerConnectionStore.getState().activeProfileId
  private readonly scope = connectionSignal()
  private selectionRevision?: string
  private revision?: string
  private ready = false
  private unsubscribe?: () => void
  private readonly lifetimes = new Map<string, AbortController>()
  private readonly listeners = new Set<(notice: SourceLoss) => void>()
  private readonly pending: SourceLoss[] = []
  private release?: Promise<void>

  constructor(readonly sessionId: string, private readonly onRevoke: () => void) {
    this.scope.addEventListener('abort', this.revoke, { once: true, signal: this.controller.signal })
  }

  get closed() { return this.controller.signal.aborted }

  private sameServer() {
    const state = useServerConnectionStore.getState()
    return !this.scope.aborted && this.token && this.token === getAuthToken() && this.origin === getBaseUrl() &&
      isLoopbackHostname(new URL(this.origin).hostname) && getDesktopHost().isDesktop &&
      state.activeProfileId === this.owner && state.activeMode === 'local'
  }

  private check() {
    if (this.closed) expired()
    if (!this.sameServer() || useServerConnectionStore.getState().switching) {
      this.revoke()
      expired()
    }
  }

  private revoke = () => {
    if (this.closed) return
    this.close()
    this.onRevoke()
  }

  close(): Promise<void> {
    if (this.closed) return this.release ?? Promise.resolve()
    this.unsubscribe?.()
    window.removeEventListener('pagehide', this.revoke)
    this.controller.abort()
    if (this.revision && this.selectionRevision && this.sameServer()) {
      this.release = closeSelection('brainstorm', this.sessionId, this.revision, this.selectionRevision, crypto.randomUUID()).catch(() => {})
    }
    return this.release ?? Promise.resolve()
  }

  async enable(): Promise<SelectionView> {
    this.check()
    this.unsubscribe = useServerConnectionStore.subscribe(state => {
      if (state.switching || !this.sameServer()) this.revoke()
    })
    window.addEventListener('pagehide', this.revoke)
    const signal = this.controller.signal
    const initial = await readSelection(this.sessionId, { ...pinned, signal })
    this.check()
    if (initial.selection.brainstorm) throw new ApiError(409, null)
    if (!initial.available.includes('brainstorm')) throw new ApiError(503, null)
    const view = await changeSelection<SelectionView>(this.sessionId, {
      module: 'brainstorm', value: true, expectedRevision: initial.revision, requestId: crypto.randomUUID(),
    }, { ...pinned, signal: this.scope })
    // A close can race the activation receipt. Release that exact grant on the
    // original connection without sending an old session ID to a new server.
    if (this.closed && this.sameServer()) {
      await closeSelection('brainstorm', this.sessionId, view.moduleRevisions.brainstorm, view.revision, crypto.randomUUID())
    }
    this.check()
    this.selectionRevision = view.revision
    this.revision = view.moduleRevisions.brainstorm
    if (!Array.isArray(view.recent) || !view.available.includes('brainstorm')) expired()

    // The desktop must own a live grant before it can read or submit anything.
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => this.revoke(), 10_000)
      const fail = () => {
        clearTimeout(timer)
        if (!this.ready) reject(new Error('Access ended'))
        this.revoke()
      }
      signal.addEventListener('abort', fail, { once: true })
      void this.watch(() => {
        clearTimeout(timer)
        this.ready = true
        resolve()
      }).then(fail, fail)
    })
    this.check()
    // Keep unrelated grants and module details out of the report workspace.
    const { version, sessionId, available, selection, recent, guide, model, papers, github } = view
    return {
      version, sessionId, revision: this.revision, available, selection, recent, guide, model, papers, github,
      ...(view.localTrialVersion === 1 ? { localTrialVersion: 1 } : {}),
      ...(view.treeVersion === 1 ? { treeVersion: 1 } : {}),
    }
  }

  onSourceLoss(listener: (notice: SourceLoss) => void) {
    this.listeners.add(listener)
    // An invalidation may arrive in the same read as the watch acknowledgement.
    for (const notice of this.pending.splice(0)) listener(notice)
    return () => { this.listeners.delete(listener) }
  }

  private lifetime(id: string) {
    let lifetime = this.lifetimes.get(id)
    if (!lifetime) {
      lifetime = new AbortController()
      this.lifetimes.set(id, lifetime)
    }
    return lifetime
  }

  current(id: string) {
    return !this.closed && !this.lifetimes.get(id)?.signal.aborted
  }

  access(id: string) {
    this.check()
    if (!this.current(id)) throw new ApiError(409, null)
    return { origin: this.origin, signal: AbortSignal.any([this.controller.signal, this.lifetime(id).signal]) }
  }

  private lost(notice: SourceLoss) {
    for (const run of notice.runs) this.lifetime(run).abort()
    if (!this.listeners.size) this.pending.push(notice)
    else for (const listener of this.listeners) listener(notice)
  }

  private async watch(acknowledge: () => void) {
    const response = await fetch(this.origin + selectionWatchPath(this.sessionId, 'brainstorm', this.revision!), {
      headers: { Authorization: 'Bearer ' + this.token }, cache: 'no-store', redirect: 'error', signal: this.controller.signal,
    })
    if (!response.ok || !response.body) expired()
    const reader = response.body.getReader()
    const decoder = new TextDecoder('utf-8', { fatal: true })
    let pending = ''
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) return
        this.check()
        pending += decoder.decode(value, { stream: true })
        const lines = pending.split('\n')
        pending = lines.pop()!
        if (pending.length > 8192) return
        for (const line of lines) {
          if (line.length > 8192) return
          if (!line.trim()) continue
          const event = JSON.parse(line)
          if (this.ready) this.lost(sourceLoss.parse(event))
          else if (event?.type === 'ready') acknowledge()
          else return
        }
      }
    } finally {
      await reader.cancel().catch(() => {})
    }
  }

  private async request<T>(suffix: string, input?: unknown, id?: string | null, family: 'runs' | 'trees' = 'runs', cancel?: AbortSignal) {
    this.check()
    if (!this.ready || !this.revision) expired()
    const url = path + family + suffix + '?' + new URLSearchParams({ sessionId: this.sessionId, revision: this.revision })
    const signal = id ? this.access(id).signal : this.controller.signal
    const options = { ...pinned, signal: cancel ? AbortSignal.any([signal, cancel]) : signal }
    try {
      const result = await (input === undefined ? api.get<T>(url, options) : api.post<T>(url, input, options))
      this.check()
      options.signal.throwIfAborted()
      return result
    } catch (error) {
      if (id && !this.current(id)) throw new ApiError(409, null)
      if (error instanceof ApiError && (error.status === 403 || error.status === 404)) this.revoke()
      throw error
    }
  }

  trees() { return this.request<TreeHeader[]>('', undefined, null, 'trees') }

  createTree(input: TreeCreate) { return this.request<TreeView>('', input, null, 'trees') }

  async translateTree(id: string, input: TreeTranslation, signal: AbortSignal) {
    const result = await this.request('/' + researchIdSchema.parse(id) + '/translate', treeTranslation.parse(input), null, 'trees', signal)
    const value = translatedNode.parse(result)
    if (value.nodeId !== input.nodeId) throw new ApiError(409, null)
    return value
  }

  async tree(id: string, input?: TreeCommand) {
    const view = await this.request<TreeView>('/' + researchIdSchema.parse(id), input, null, 'trees')
    if (view.version !== 2 || view.id !== id || Object.values(view.sources).some(key => !this.current(key))) {
      throw new ApiError(409, null)
    }
    return view
  }

  private async run(id: string | null, suffix: string, input?: unknown) {
    const route = id === null ? '' : '/' + researchIdSchema.parse(id) + suffix
    const result = await this.request<RunView>(route, input, id)
    if (result.version !== 1 || !researchIdSchema.safeParse(result.runId).success ||
      (id !== null && result.runId !== id)) {
      this.revoke()
      expired()
    }
    if (result.status === 'revoked') this.lost({ type: 'source-revoked', kind: 'run', runs: [result.runId] })
    if (!this.current(result.runId)) throw new ApiError(409, null)
    return result
  }

  create(input: RunInput) { return this.run(null, '', input) }
  get(id: string) { return this.run(id, '') }
  stop(id: string) { return this.run(id, '/stop', { requestId: crypto.randomUUID() }) }
  resume(id: string, input: ResumeInput) { return this.run(id, '/resume', input) }
  review(id: string, input: ReviewInput) { return this.run(id, '/review', input) }

  async verify(id: string, expected: Pick<Original, 'ref' | 'quote'>, sampleDigest?: string) {
    const result = await this.request<Original>('/' + researchIdSchema.parse(id) + '/verify', {
      requestId: crypto.randomUUID(), digest: expected.ref.digest,
    }, id)
    const ref = evidenceRefSchema.safeParse(result.ref).data
    if (!ref || (Object.keys(ref) as (keyof typeof ref)[]).some(key => ref[key] !== expected.ref[key]) ||
      typeof result.original !== 'string' || ref.end > result.original.length ||
      result.original.slice(ref.start, ref.end) !== result.quote) {
      this.revoke()
      expired()
    }
    if (sampleDigest !== undefined) {
      // Trial polls deliberately omit raw rows. Bind the full reply to the
      // displayed UTF-8 fingerprint before allowing a preview.
      const bytes = new TextEncoder().encode(result.original)
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
      if (!this.current(id)) throw new ApiError(409, null)
      const digest = Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('')
      if (ref.kind !== 'artifact' || ref.start !== 0 || ref.end !== result.original.length ||
          digest !== sampleDigest) {
        this.revoke()
        expired()
      }
    } else if (result.quote !== expected.quote) {
      this.revoke()
      expired()
    }
    if (result.github) {
      const { host, repo, url } = result.github
      const target = new URL(url)
      if (ref.kind !== 'github' || target.protocol !== 'https:' || target.host !== host || target.username ||
        target.password || target.search || !/^[\w.-]+\/[\w.-]+$/.test(repo) ||
        !(target.pathname === '/' + repo || target.pathname.startsWith('/' + repo + '/'))) {
        this.revoke()
        expired()
      }
    }
    return result
  }

  async openGitHub(id: string, original: Original) {
    const fresh = await this.verify(id, original)
    const anchor = fresh.github
    if (!anchor || anchor.url !== original.github?.url || anchor.sha !== original.github.sha) throw new ApiError(409, null)
    this.access(id)
    await getDesktopHost().shell.open(anchor.url)
  }
}
