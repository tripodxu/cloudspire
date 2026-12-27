import type { z } from 'zod/v4'
import { api, ApiError, getBaseUrl } from '@/api/client'
import {
  researchContextCommandSchema,
  researchIdSchema as id,
  type EvidenceRef,
  type ResearchContextCommand,
} from '../../../src/shared/research'
import { contextPageSize, groupOffset, preview, receipt, snapshot } from '../../../src/services/research/context/protocol'

export { contextPageSize }

export type ContextSnapshot = z.infer<typeof snapshot>
export type ContextPreview = z.infer<typeof preview>
export type ContextChange =
  | { action: Exclude<ResearchContextCommand['action'], 'apply-compact'>; ref: EvidenceRef }
  | { action: 'apply-compact'; preview: ContextPreview }

function assertCurrent(server: string, signal: AbortSignal) {
  if (signal.aborted || server !== getBaseUrl()) throw new Error('Context request cancelled')
}

function path(sessionId: string) {
  return `/api/research/context/${id.parse(sessionId)}`
}

function sameReference(a: EvidenceRef, b: EvidenceRef) {
  return a.digest === b.digest && a.scopeId === b.scopeId && a.kind === b.kind && a.sourceId === b.sourceId &&
    a.revision === b.revision && a.unitId === b.unitId && a.start === b.start && a.end === b.end
}

function belongsToContext(ref: EvidenceRef, sessionId: string, scopeId: string) {
  return ref.scopeId === scopeId && (ref.kind === 'memory' || ref.kind === 'tool-result' ||
    (ref.kind === 'session' && ref.sourceId === sessionId))
}

// Management needs only the current snapshot. Inspection owns the event stream.
export async function readContext(sessionId: string, server: string, signal: AbortSignal, offset = 0) {
  assertCurrent(server, signal)
  const page = groupOffset.parse(offset)
  const suffix = page === 0 ? '' : `&groupOffset=${page}`
  const raw = await api.get<unknown>(`${path(sessionId)}/state?after=0&limit=1${suffix}`, { signal, pinServer: true, timeout: 12_000 })
  assertCurrent(server, signal)
  const state = snapshot.parse(raw)
  // A legacy response without offsets can only answer the initial request.
  if ((state.groupOffset ?? 0) !== page ||
      (state.nextGroupOffset != null && state.nextGroupOffset !== page + contextPageSize)) {
    throw new TypeError('Invalid context page')
  }
  const scopeId = state.recent[0]?.ref.scopeId ?? state.plan[0]?.ref.scopeId ?? ''
  if (state.sessionId !== sessionId ||
      state.recent.some(({ ref }) => ref.kind !== 'session' || !belongsToContext(ref, sessionId, scopeId)) ||
      state.plan.some(({ ref, memory, groupRef }) => !belongsToContext(ref, sessionId, scopeId) ||
        (groupRef && (ref.kind !== 'tool-result' || groupRef.kind !== 'session' ||
          !belongsToContext(groupRef, sessionId, scopeId))) ||
        (memory && (memory.kind !== 'memory' || memory.scopeId !== scopeId)))) {
    throw new TypeError('Invalid context session')
  }
  return state
}

export async function changeContext(
  state: ContextSnapshot,
  change: ContextChange,
  server: string,
  signal: AbortSignal,
): Promise<ContextPreview | null> {
  assertCurrent(server, signal)
  const { sessionId, revision } = state
  if (!state.actions.includes(change.action)) throw new TypeError('Unavailable action')
  const onPage = (target: EvidenceRef) => state.recent.some(({ ref }) => sameReference(ref, target)) ||
    state.plan.some(({ ref, groupRef }) => sameReference(ref, target) || (groupRef && sameReference(groupRef, target)))
  if (change.action !== 'apply-compact' && !onPage(change.ref)) {
    throw new TypeError('Exchange is no longer visible')
  }
  if (change.action === 'apply-compact' && (
    change.preview.incomplete || change.preview.revision !== revision ||
    change.preview.sessionId !== sessionId || Date.parse(change.preview.expiresAt) <= Date.now() ||
    !change.preview.groups.some(group => group.refs.some(onPage))
  )) throw new ApiError(409, null)

  const command = researchContextCommandSchema.parse({
    sessionId, expectedRevision: revision, requestId: crypto.randomUUID(), action: change.action,
    ...(change.action === 'apply-compact' ? { previewId: change.preview.previewId } : { refs: [change.ref] }),
  })
  const options = { signal, pinServer: true, timeout: 12_000 }
  const result = receipt.parse(await api.post<unknown>(`${path(sessionId)}/commands`, command, options))
  assertCurrent(server, signal)
  if (result.status === 'conflict' || (result.status === 'preview' && result.revision !== revision)) {
    throw new ApiError(409, null)
  }
  if (result.status === 'applied' && change.action !== 'preview-compact' && result.revision !== revision) return null
  if (result.status !== 'preview' || change.action !== 'preview-compact') {
    throw new TypeError('Unexpected context receipt')
  }

  const raw = await api.get<unknown>(`${path(sessionId)}/previews/${result.previewId}`, options)
  assertCurrent(server, signal)
  if (new TextEncoder().encode(JSON.stringify(raw)).length > 65_536) throw new ApiError(413, null)
  const draft = preview.parse(raw)
  if (draft.sessionId !== sessionId || draft.revision !== revision || draft.previewId !== result.previewId ||
      draft.estimatedDeltaTokens !== result.estimatedDeltaTokens || Date.parse(draft.expiresAt) <= Date.now() ||
      draft.groups.some(group => group.refs.some(ref => !belongsToContext(ref, sessionId, change.ref.scopeId))) ||
      !draft.groups.some(group => group.refs.some(ref => sameReference(ref, change.ref)))) {
    throw new ApiError(409, null)
  }
  return draft
}
