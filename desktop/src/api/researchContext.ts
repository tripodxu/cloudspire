import { api } from '@/api/client'
import { connectionSignal } from '@/api/connectionScope'
import { changeSelection, readSelection, type SelectionState } from '@/api/researchSelection'
import {
  researchIdSchema,
  type ResearchSelection,
} from '../../../src/shared/research'

export type MemoryMode = ResearchSelection['memory']

export type SessionMemory = {
  sessionId: string
  revision: string
  memoryRevision: string
  memory: MemoryMode
  available: boolean
  pending: boolean
  authorized: boolean
  authorizedUntil: number | null
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function parseReceipt(value: unknown, sessionId: string) {
  if (!isObject(value) || value.version !== 1 || value.sessionId !== sessionId ||
      typeof value.authorized !== 'boolean') {
    throw new TypeError('Invalid memory receipt')
  }
  const until = value.authorizedUntil
  if ((until !== null && (typeof until !== 'number' || !Number.isSafeInteger(until))) ||
      value.authorized !== (until !== null)) {
    throw new TypeError('Invalid authorization expiry')
  }
  const authorized = until !== null && until > Date.now()
  return { revision: researchIdSchema.parse(value.revision), authorized, authorizedUntil: authorized ? until : null }
}

function parseSelection(value: SelectionState): SessionMemory {
  const { sessionId, selection, pending, moduleRevisions } = value
  const receipt = parseReceipt(value, sessionId)
  if (typeof pending !== 'boolean' || (selection.memory === 'standard' && (pending || receipt.authorized)) ||
      (receipt.authorized && pending)) throw new TypeError('Invalid memory selection')
  return {
    ...receipt,
    sessionId,
    memoryRevision: moduleRevisions.memory,
    memory: selection.memory,
    available: value.available.includes('memory'),
    pending,
  }
}

export const researchContextApi = {
  async read(sessionId: string, signal: AbortSignal) {
    return parseSelection(await readSelection(sessionId, { signal, timeout: 12_000 }))
  },

  async select(state: SessionMemory, value: MemoryMode, signal: AbortSignal) {
    return parseSelection(await changeSelection(state.sessionId, {
      module: 'memory', value, expectedRevision: state.revision, requestId: crypto.randomUUID(),
    }, { signal, timeout: 12_000 }))
  },

  async authorize(state: SessionMemory, signal: AbortSignal): Promise<SessionMemory> {
    if (state.memory !== 'billion-context' || !state.available || state.pending || state.authorized) {
      throw new TypeError('Memory tools unavailable')
    }
    const scope = connectionSignal()
    const result = await api.post<unknown>(
      `/api/research/context/${researchIdSchema.parse(state.sessionId)}/authorize`,
      { expectedRevision: state.memoryRevision, requestId: crypto.randomUUID() },
      { signal, pinServer: true, timeout: 12_000 },
    )
    const receipt = parseReceipt(result, state.sessionId)
    if (!receipt.authorized || receipt.revision === state.memoryRevision) throw new TypeError('Memory tools not authorized')
    // The authorization receipt names a memory revision, never a CAS token
    // for a subsequent selection change. Refresh without replaying the grant.
    scope.throwIfAborted()
    const current = parseSelection(await readSelection(state.sessionId, { signal, timeout: 12_000 }))
    if (current.memoryRevision !== receipt.revision || !current.authorized ||
        current.authorizedUntil !== receipt.authorizedUntil) throw new TypeError('Authorization expired')
    return current
  },
}
