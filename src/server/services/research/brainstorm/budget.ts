import { createResearchRun } from '../../../../services/research/run.js'
import type { ResearchSelection } from '../../../../shared/research.js'
import type { Reason, RunInput, Usage } from './contracts.js'
import type { BoundModel, ModelRequest, ModelResponse } from './inference.js'

export function emptyUsage(): Usage {
  return {
    modelCalls: 0, modelTokens: 0, reservedTokens: 0, contextTokens: 0,
    inputTokens: 0, outputTokens: 0, unreported: 0, networkRequests: 0, replayed: 0,
  }
}

export function recoverUsage(value: Usage): Usage {
  return {
    ...value, modelTokens: value.modelTokens + value.reservedTokens,
    unreported: value.unreported + Number(value.reservedTokens > 0), reservedTokens: 0,
  }
}

type BudgetOptions = {
  scopeId: string
  selection: ResearchSelection
  signal: AbortSignal
  input: RunInput
  prior: Usage
  current: () => boolean
  checkpoint: (usage: Usage) => void
}

type DispatchMeter = {
  /** Read again after asynchronous source checks, immediately before charging. */
  hold: () => { context: number; model: number; calls: number } | undefined
  onReserve: (context: number) => void
  onCharge: (tokens: number) => void
}

function positive(n: number) {
  return Number.isSafeInteger(n) && n > 0
}

// UTF-8 input bytes plus a conservative allowance for provider message framing.
export function contextCost(body: string) {
  return Buffer.byteLength(body) + 1024
}

export function createBudget(options: BudgetOptions) {
  const { input, selection, signal, current, checkpoint } = options
  const base = recoverUsage(options.prior)
  const ledger = createResearchRun({
    scopeId: options.scopeId, selection, signal,
    limits: {
      maxModelCalls: Math.max(0, input.budget.calls - base.modelCalls),
      maxContextTokens: Math.max(0, input.budget.tokens - base.contextTokens),
      maxModelTokens: Math.max(0, input.budget.tokens - base.modelTokens),
    },
  })
  const usage = (): Usage => {
    const change = ledger.usage()
    return {
      ...base, modelCalls: base.modelCalls + change.modelCalls,
      modelTokens: base.modelTokens + change.modelTokens,
      contextTokens: base.contextTokens + change.contextTokens, reservedTokens: change.reservedTokens,
    }
  }
  function available() {
    const used = usage()
    return ledger.enabled('brainstorm') && used.modelCalls < input.budget.calls &&
      used.modelTokens + used.reservedTokens < input.budget.tokens && used.contextTokens < input.budget.tokens
  }

  async function send(
    model: BoundModel, request: ModelRequest, recheck: () => Promise<void>, abort: AbortSignal,
    meter?: DispatchMeter,
  ): Promise<{ result?: string; reason?: Reason }> {
    if (!available()) return { reason: 'budget' }
    if (!current() || model.id !== input.model?.id) return { reason: 'not-authorized' }
    const prepared = await model.prepare(request)
    if (!prepared || typeof prepared.body !== 'string' || !prepared.body.length || !positive(prepared.outputLimit) ||
      prepared.outputLimit > request.maxOutputTokens) return { reason: 'unmetered' }
    const context = contextCost(prepared.body)
    const upper = context + prepared.outputLimit
    function fits() {
      const used = usage()
      const held = meter?.hold()
      return used.modelCalls + 1 + (held?.calls ?? 0) <= input.budget.calls &&
        used.contextTokens + context + (held?.context ?? 0) <= input.budget.tokens &&
        used.modelTokens + used.reservedTokens + upper + (held?.model ?? 0) <= input.budget.tokens
    }
    if (!fits()) return { reason: 'budget' }
    const lifetime = AbortSignal.any([signal, abort])
    lifetime.throwIfAborted()
    await recheck()
    lifetime.throwIfAborted()
    if (!current() || prepared.current?.() === false || model.id !== input.model?.id) return { reason: 'not-authorized' }
    if (!fits()) return { reason: 'budget' }
    const ticket = ledger.reserveModel('brainstorm', upper)
    if (!ticket) return { reason: 'budget' }
    if (!ledger.consumeContext('brainstorm', context)) {
      ticket.settle()
      checkpoint(usage())
      return { reason: 'budget' }
    }
    let settled = false
    const settle = (reported?: ModelResponse['usage']) => {
      if (settled) return
      settled = true
      const known = reported && positive(reported.inputTokens) && positive(reported.outputTokens) &&
        positive(reported.inputTokens + reported.outputTokens)
      if (known) {
        base.inputTokens += reported.inputTokens
        base.outputTokens += reported.outputTokens
        ticket.settle(reported.inputTokens + reported.outputTokens)
      } else {
        base.unreported++
        ticket.settle()
      }
      checkpoint(usage())
      // Concurrent jobs cannot attribute a global ledger delta to one agent.
      meter?.onCharge(known ? reported.inputTokens + reported.outputTokens : upper)
    }
    const cancel = () => {
      // A concurrently revoked lease already has a durable upper bound. Never let
      // a losing writer throw from an EventTarget and terminate the server.
      try { settle() } catch { /* retain the precharge */ }
    }
    try {
      meter?.onReserve(context)
      // Synchronous durable precharge and final permission check. No await before the one physical send.
      checkpoint(usage())
      lifetime.throwIfAborted()
      if (!current() || prepared.current?.() === false) return { reason: 'not-authorized' }
      lifetime.addEventListener('abort', cancel, { once: true })
      const reply = await prepared.send(lifetime)
      settle(reply.usage)
      lifetime.throwIfAborted()
      if (!current()) return { reason: 'not-authorized' }
      if (reply.usage && (reply.usage.inputTokens > context || reply.usage.outputTokens > prepared.outputLimit)) {
        return { reason: 'unmetered' }
      }
      return { result: reply.text }
    } finally {
      lifetime.removeEventListener('abort', cancel)
      settle()
    }
  }
  return {
    usage, send, available,
    replay() { base.replayed++ },
  }
}
