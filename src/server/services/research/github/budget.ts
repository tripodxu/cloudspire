import { z } from 'zod/v4'
import { researchLimitsSchema } from '../../../../shared/research.js'
import { createResearchRun } from '../../../../services/research/run.js'
import { invalid, unavailable } from './domain.js'
import type { ModelEstimate, ReviewLimits } from './types.js'

export const reviewLimits = researchLimitsSchema.refine(limits =>
  limits.maxModelCalls > 0 && limits.maxModelCalls <= 12 &&
  limits.maxModelTokens > 0 && limits.maxModelTokens <= 1_048_576 &&
  limits.maxContextTokens > 0 && limits.maxContextTokens <= 524_288,
)
export const estimateSchema = z.strictObject({
  inputBytes: z.int().positive().max(524_288),
  maxOutput: z.int().positive().max(1_048_576),
})

// One meter per user-approved review, shared across all turns and retries.
// A text-only request pays for every serialized UTF-8 byte plus framing and
// the protocol's hard output ceiling. This is a reservation, not a bill.
export function reviewBudget(scopeId: string, selection: unknown, signal: AbortSignal, requested: ReviewLimits) {
  const result = reviewLimits.safeParse(requested)
  if (!result.success) invalid()
  const limits = result.data
  const run = createResearchRun({ scopeId, selection, signal, limits })
  let denied = false
  function stop(): never {
    denied = true
    unavailable()
  }
  function check(value: ModelEstimate) {
    const parsed = estimateSchema.safeParse(value)
    if (!parsed.success || denied || !run.enabled('github')) stop()
    const context = value.inputBytes + 1024
    const bound = context + value.maxOutput
    const usage = run.usage()
    if (usage.modelCalls >= limits.maxModelCalls || context + usage.contextTokens > limits.maxContextTokens ||
      usage.modelTokens + usage.reservedTokens + bound > limits.maxModelTokens) stop()
    return { context, bound }
  }
  return {
    check,
    // This critical section is synchronous, including the recheck after any
    // asynchronous permission lookup. A second caller cannot spend the same slot.
    admit(value: ModelEstimate) {
      const { context, bound } = check(value)
      const ticket = run.reserveModel('github', bound)
      if (!ticket) stop()
      try {
        if (!run.consumeContext('github', context)) stop()
      } finally {
        // The local permission receipt does not own the provider's response.
        // Keep the full bound even on a failed, aborted, or unmetered stream.
        ticket.settle()
      }
    },
    meter(sessionId: string) {
      const usage = run.usage()
      return {
        sessionId, calls: usage.modelCalls, tokens: usage.modelTokens + usage.reservedTokens,
        context: usage.contextTokens, limits: { ...limits }, denied,
      }
    },
  }
}
