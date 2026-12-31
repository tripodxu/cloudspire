// The renderer imports only this data-only module. No service or CLI dependencies.
import { z } from 'zod/v4'
import { researchIdSchema } from '../../../../shared/research.js'

export const MAX_TOOL_BLOCKS = 32
export const MAX_ADVISORS = 32
const count = z.int().nonnegative()
const measured = count.nullable()
const label = z.string().max(256)
const time = z.string().max(64).nullable()

export const usageSchema = z.object({
  input: measured, output: measured, read: measured, write: measured,
  cost: z.number().nonnegative().nullable(),
})
export type Usage = z.infer<typeof usageSchema>

export function unknownUsage(): Usage {
  return { input: null, output: null, read: null, write: null, cost: null }
}

export function promptTokens(usage: Usage) {
  const { input, read, write } = usage
  if (input === null || read === null || write === null) return null
  return Number.isSafeInteger(input + read + write) ? input + read + write : null
}

export function totalTokens(usage: Usage) {
  const prompt = promptTokens(usage)
  return prompt === null || usage.output === null || !Number.isSafeInteger(prompt + usage.output)
    ? null : prompt + usage.output
}

const toolSchema = z.object({
  id: label, name: label.nullable(), inputBytes: measured, resultBytes: measured,
  durationMs: measured, error: z.boolean(),
})

const rowSchema = z.object({
  key: label,
  kind: z.enum(['user', 'request', 'result', 'context', 'compact', 'trace', 'error']),
  timestamp: time,
  offset: count,
  rowId: label.nullable(),
  loc: z.array(z.tuple([count, count])).max(64),
  label: label.nullable(),
  preview: z.string().max(512),
  model: label.nullable(),
  requestId: label.nullable(),
  attempt: measured,
  usage: usageSchema.nullable(),
  modelConflict: z.literal(true).optional(),
  advisors: z.array(z.object({ model: label.nullable(), usage: usageSchema })).max(MAX_ADVISORS).optional(),
  tools: z.array(toolSchema).max(MAX_TOOL_BLOCKS),
  before: measured, after: measured,
  error: z.boolean(),
  truncated: z.boolean(),
  trace: z.object({
    id: label, agentId: label.nullable(), source: label,
    measurement: z.enum(['upstream', 'normalized']).optional(),
    status: z.enum(['ok', 'error', 'pending', 'unknown']),
    bytes: measured, durationMs: measured,
  }).nullable(),
})
export type InsightEvent = z.infer<typeof rowSchema>

// Keep the same winner when the capture spans pages or arrives out of order.
export function preferTrace(a: InsightEvent, b: InsightEvent) {
  const priority = (row: InsightEvent) =>
    (row.trace?.status === 'pending' ? 0 : 4) + (row.usage ? 2 : 0) + (row.truncated ? 0 : 1)
  const diff = priority(b) - priority(a)
  return diff > 0 || (diff === 0 && b.offset > a.offset) ? b : a
}

export const snapshotSchema = z.object({
  version: z.literal(1), sessionId: researchIdSchema, revision: researchIdSchema,
  sourceRevision: z.string().regex(/^[a-f0-9]{64}$/),
})

export const eventPageSchema = snapshotSchema.partial({ sourceRevision: true }).extend({
  events: z.array(rowSchema).max(100),
  cursor: z.string().max(2048).nullable(),
  incomplete: z.boolean(),
  trace: z.enum(['disabled', 'missing', 'available']).optional(),
  priceSource: label,
})
export type EventPage = z.infer<typeof eventPageSchema>

const totalsSchema = z.object({
  requests: count,
  advisors: count.optional(),
  measured: count,
  // These four sums cover the same fully measured requests as "tokens".
  // The cache percentage below can also include prompt-only records.
  breakdown: z.object({ input: count, output: count, read: count, write: count }).optional(),
  priced: count,
  tokens: measured,
  cacheRead: measured,
  prompt: measured,
  cost: z.number().nonnegative().nullable(),
  saved: measured,
})
export type Totals = z.infer<typeof totalsSchema>

export const ACTIVITY_BINS = 48
const activityTime = z.int().min(-8640000000000000).max(8640000000000000)
const agentSchema = z.object({
  id: label, owner: label.nullable(), toolId: label.nullable(), name: label.nullable(),
  state: z.enum(['completed', 'failed', 'pending', 'unknown']),
  inputBytes: measured, resultBytes: measured, durationMs: measured,
  tools: count, toolBytes: measured, totals: totalsSchema,
  activity: z.object({ counts: z.array(count).length(ACTIVITY_BINS), undated: count }).optional(),
})
export type AgentNode = z.infer<typeof agentSchema>
export const agentPageSchema = z.object({
  version: z.literal(1), sessionId: researchIdSchema, revision: researchIdSchema,
  agents: z.array(agentSchema).max(33), incomplete: z.boolean(), priceSource: label,
  activityRange: z.object({ start: activityTime, end: activityTime }).refine(range => range.end >= range.start).optional(),
})

const daySchema = z.object({
  date: z.string().length(10), tokensByModel: z.record(label, count),
  sessionCount: count, messageCount: count, toolCallCount: count,
})
export type Day = z.infer<typeof daySchema>
const ranked = totalsSchema.extend({ id: label, name: label })
export const statsSchema = z.object({
  version: z.literal(1), sessionId: researchIdSchema, revision: researchIdSchema,
  timeZone: label, priceSource: label, incomplete: z.boolean(), sampled: count,
  periods: z.tuple([totalsSchema, totalsSchema, totalsSchema]),
  days: z.array(daySchema).max(366),
  sessions: z.array(ranked).max(100),
  projects: z.array(ranked).max(100),
  models: z.array(ranked).max(100),
})
// Without strictNullChecks, Zod tuple inference includes an unknown rest.
export type InsightStats = Omit<z.infer<typeof statsSchema>, 'periods'> & { periods: [Totals, Totals, Totals] }
