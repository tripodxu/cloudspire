import { z } from 'zod/v4'
import { api } from '@/api/client'
import { changeSelection, readSelection, type SelectionState } from '@/api/researchSelection'
import {
  evidenceRefSchema, isResearchEnabled, researchContextCommandSchema, researchIdSchema,
  type EvidenceRef, type ResearchContextCommand, type ResearchContextEvent, type ResearchContextResult,
} from '../../../src/shared/research'
import { agentPageSchema, eventPageSchema, snapshotSchema, statsSchema } from '../../../src/server/services/research/insights/wire'

export { MAX_TOOL_BLOCKS, preferTrace, promptTokens, totalTokens, unknownUsage } from '../../../src/server/services/research/insights/wire'
export type { AgentNode, EventPage, InsightEvent, InsightStats, Totals, Usage } from '../../../src/server/services/research/insights/wire'
export type { EvidenceRef, ResearchContextCommand, ResearchContextEvent } from '../../../src/shared/research'

export type Selection = SelectionState
const actions = z.enum(['pin', 'unpin', 'archive', 'restore', 'preview-compact', 'apply-compact'])
const refs = z.array(evidenceRefSchema).max(32)
const event: z.ZodType<ResearchContextEvent> = z.object({
  sessionId: researchIdSchema, agentId: researchIdSchema.optional(), requestId: researchIdSchema,
  revision: researchIdSchema, sequence: z.int().positive(), deltaTokens: z.int().nullable(),
  action: z.union([actions, z.enum(['recall', 'offload', 'fallback'])]),
  measurement: z.enum(['reported', 'estimated', 'unavailable']), refs,
})
// Optional read-only extensions of 02's v1 state. input in lastRequest
// already includes both cache buckets. Keep it separate from Usage.input.
const mark = z.enum(['pinned', 'archived', 'summary', 'restored', 'fact', 'project',
  'goal', 'constraint', 'done', 'failed', 'decision', 'next'])
const count = z.int().nonnegative()
export const exchangePageSize = 32
const offset = count.max(250_000).multipleOf(exchangePageSize)
const anchorCount = z.int().min(1).max(32).optional()
const state = z.object({
  version: z.literal(1), sessionId: researchIdSchema, revision: researchIdSchema,
  groupOffset: offset.optional(), nextGroupOffset: offset.nullable().optional(),
  actions: z.array(actions).max(6), events: z.array(event).max(100),
  nextAfter: count.nullable(), gap: z.boolean(), incomplete: z.boolean().optional(),
  recent: z.array(z.object({
    ref: evidenceRefSchema, anchorCount, excerpt: z.string().max(256), kind: mark.optional(),
    foldable: z.boolean(), canPreview: z.boolean(), tools: z.array(z.string().max(256)).max(8),
  })).max(32).optional(),
  plan: z.array(z.object({
    ref: evidenceRefSchema, memory: evidenceRefSchema.optional(), kind: mark,
    groupRef: evidenceRefSchema.optional(), anchorCount,
  })).max(32).optional(),
  lastRequest: z.object({
    requestId: researchIdSchema, model: z.string().min(1).max(512), window: count, reservedOutput: count,
    tools: count, recall: count, summary: count, deltaTokens: z.int().nullable(),
    input: count.nullable(), output: count.nullable(), cacheRead: count.nullable(), cacheWrite: count.nullable(),
  }).nullable().optional(),
})
const preview = z.object({
  version: z.literal(1), sessionId: researchIdSchema, revision: researchIdSchema, previewId: researchIdSchema,
  expiresAt: z.iso.datetime(), estimatedDeltaTokens: z.int(), incomplete: z.boolean(),
  groups: z.array(z.object({
    effect: z.enum(['preserve', 'summarize', 'archive']), refs: z.array(evidenceRefSchema).min(1).max(256), proposedText: z.string().max(65536).optional(),
  })).min(1).max(32),
})
const receipt: z.ZodType<ResearchContextResult> = z.discriminatedUnion('status', [
  z.object({ status: z.literal('preview'), previewId: researchIdSchema, revision: researchIdSchema, estimatedDeltaTokens: z.int() }),
  z.object({ status: z.literal('applied'), revision: researchIdSchema }),
  z.object({ status: z.enum(['conflict', 'unavailable', 'cancelled']) }),
])
export type ContextState = z.infer<typeof state>
export type ContextPreview = z.infer<typeof preview>
export type AgentPage = z.infer<typeof agentPageSchema>

function options(signal: AbortSignal) {
  return { signal, pinServer: true, timeout: 12_000 }
}

function parseSelection({ version, sessionId, revision, moduleRevisions, available, selection, pending }: Selection): Selection {
  if (!available.includes('insights')) throw new Error('Insights unavailable')
  return { version, sessionId, revision, moduleRevisions, available, selection, pending }
}

export function canObserve(owner: Selection) {
  return owner.available.includes('insights') && isResearchEnabled(owner.selection, 'insights')
}

export function canManage(owner: Selection) {
  return canObserve(owner) && !owner.pending && owner.available.includes('memory') && isResearchEnabled(owner.selection, 'memory')
}

function check<T extends { sessionId: string; revision: string }>(value: T, owner: Selection) {
  if (value.sessionId !== owner.sessionId || value.revision !== owner.moduleRevisions.insights) throw new Error('Stale scope')
  return value
}

// Match 02's read boundary. References from distinct projects or sessions
// must never enter one selection, even when an older page has a valid header.
function validateRefs(refs: EvidenceRef[], sessionId: string, scope = refs[0]?.scopeId) {
  if (refs.some(ref => ref.scopeId !== scope || (ref.kind !== 'memory' && ref.kind !== 'tool-result' &&
      (ref.kind !== 'session' || ref.sourceId !== sessionId)))) throw new Error('Wrong reference scope')
  return scope
}

function contextScope(data: ContextState) {
  const refs = data.events.flatMap(event => event.refs)
  for (const { ref } of data.recent ?? []) {
    if (ref.kind !== 'session') throw new Error('Wrong exchange reference')
    refs.push(ref)
  }
  for (const { ref, memory, groupRef } of data.plan ?? []) {
    if ((groupRef && (ref.kind !== 'tool-result' || groupRef.kind !== 'session')) ||
        (memory && memory.kind !== 'memory')) throw new Error('Wrong plan reference')
    refs.push(ref)
    if (memory) refs.push(memory)
    if (groupRef) refs.push(groupRef)
  }
  return validateRefs(refs, data.sessionId)
}

function contextPath(owner: Selection) {
  if (!canManage(owner)) throw new Error('Context unavailable')
  return '/api/research/context/' + researchIdSchema.parse(owner.sessionId)
}

function eventsUrl(owner: Selection, view: string, cursor?: string, agentId?: string) {
  if (!canObserve(owner)) throw new Error('Insights unavailable')
  const query = new URLSearchParams({ revision: owner.moduleRevisions.insights, view, limit: '100' })
  if (cursor) query.set('cursor', cursor)
  if (agentId) query.set('agentId', agentId)
  return '/api/research/insights/' + researchIdSchema.parse(owner.sessionId) + '/events?' + query
}

export const insightsApi = {
  async selection(id: string, signal: AbortSignal) {
    return parseSelection(await readSelection(id, options(signal)))
  },
  async change(owner: Selection, value: boolean, requestId: string, signal: AbortSignal) {
    return parseSelection(await changeSelection(owner.sessionId,
      { module: 'insights', value, expectedRevision: owner.revision, requestId }, options(signal)))
  },
  async events(owner: Selection, signal: AbortSignal, view: 'timeline' | 'trace', cursor?: string, agentId?: string) {
    const response = await api.get(eventsUrl(owner, view, cursor, agentId), options(signal))
    return check(eventPageSchema.parse(response), owner)
  },
  async snapshot(owner: Selection, signal: AbortSignal, agentId?: string) {
    const response = await api.get(eventsUrl(owner, 'snapshot', undefined, agentId), options(signal))
    return check(snapshotSchema.parse(response), owner).sourceRevision
  },
  async agents(owner: Selection, signal: AbortSignal) {
    const response = await api.get(eventsUrl(owner, 'agents'), options(signal))
    return check(agentPageSchema.parse(response), owner)
  },
  async stats(owner: Selection, signal: AbortSignal) {
    if (!canObserve(owner)) throw new Error('Insights unavailable')
    const query = new URLSearchParams({ sessionId: owner.sessionId, revision: owner.moduleRevisions.insights, scope: 'recent',
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone })
    const response = await api.get('/api/research/insights/stats?' + query, options(signal))
    return check(statsSchema.parse(response), owner)
  },
  async state(owner: Selection, after: number, signal: AbortSignal, groupOffset = 0) {
    const suffix = groupOffset === 0 ? '' : '&groupOffset=' + offset.parse(groupOffset)
    const response = await api.get(contextPath(owner) + '/state?limit=100&after=' + after + suffix, options(signal))
    const data = state.parse(response)
    // An old host can only supply the first page. Never render it again
    // under an older page number, or skip over groups on a bad continuation.
    if ((data.groupOffset ?? 0) !== groupOffset ||
        (data.nextGroupOffset != null && (data.groupOffset == null ||
          data.nextGroupOffset !== groupOffset + exchangePageSize))) throw new Error('Wrong exchange page')
    if (data.sessionId !== owner.sessionId || data.events.some(item => item.sessionId !== owner.sessionId)) throw new Error('Wrong session')
    return { ...data, scope: contextScope(data) }
  },
  async command(owner: Selection, command: ResearchContextCommand, signal: AbortSignal) {
    if (command.sessionId !== owner.sessionId) throw new Error('Wrong session')
    const parsed = researchContextCommandSchema.parse(command)
    if ('refs' in parsed) validateRefs(parsed.refs, owner.sessionId)
    signal.throwIfAborted()
    const response = await api.post(contextPath(owner) + '/commands', parsed, options(signal))
    return receipt.parse(response)
  },
  async preview(owner: Selection, previewId: string, revision: string, signal: AbortSignal, scope?: string) {
    const response = await api.get(contextPath(owner) + '/previews/' + researchIdSchema.parse(previewId), options(signal))
    const data = preview.parse(response)
    validateRefs(data.groups.flatMap(group => group.refs), owner.sessionId, scope)
    if (data.previewId !== previewId || data.sessionId !== owner.sessionId || data.revision !== revision ||
        new TextEncoder().encode(JSON.stringify(response)).length > 65536) throw new Error('Invalid preview')
    return data
  },
}
