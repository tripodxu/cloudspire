import { z } from 'zod/v4'
import { api, ApiError, type ApiRequestOptions } from '@/api/client'
import { connectionSignal } from '@/api/connectionScope'
import { researchIdSchema, resolveResearchSelection, type ResearchSelection } from '../../../src/shared/research'

const moduleName = z.enum(['memory', 'insights', 'papers', 'github', 'brainstorm'])
const envelope = z.object({
  version: z.literal(1),
  sessionId: researchIdSchema,
  revision: researchIdSchema,
  moduleRevisions: z.record(moduleName, researchIdSchema),
  available: z.array(moduleName).max(5),
  selection: z.record(z.string(), z.unknown()),
  pending: z.boolean().optional(),
})

export type SelectionState = Omit<z.infer<typeof envelope>, 'selection'> & { selection: ResearchSelection }
type WatchedModule = 'papers' | 'github' | 'brainstorm'
type Change = { requestId: string; expectedRevision: string } & (
  { module: 'memory'; value: ResearchSelection['memory'] } |
  { module: WatchedModule | 'insights'; value: boolean }
)

function path(sessionId: string) {
  return '/api/research/selection/' + researchIdSchema.parse(sessionId)
}

export function selectionWatchPath(sessionId: string, module: WatchedModule, revision: string) {
  return path(sessionId) + '/watch?' + new URLSearchParams({ module, revision: researchIdSchema.parse(revision) })
}

// Only the selection endpoint uses the global revision. A watch or a business
// operation must keep its own revision even when another module is toggled.
function checked<T>(response: T, sessionId: string, change?: Change): T & SelectionState {
  const parsed = envelope.safeParse(response)
  if (!parsed.success || parsed.data.sessionId !== sessionId) throw new ApiError(503, null)
  const { selection: raw, available } = parsed.data
  const selection = resolveResearchSelection(raw)
  const keys = Object.keys(selection) as (keyof ResearchSelection)[]
  // A damaged reply must not look like a successful opt-out via defaulting.
  if (Object.keys(raw).length !== keys.length || keys.some(key => raw[key] !== selection[key]) ||
      new Set(available).size !== available.length || (change && selection[change.module] !== change.value)) {
    throw new ApiError(503, null)
  }
  return { ...response, ...parsed.data, selection }
}

export async function readSelection<T = unknown>(sessionId: string, options: ApiRequestOptions) {
  const scope = connectionSignal()
  options.signal?.throwIfAborted()
  const response = await api.get<T>(path(sessionId), { ...options, pinServer: true })
  scope.throwIfAborted()
  options.signal?.throwIfAborted()
  return checked(response, sessionId)
}

export async function changeSelection<T = unknown>(sessionId: string, change: Change, options: ApiRequestOptions) {
  const scope = connectionSignal()
  options.signal?.throwIfAborted()
  const response = await api.patch<T>(path(sessionId), change, { ...options, pinServer: true })
  scope.throwIfAborted()
  options.signal?.throwIfAborted()
  return checked(response, sessionId, change)
}

export async function closeSelection(
  module: WatchedModule,
  sessionId: string,
  revision: string,
  selectionRevision: string,
  requestId: string,
) {
  const signal = connectionSignal()
  const options = { signal, keepalive: true, timeout: 10_000 }
  try {
    await changeSelection(sessionId, { module, value: false, expectedRevision: selectionRevision, requestId }, options)
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 409 || signal.aborted) throw error
    // Closing the stream may already have revoked our grant. Never disable a
    // replacement, including a newer grant held by another window.
    const current = await readSelection(sessionId, { signal, timeout: 10_000 })
    if (!current.selection[module] || current.moduleRevisions[module] !== revision) return
    if (current.revision === selectionRevision) throw error
    await changeSelection(sessionId, {
      module, value: false, expectedRevision: current.revision, requestId: crypto.randomUUID(),
    }, options)
  }
}
