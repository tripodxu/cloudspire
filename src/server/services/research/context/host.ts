import { randomUUID } from 'node:crypto'
import { z } from 'zod/v4'
import { contextPageSize, contextState, preview, receipt } from '../../../../services/research/context/protocol.js'
import { researchIdSchema, resolveResearchSelection, type EvidenceRef } from '../../../../shared/research.js'
import { ApiError } from '../../../middleware/errorHandler.js'

const id = z.string().uuid()
export const authorization = z.strictObject({ requestId: researchIdSchema, expectedRevision: researchIdSchema })
export const selectionIntent = authorization.extend({
  module: z.literal('memory'), value: z.enum(['standard', 'billion-context']),
})

export type ClaimContextTurn = (content: string) => ((uuid: string, current: () => boolean) => Promise<void>) | undefined

export type HostRuntime = {
  scope: (sessionId: string, live: boolean) => Promise<string | undefined>
  instance: (sessionId: string) => number | null
  model: (sessionId: string) => string
  permit: (sessionId: string) => boolean
  idle: (sessionId: string) => boolean
  control: (sessionId: string, command: Record<string, unknown>, timeout: number, signal: AbortSignal, current: () => boolean) =>
    Promise<Record<string, unknown>>
  register: (sessionId: string, claim?: ClaimContextTurn) => void
}

type Session = {
  scope: string
  revision: string
  generation: string
  controller: AbortController
  clearing?: { generation: string; instance: number; ack?: Promise<boolean> }
  resume?: () => Promise<boolean>
  selected: boolean
  pending: boolean
  instance: number | null
  authorization?: { model: string; expires: number }
  receipts: Map<string, { input: string; value: Record<string, unknown> }>
}

function unavailable(): never {
  throw new ApiError(503, 'Session context unavailable', 'CONTEXT_UNAVAILABLE')
}

export class ContextHost {
  private readonly sessions = new Map<string, Session>()
  constructor(private runtime: HostRuntime) {}

  revoke(sessionId: string) {
    const session = this.sessions.get(sessionId)
    if (!session) return
    this.stop(sessionId, session)
    session.receipts.clear()
    // Losing the socket is not proof the old CLI dropped a private turn.
    // Keep its generation until disable is acknowledged or that process exits.
    if (!session.clearing) this.sessions.delete(sessionId)
  }

  revokeAll() {
    for (const id of this.sessions.keys()) this.revoke(id)
  }

  // A retained tab is different from a lost connection. Retire the entire
  // CLI generation, including queued claims and previews, then keep only the
  // explicit local mode as a cold selection. No CLI is kept alive for this.
  suspend(sessionId: string, resume: () => Promise<boolean>) {
    const session = this.sessions.get(sessionId)
    if (!session?.selected || !this.runtime.permit(sessionId)) return this.revoke(sessionId)
    this.stop(sessionId, session)
    session.receipts.clear()
    session.controller = new AbortController()
    const generation = session.generation = randomUUID()
    session.instance = null
    session.resume = resume
    session.selected = session.pending = true
    this.runtime.register(sessionId, content => this.claim(sessionId, session, generation, content))
  }

  detachRuntime(sessionId: string) {
    // The old SDK can disconnect well after the tab has been parked.
    // Only a new handshake may attach the next generation to a process.
    const session = this.sessions.get(sessionId)
    if (session?.resume && session.instance === null) return
    this.revoke(sessionId)
  }

  private stop(sessionId: string, session: Session) {
    const { selected, instance } = session
    session.controller.abort()
    session.authorization = undefined
    session.resume = undefined
    session.pending = session.selected = false
    session.revision = randomUUID()
    this.runtime.register(sessionId)
    const live = this.runtime.instance(sessionId)
    if (session.clearing && session.clearing.instance !== live) session.clearing = undefined
    if (selected && instance !== null && live === instance) {
      this.disable(sessionId, session, instance, session.generation)
    }
  }

  private disable(sessionId: string, session: Session, instance: number, generation: string) {
    // Outlive a cancelled HTTP request. A failed attempt waits for an explicit
    // selection read, and concurrent readers share the same in-flight attempt.
    const clearing = this.runtime.control(sessionId, {
      subtype: 'research_context', version: 1, sessionId, generation, operation: 'disable', payload: null,
    }, 4000, AbortSignal.timeout(4000), () => this.runtime.instance(sessionId) === instance)
      .then(reply => reply?.status === 'disabled' && reply.version === 1 && reply.generation === generation, () => false)
    session.clearing = { generation, instance, ack: clearing }
    void clearing.then(done => {
      if (session.clearing?.ack === clearing) session.clearing = done ? undefined : { generation, instance }
    })
    return clearing
  }

  private async confirmDisabled(sessionId: string, session: Session) {
    const prior = session.clearing
    if (!prior) return
    if (prior.instance !== this.runtime.instance(sessionId)) {
      session.clearing = undefined
      return
    }
    // A retry always targets the retired generation, never the new choice.
    const ack = prior.ack ?? this.disable(sessionId, session, prior.instance, prior.generation)
    if (!await ack || session.clearing) unavailable()
  }

  private async session(sessionId: string) {
    if (!id.safeParse(sessionId).success) throw ApiError.badRequest('Invalid session')
    let session = this.sessions.get(sessionId)
    const generation = session?.generation
    const scope = await this.runtime.scope(sessionId, Boolean(session?.selected && !session.pending))
    // A concurrent re-selection must not inherit this lookup or be stopped
    // because its predecessor resolved a different project after revocation.
    if (session && (session !== this.sessions.get(sessionId) || session.generation !== generation)) unavailable()
    const instance = this.runtime.instance(sessionId)
    session = this.sessions.get(sessionId)
    if (session && (session.scope !== scope || (session.instance !== null && instance !== session.instance))) {
      this.revoke(sessionId)
      session = this.sessions.get(sessionId)
      if (session && scope) session.scope = scope
    }
    if (!scope) throw ApiError.notFound('Session unavailable')
    if (!session) {
      if (this.sessions.size >= 256) {
        // A stopped CLI can leave the process registry before its socket closes.
        // Revoke its stale claim, but keep cold starts and live disable handshakes.
        let inactive: string | undefined
        for (const [id, state] of this.sessions) {
          if (state.instance !== null && this.runtime.instance(id) !== state.instance) {
            this.revoke(id)
          } else if (!state.selected && !state.clearing) {
            inactive ??= id
          }
        }
        if (this.sessions.size >= 256) {
          if (!inactive) unavailable()
          this.sessions.delete(inactive)
        }
      }
      session = {
        scope, revision: randomUUID(), generation: randomUUID(), controller: new AbortController(),
        selected: false, pending: false, instance, receipts: new Map(),
      }
      this.sessions.set(sessionId, session)
    }
    return session
  }

  private async dispatch(sessionId: string, session: Session, operation: string,
    payload: unknown, signal: AbortSignal, current: () => boolean = () => true,
    timeout = operation === 'turn' ? 1500 : 8000) {
    const { generation, instance } = session
    const combined = AbortSignal.any([signal, session.controller.signal])
    const authorized = () => !session.controller.signal.aborted && current() && generation === session.generation &&
      instance !== null && instance === this.runtime.instance(sessionId) &&
      session.selected && this.runtime.permit(sessionId)
    const valid = () => !signal.aborted && authorized()
    if (!authorized()) {
      if (generation === session.generation && session.selected) this.stop(sessionId, session)
      unavailable()
    }
    signal.throwIfAborted()
    const result = await this.runtime.control(sessionId, {
      subtype: 'research_context', version: 1, generation, sessionId, operation, payload,
    }, timeout, combined, valid).catch(() => undefined)
    if (!result || !valid() || result.status === 'cancelled' || result.status === 'unavailable') {
      // Closing an inspector rejects its RPC only. Losing the host, project
      // or permission still invalidates this generation and all of its reads.
      if (signal.aborted && authorized()) signal.throwIfAborted()
      // An unavailable evidence reference doesn't invalidate the session.
      if (generation === session.generation && session.selected &&
          (!result || !valid() || result.status === 'cancelled' || operation !== 'command')) {
        this.stop(sessionId, session)
      }
      signal.throwIfAborted()
      unavailable()
    }
    return result
  }

  private async handshake(sessionId: string, session: Session, signal: AbortSignal, coldTurn?: () => boolean) {
    const instance = this.runtime.instance(sessionId)
    if (instance === null) return
    session.instance = instance
    const reply = await this.dispatch(sessionId, session, 'select',
      { version: 1, memory: 'billion-context' }, signal, coldTurn, coldTurn ? 20_000 : undefined)
    if (reply.generation !== session.generation || reply.version !== 1 || reply.status !== 'selected') unavailable()
    session.pending = false
  }

  private claim(sessionId: string, session: Session, generation: string, content: string): ReturnType<ClaimContextTurn> {
    if (!session.selected || generation !== session.generation) return
    // Claim synchronously, before admission may queue, reject or cancel the message.
    const authorization = session.authorization
    session.authorization = undefined
    if (typeof content !== 'string' || !content.trim() || content.trimStart().startsWith('/')) return
    let used = false
    return async (uuid, current) => {
      if (used || !session.selected || generation !== session.generation) return
      used = true
      await this.beforeTurn(sessionId, session, uuid, current, authorization)
    }
  }

  private async beforeTurn(sessionId: string, session: Session, uuid: string, current: () => boolean,
    authorization: Session['authorization']) {
    const generation = session.generation
    try {
      if (session.clearing) await this.confirmDisabled(sessionId, session)
      if (session.resume && !await session.resume()) unavailable()
      if (!session.selected || !current() || !this.runtime.permit(sessionId) ||
          (!session.pending && this.runtime.instance(sessionId) !== session.instance) ||
          await this.runtime.scope(sessionId, !session.pending) !== session.scope || generation !== session.generation) unavailable()
      const signal = session.controller.signal
      if (!id.safeParse(uuid).success) unavailable()
      // A first message already has to wait for the new CLI's SDK connection.
      // Keep this cold-start wait separate from every subsequent turn.
      if (session.pending) await this.handshake(sessionId, session, signal, current)
      if (!session.selected || generation !== session.generation) unavailable()
      session.resume = undefined
      const validGrant = () => Boolean(authorization && authorization.expires > Date.now() &&
        authorization.model === this.runtime.model(sessionId))
      const authorized = validGrant()
      const reply = await this.dispatch(sessionId, session, 'turn', { uuid, authorized }, signal,
        () => current() && (!authorized || validGrant()))
      if (reply.version !== 1 || reply.generation !== generation || reply.uuid !== uuid || reply.status !== 'ready') unavailable()
    } catch {
      // The user message can proceed normally. Never retry last turn's grant.
      if (session.selected && generation === session.generation) this.stop(sessionId, session)
    }
  }

  private view(sessionId: string, session: Session) {
    const available = this.runtime.permit(sessionId)
    if (!available && session.selected) this.stop(sessionId, session)
    if (session.clearing) unavailable()
    if (session.authorization && (session.authorization.expires <= Date.now() ||
        session.authorization.model !== this.runtime.model(sessionId))) session.authorization = undefined
    return {
      version: 1, sessionId, revision: session.revision, pending: session.pending,
      authorized: Boolean(session.authorization), authorizedUntil: session.authorization?.expires ?? null,
      selection: resolveResearchSelection({ version: 1, memory: session.selected ? 'billion-context' : 'standard' }),
      available: available ? ['memory'] : [],
    }
  }

  async read(sessionId: string) {
    const previous = this.sessions.get(sessionId)
    if (previous?.clearing) await this.confirmDisabled(sessionId, previous)
    const session = await this.session(sessionId)
    if (session.selected && !this.runtime.permit(sessionId)) this.stop(sessionId, session)
    if (session.clearing) await this.confirmDisabled(sessionId, session)
    if (session !== this.sessions.get(sessionId)) unavailable()
    return this.view(sessionId, session)
  }

  async change(sessionId: string, input: z.infer<typeof selectionIntent> | z.infer<typeof authorization>, signal: AbortSignal) {
    const session = await this.session(sessionId)
    signal.throwIfAborted()
    if (session.clearing) unavailable()
    const digest = JSON.stringify(input)
    const prior = session.receipts.get(input.requestId)
    if (prior) {
      if (prior.input !== digest || prior.value.revision !== session.revision) throw ApiError.conflict('Stale request')
      return this.view(sessionId, session)
    }
    if (input.expectedRevision !== session.revision) throw ApiError.conflict('Refresh session selection')
    if ('value' in input) {
      this.stop(sessionId, session)
      const stopped = session.revision
      if (session.clearing) await this.confirmDisabled(sessionId, session)
      if (stopped !== session.revision || session !== this.sessions.get(sessionId)) throw ApiError.conflict('Stale selection')
      signal.throwIfAborted()
      session.clearing = undefined
      session.generation = randomUUID()
      const generation = session.generation
      session.controller = new AbortController()
      if (input.value !== 'standard') {
        if (!this.runtime.permit(sessionId)) unavailable()
        session.selected = session.pending = true
        try {
          await this.handshake(sessionId, session, signal)
          if (!session.selected || generation !== session.generation || signal.aborted ||
              this.sessions.get(sessionId) !== session) unavailable()
          this.runtime.register(sessionId, content => this.claim(sessionId, session, generation, content))
        } catch (error) {
          if (session.selected && generation === session.generation) this.stop(sessionId, session)
          throw error
        }
      }
    } else {
      const model = this.runtime.model(sessionId)
      if (!model || !session.selected || session.pending ||
          !this.runtime.permit(sessionId) || !this.runtime.idle(sessionId)) unavailable()
      session.authorization = { model, expires: Date.now() + 300_000 }
      session.revision = randomUUID()
    }
    const value = this.view(sessionId, session)
    session.receipts.set(input.requestId, { input: digest, value })
    if (session.receipts.size > 64) session.receipts.delete(session.receipts.keys().next().value!)
    return value
  }

  async request(sessionId: string, operation: 'state' | 'command' | 'preview', payload: unknown, signal: AbortSignal) {
    signal.throwIfAborted()
    const active = this.sessions.get(sessionId)
    if (!active?.selected || active.pending) unavailable()
    const generation = active.generation
    const session = await this.session(sessionId)
    if (session !== active || generation !== session.generation || !session.selected || session.pending) unavailable()
    const result = await this.dispatch(sessionId, session, operation, payload, signal)
    if (result.status === 'conflict') throw ApiError.conflict('Refresh context or request a new preview')
    if (operation === 'command') {
      const ack = receipt.safeParse(result)
      if (!ack.success || ack.data.status === 'conflict' ||
          (ack.data.status === 'preview') !== ((payload as { action: string }).action === 'preview-compact')) unavailable()
      return ack.data
    }
    if (result.sessionId !== sessionId) unavailable()
    let scope: string | undefined
    const visible = (ref: EvidenceRef) => {
      scope ??= ref.scopeId
      return ref.scopeId === scope && (ref.kind === 'session' ? ref.sourceId === sessionId :
        ref.kind === 'memory' || ref.kind === 'tool-result')
    }
    if (operation === 'preview') {
      const draft = preview.safeParse(result)
      if (!draft.success || draft.data.previewId !== payload || Buffer.byteLength(JSON.stringify(result)) > 65_536 ||
          draft.data.groups.some(group => !group.refs.every(visible))) unavailable()
      if (Date.parse(draft.data.expiresAt) <= Date.now()) throw ApiError.conflict('Preview expired')
      return draft.data
    }
    const page = contextState.safeParse(result)
    const { after, limit, groupOffset = 0 } = payload as { after: number; limit: number; groupOffset?: number }
    if (!page.success || page.data.events.length > limit || (page.data.groupOffset ?? 0) !== groupOffset ||
        (page.data.nextGroupOffset != null && page.data.nextGroupOffset !== groupOffset + contextPageSize)) unavailable()
    const { events, nextAfter, plan, recent } = page.data
    if (events.some((event, index) => event.sessionId !== sessionId ||
        event.sequence <= (events[index - 1]?.sequence ?? after) || !event.refs.every(visible)) ||
        (nextAfter !== null && nextAfter !== events.at(-1)?.sequence) ||
        plan.some(item => !visible(item.ref) || (item.memory && !visible(item.memory)) ||
          (item.groupRef && (item.ref.kind !== 'tool-result' || !visible(item.groupRef)))) ||
        recent.some(item => item.ref.kind !== 'session' || !visible(item.ref))) unavailable()
    return page.data
  }
}
