import { z } from 'zod/v4'
import { evidenceRefSchema, researchIdSchema as id } from '../../../shared/research.js'

// Shared by the CLI ledger, the host response boundary and the local manager.
// Persistence preserves compatible extra fields. Outbound DTOs strip them.
export const markKind = z.enum([
  'pinned', 'archived', 'summary', 'restored', 'fact', 'project',
  'goal', 'constraint', 'done', 'failed', 'decision', 'next',
])
const anchorCount = z.int().min(1).max(32).optional()
const action = z.enum(['pin', 'unpin', 'archive', 'restore', 'preview-compact', 'apply-compact'])
const count = z.int().nonnegative()
export const contextPageSize = 32
export const maxGroupOffset = 250_000
export const groupOffset = count.max(maxGroupOffset).multipleOf(contextPageSize)
export const meter = z.object({
  requestId: id, model: z.string().min(1).max(512), window: count, reservedOutput: count,
  tools: count, recall: count, summary: count, deltaTokens: z.int().nullable(),
  input: count.nullable(), output: count.nullable(), cacheRead: count.nullable(), cacheWrite: count.nullable(),
})
export const snapshot = z.object({
  version: z.literal(1), sessionId: id, revision: id,
  actions: z.array(action), incomplete: z.boolean(),
  groupOffset: groupOffset.optional(),
  nextGroupOffset: groupOffset.nullable().optional(),
  recent: z.array(z.object({
    ref: evidenceRefSchema,
    kind: markKind.optional(), anchorCount,
    excerpt: z.string().max(100),
    tools: z.array(id).max(8),
    foldable: z.boolean(),
    canPreview: z.boolean(),
  })).max(32),
  plan: z.array(z.object({
    kind: markKind, ref: evidenceRefSchema, memory: evidenceRefSchema.optional(), anchorCount,
    groupRef: evidenceRefSchema.refine(ref => ref.kind === 'session').optional(),
  })).max(32),
  lastRequest: meter.nullable(),
})
export const receipt = z.discriminatedUnion('status', [
  z.object({ status: z.literal('applied'), revision: id }),
  z.object({ status: z.literal('preview'), revision: id, previewId: id, estimatedDeltaTokens: z.int() }),
  z.object({ status: z.literal('conflict') }),
])
export const preview = z.object({
  version: z.literal(1), sessionId: id, revision: id, previewId: id,
  expiresAt: z.iso.datetime(), estimatedDeltaTokens: z.int(), incomplete: z.boolean(),
  groups: z.array(z.object({
    effect: z.enum(['archive', 'summarize', 'preserve']),
    refs: z.array(evidenceRefSchema).min(1),
    proposedText: z.string().max(4096).optional(),
  })).min(1).max(32),
})

export const contextEvent = z.object({
  sessionId: id,
  requestId: id,
  revision: id,
  sequence: z.int().positive(),
  action: z.enum(['pin', 'unpin', 'archive', 'restore', 'preview-compact', 'apply-compact', 'recall', 'offload', 'fallback']),
  deltaTokens: z.int().nullable(),
  measurement: z.enum(['estimated', 'reported', 'unavailable']),
  refs: z.array(evidenceRefSchema).max(32),
})

export const contextState = snapshot.extend({
  events: z.array(contextEvent).max(100),
  nextAfter: z.int().positive().nullable(),
  gap: z.boolean(),
})
export type ContextState = z.infer<typeof contextState>
export type MarkKind = z.infer<typeof markKind>
export type Meter = z.infer<typeof meter>
export type Preview = z.infer<typeof preview>
