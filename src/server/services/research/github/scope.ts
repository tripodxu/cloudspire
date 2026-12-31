import { isResearchEnabled, resolveResearchSelection } from '../../../../shared/research.js'
import { migrationMaintenance } from '../../../migrationMaintenance.js'
import type { ProjectGrant } from '../project.js'
import { unavailable } from './domain.js'

export { bindSessionProject, projectForSession, type ProjectGrant } from '../project.js'

export type Update = { type: 'ready' | 'revoked' } |
  { type: 'agentClosed'; sessionId: string } |
  { type: 'changed'; job?: import('./types.js').Job } |
  { type: 'meter'; meter: import('./types.js').ReviewMeter } |
  { type: 'network'; epoch: string; usage: import('./types.js').NetworkUsage } |
  { type: 'notify'; ids: string[]; count: number }

export class GitHubGrant {
  readonly selection = resolveResearchSelection({ version: 1, github: true })
  readonly controller = new AbortController()
  readonly revision = crypto.randomUUID()
  readonly sessionId: string
  readonly project: ProjectGrant
  private stream?: ReadableStreamDefaultController<Uint8Array>
  private readonly timer: ReturnType<typeof setTimeout>
  private readonly encoder = new TextEncoder()

  constructor(sessionId: string, project: ProjectGrant, readonly authorized: () => boolean) {
    this.sessionId = sessionId
    this.project = project
    // An unacknowledged enablement must not leave unattended work running.
    this.timer = setTimeout(() => this.revoke(), 30_000)
    this.timer.unref?.()
  }

  guard() {
    migrationMaintenance.assertAvailable()
    if (this.controller.signal.aborted || !isResearchEnabled(this.selection, 'github') ||
      !this.authorized() || !this.project.current()) {
      this.revoke()
      unavailable()
    }
  }

  async renew() {
    this.guard()
    if (this.project.renew && !await this.project.renew().catch(() => false)) {
      this.revoke()
      unavailable()
    }
    this.guard()
  }

  revoke() {
    if (this.controller.signal.aborted) return
    clearTimeout(this.timer)
    this.controller.abort()
    try {
      this.send({ type: 'revoked' })
      this.stream?.close()
    } catch { /* The renderer has already disconnected. */ }
    this.stream = undefined
  }

  get connected() { return !!this.stream }

  send(message: Update) {
    if (!this.stream) return
    try {
      if ((this.stream.desiredSize ?? 0) < -64) this.revoke()
      else this.stream.enqueue(this.encoder.encode(JSON.stringify(message) + '\n'))
    } catch { this.revoke() }
  }

  watch(signal: AbortSignal) {
    this.guard()
    signal.throwIfAborted()
    if (this.stream) unavailable()
    return new ReadableStream<Uint8Array>({
      start: controller => {
        clearTimeout(this.timer)
        this.stream = controller
        signal.addEventListener('abort', () => this.revoke(), { once: true })
        this.send({ type: 'ready' })
      },
      cancel: () => this.revoke(),
    })
  }
}
