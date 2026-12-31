import { connectionSignal } from '@/api/connectionScope'
import type { LibraryLease } from '@/components/research/library/libraryLease'
import type { BrainstormClient, SelectionView } from '@/pages/research/brainstorm/client'
import type { ConnectionState, GitHubClient } from '@/pages/research/github/client'
import { researchSourceScope } from '../../../../../src/shared/researchTopics'
import type { LocalDiscovery } from './localDiscovery'

export type ModuleState = 'connecting' | 'ready' | 'unavailable'
export type ResearchModules = Record<'papers' | 'github' | 'brainstorm', ModuleState>
type Study = { client: BrainstormClient; selection: SelectionView }

// A single renderer owns one set of local grants for the retained chat. Opening
// a view borrows that grant. Activating it does not sync a repository, pick a
// paper, grant history access or start a model run.
export class ResearchWorkspace {
  private lifetime = new AbortController()
  private modules: ResearchModules = { papers: 'connecting', github: 'connecting', brainstorm: 'connecting' }
  private papers?: LibraryLease
  private github?: GitHubClient
  private githubAccess?: ConnectionState
  private opening?: BrainstormClient
  private closing?: Promise<void>
  private lost?: () => void
  private bound?: Study
  private pending: Promise<void>

  constructor(
    private readonly sessionId: string,
    previous: Promise<void>,
    private readonly update: (modules: ResearchModules) => void,
    invalidate: () => void,
  ) {
    const options = { once: true, signal: this.lifetime.signal }
    connectionSignal().addEventListener('abort', invalidate, options)
    window.addEventListener('pagehide', invalidate, options)
    this.pending = previous.then(() => this.prepare())
  }

  get signal() { return this.lifetime.signal }
  get ready() { return this.pending }
  get status() { return this.modules }
  get paperRevision() { return this.papers?.state.revision }
  get study() { return this.bound }
  get closed() { return this.lifetime.signal.aborted }

  async discoverLocal(question: string, signal: AbortSignal, publicPhrase?: string): Promise<LocalDiscovery> {
    const owner = AbortSignal.any([signal, this.signal])
    owner.throwIfAborted()
    const { discoverLocal } = await import('./localDiscovery')
    owner.throwIfAborted()
    const scope = researchSourceScope(question)
    if (!scope.papers && !scope.repositories) {
      return discoverLocal({ currentGitHub: () => false }, question, owner)
    }
    let cancel!: () => void
    const cancelled = new Promise<never>((_, reject) => {
      cancel = () => reject(owner.reason)
      owner.addEventListener('abort', cancel, { once: true })
    })
    try { await Promise.race([this.ready, cancelled]) }
    finally { owner.removeEventListener('abort', cancel) }
    owner.throwIfAborted()
    const github = scope.repositories ? this.github : undefined
    const epoch = github && this.githubAccess?.epoch
    // Private subscriptions are revalidated over the network on every view.
    // The shared channel can rotate while a local catalog lookup is pending.
    const currentGitHub = () => !!github && !github.closed && this.github === github &&
      this.modules.github === 'ready' && !!epoch && this.githubAccess?.epoch === epoch &&
      (this.githubAccess.mode === 'offline' || this.githubAccess.mode === 'public')
    const papers = scope.papers ? this.papers?.api : undefined
    return discoverLocal({ papers, github, currentGitHub }, question, owner, publicPhrase)
  }

  private publish(name: keyof ResearchModules, state: ModuleState) {
    if (this.closed) return
    this.modules = { ...this.modules, [name]: state }
    this.update(this.modules)
  }

  private enqueue<T>(action: () => Promise<T>): Promise<T> {
    const task = this.pending.then(action)
    this.pending = task.then(() => {}, () => {})
    return task
  }

  retry() {
    return this.enqueue(() => this.prepare())
  }

  private async prepare() {
    // Each enable consumes the global selection revision. Opening in parallel
    // would make two successful local reads race on the next write.
    if (this.closed) return
    if (this.modules.papers !== 'ready') await this.openPapers()
    if (!this.closed && this.modules.github !== 'ready') await this.openGitHub()
    if (this.closed || this.bound) return
    try { await this.openStudy() } catch { /* Other modules remain useful when workflows are disabled. */ }
  }

  private async openPapers() {
    this.publish('papers', 'connecting')
    const signal = this.lifetime.signal
    try {
      const { acquireLibrary } = await import('@/components/research/library/libraryLease')
      signal.throwIfAborted()
      const reader = await acquireLibrary(this.sessionId, signal)
      this.papers = reader
      void reader.closed.then(() => {
        if (this.closed || this.papers !== reader) return
        this.papers = undefined
        this.publish('papers', 'unavailable')
      })
      this.publish('papers', 'ready')
    } catch { this.publish('papers', 'unavailable') }
  }

  private async openGitHub() {
    this.publish('github', 'connecting')
    try {
      const { GitHubClient } = await import('@/pages/research/github/client')
      this.lifetime.signal.throwIfAborted()
      const client = new GitHubClient(this.sessionId, notice => {
        if (this.github !== client) return
        if (notice.type === 'access') this.githubAccess = notice.access
        if (notice.type === 'revoked') this.publish('github', 'unavailable')
      })
      this.github = client
      this.githubAccess = await client.enable()
      this.publish('github', 'ready')
    } catch {
      await this.github?.close().catch(() => {})
      this.publish('github', 'unavailable')
    }
  }

  private async openStudy() {
    this.publish('brainstorm', 'connecting')
    try {
      const { BrainstormClient } = await import('@/pages/research/brainstorm/client')
      this.lifetime.signal.throwIfAborted()
      const client = new BrainstormClient(this.sessionId, () => {
        if (this.bound?.client !== client) return
        this.bound = undefined
        const lost = this.lost
        this.lost = undefined
        this.publish('brainstorm', 'unavailable')
        lost?.()
      })
      this.opening = client
      const selection = await client.enable()
      this.lifetime.signal.throwIfAborted()
      if (selection.sessionId !== this.sessionId || client.closed) throw new Error('Research session changed')
      this.bound = { client, selection }
      this.publish('brainstorm', 'ready')
      return this.bound
    } catch (error) {
      await this.opening?.close().catch(() => {})
      this.publish('brainstorm', 'unavailable')
      throw error
    } finally {
      this.opening = undefined
    }
  }

  connect(refresh: boolean, lost: (() => void) | undefined, signal: AbortSignal) {
    return this.enqueue(() => this.bind(refresh, lost, signal))
  }

  private async bind(refresh: boolean, lost: (() => void) | undefined, signal: AbortSignal) {
    signal.throwIfAborted()
    this.lifetime.signal.throwIfAborted()
    // A brainstorm binding snapshots editions, GitHub epochs and the model
    // route. Refresh it after this turn selects sources or starts its CLI.
    if (refresh && this.bound) {
      const prior = this.bound
      this.bound = undefined
      this.lost = undefined
      this.publish('brainstorm', 'connecting')
      await prior.client.close().catch(() => {})
    }
    // Re-establish the workspace even when just this turn was cancelled
    // while releasing its old binding. Never attach that cancelled worker.
    this.lifetime.signal.throwIfAborted()
    const study = this.bound ?? await this.openStudy()
    signal.throwIfAborted()
    this.lifetime.signal.throwIfAborted()
    this.lost = lost
    return study
  }

  detach(client: BrainstormClient, stop: boolean) {
    return this.enqueue(async () => {
      if (this.bound?.client !== client || this.closed) return
      this.lost = undefined
      if (stop) {
        this.bound = undefined
        this.publish('brainstorm', 'connecting')
        await client.close()
        if (!this.closed) await this.openStudy().catch(() => {})
      }
    })
  }

  close() {
    if (this.closing) return this.closing
    this.lifetime.abort()
    this.lost = undefined
    void this.opening?.close().catch(() => {})
    void this.github?.close().catch(() => {})
    this.closing = this.dispose()
    return this.closing
  }

  private async dispose() {
    await this.ready
    await this.bound?.client.close().catch(() => {})
    await this.github?.close().catch(() => {})
    await this.papers?.close().catch(() => {})
    this.bound = undefined
  }
}
