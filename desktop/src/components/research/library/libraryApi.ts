import { api, apiGetBlob, ApiError, getApiUrl, getAuthToken, getBaseUrl } from '@/api/client'
import { connectionSignal } from '@/api/connectionScope'
import { changeSelection, closeSelection, readSelection, selectionWatchPath, type SelectionState } from '@/api/researchSelection'
import type { TranslationKey } from '@/i18n'
import { getDesktopHost } from '@/lib/desktopHost'
import { isLoopbackHostname } from '@/lib/desktopRuntime'
import { isRemoteServerMode } from '@/lib/serverModeState'
import { resolveResearchSelection, type EvidenceRef, type EvidenceLink, type ResearchSelection } from '../../../../../src/shared/research'
import type {
  Attachment, card, CatalogFilter, Labels, LibraryNavigation, Note, Paper, ParseOptions, SourceSelection,
} from '../../../../../src/server/services/research/library/model'

export type { Attachment, CatalogFilter, EvidenceLink, EvidenceRef, Labels, LibraryNavigation, Note, ParseOptions, SourceSelection }
export type NoteEdit = { expectedRevision: string; requestId: string; text: string }
export type NoteCreate = NoteEdit & Pick<Note, 'kind' | 'links'>
export type Entry = ReturnType<typeof card>
export type Detail = Paper & {
  noteCount?: number
  alternativeCount?: number
  versions: { id: string; revision: string; sameWork: boolean; title?: string; edition: Paper['edition']; doi?: string; arxiv?: string }[]
  merges: { id: string; at: string; undone: number }[]
}
export type Catalog = { records: Entry[]; previous?: number; next?: number; incomplete: boolean; indexed: boolean; total: number }
export type Selection = {
  sessionId: string; revision: string; version: 1; selection: ResearchSelection
  available: string[]; picks: SourceSelection[]; chatId?: string; paperScope?: string
}
export type Anchor = {
  page: number; paragraph: number; section: string; method?: 'ocr' | 'text'; minOcrConfidence?: number; pageWidth?: number; pageHeight?: number
  boxes: { x: number; y: number; width: number; height: number; confidence?: number }[]
}
export type Verified = { status: 'verified'; ref: EvidenceRef; quote: string; anchor: Anchor }
export type Located = Verified | { status: 'unavailable' | 'stale' | 'cancelled' }
export type Extract = Pick<Anchor, 'page' | 'section' | 'method' | 'minOcrConfidence'> & { ref: EvidenceRef; quote: string }
export type Comparison = {
  timeline: {
    sourceId: string; title?: string; authors?: string[]; year?: number; doi?: string; arxiv?: string
    annotations: Pick<Labels, 'methods' | 'datasets' | 'experiments' | 'repositories' | 'topics' | 'questions'>
    extracts: Extract[]; citations: { identifier: string; ref: EvidenceRef; to?: string; method?: Anchor['method'] }[]; missing: string[]
  }[]
  gaps: { sourceId: string; question: string }[]
  similar: { from: string; to: string; common: string[]; score: number }[]
  nextCursor?: string; incomplete: boolean; metric: 'jaccard' | 'feature-hash-cosine'
}
export type ReferencePage = {
  references: Pick<Comparison['timeline'][number], 'sourceId' | 'citations'>[]
  nextCursor?: string
  incomplete: boolean
}
export type Job = {
  id: string; status: 'running' | 'completed' | 'cancelled' | 'failed'; total: number
  results: { error?: string; items?: ImportReceipt[]; index: number }[]
}
type ImportReceipt = { id: string; outcome: 'created' | 'updated' | 'unchanged' | 'conflict'; quality?: Attachment['quality']; reparseSuggested?: boolean }
export type ImportResult = Job | { items: ImportReceipt[] }

const prefix = '/api/research/papers/'
export const requestId = () => crypto.randomUUID()
const validId = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,159}$/.test(id)

export function assertPaperReceipt(value: unknown, id: string): asserts value is { id: string; revision: string } {
  if (!value || typeof value !== 'object' || !('id' in value) || value.id !== id ||
      !('revision' in value) || !validId(value.revision)) {
    throw new ApiError(503, 'Unavailable')
  }
}

export function assertNoteReceipt(value: unknown, id: string, noteId?: string) {
  assertPaperReceipt(value, id)
  if (!('noteId' in value) || !validId(value.noteId) ||
      (noteId !== undefined && value.noteId !== noteId)) {
    throw new ApiError(503, 'Unavailable')
  }
}

function validate(state: Selection, sessionId: string, enabled?: boolean) {
  if (state?.version !== 1 || state.sessionId !== sessionId || state.selection?.version !== 1 ||
      typeof state.selection.papers !== 'boolean' || !validId(state.revision) ||
      resolveResearchSelection(state.selection).papers !== state.selection.papers ||
      (state.chatId === undefined ? state.paperScope !== undefined : !validId(state.chatId) || !validId(state.paperScope)) ||
      !Array.isArray(state.available) || !state.available.includes('papers') || !Array.isArray(state.picks) ||
      state.picks.length > 64 || state.picks.some(p => !validId(p?.id) || !validId(p?.sourceId) || !validId(p?.revision) ||
        (p.id === p.sourceId ? p.sourceRevision !== undefined : !validId(p.sourceRevision))) ||
      new Set(state.picks.map(p => p.sourceId)).size !== state.picks.length ||
      !state.selection.papers && (state.picks.length > 0 || state.chatId !== undefined) ||
      enabled !== undefined && state.selection.papers !== enabled) {
    throw new ApiError(503, 'Unavailable')
  }
  return state
}

export function libraryError(error: unknown): TranslationKey {
  if (error instanceof ApiError) {
    switch (error.status) {
      case 400: return 'research.library.invalid'
      case 403: return 'research.library.unauthorized'
      case 404: return 'research.library.unavailable'
      case 409:
        switch ((error.body as { error?: unknown } | null)?.error) {
          case 'AMBIGUOUS_EDITION': return 'research.library.ambiguous'
          case 'REPARSE_INCOMPLETE': return 'research.library.keptRevision'
          default: return 'research.library.changed'
        }
      case 413: return 'research.library.tooLarge'
      case 429: return 'research.library.limited'
    }
  }
  return 'research.library.error'
}

export function titleOf(paper: Pick<Entry | Detail, 'citation' | 'attachments'>) {
  const c = paper.citation
  return c.title || c.doi || c.arxiv || c.url || paper.attachments[0]?.name || ''
}

export function pickOf(p: Pick<Entry, 'id' | 'revision' | 'attachments'>, file?: Pick<Attachment, 'sourceId' | 'revision'>): SourceSelection {
  return { id: p.id, revision: p.revision, sourceId: file?.sourceId ?? p.id, sourceRevision: file?.revision }
}

export function localLibraryAvailable(base = getBaseUrl()) {
  if (!getDesktopHost().isDesktop || isRemoteServerMode() || getBaseUrl() !== base) return false
  try {
    const url = new URL(base)
    return ['http:', 'https:'].includes(url.protocol) && isLoopbackHostname(url.hostname) &&
      !url.username && !url.password && !url.search && !url.hash
  } catch {
    return false
  }
}

export type LibraryGrant = Selection & { selectionRevision: string; owner: AbortSignal }

function paperSelection(raw: SelectionState & Selection, id: string, enabled?: boolean) {
  const { version, sessionId, selection, available, picks, chatId, paperScope, moduleRevisions } = raw
  return validate({ version, sessionId, selection, available, picks, chatId, paperScope, revision: moduleRevisions.papers }, id, enabled)
}

export async function openLibrary(sessionId: string, signal: AbortSignal) {
  signal.throwIfAborted()
  if (!validId(sessionId)) throw new ApiError(400, 'Session unavailable')
  const base = getBaseUrl()
  const owner = connectionSignal()
  if (!localLibraryAvailable(base)) throw new ApiError(403, 'Local only')
  const current = await readSelection<Selection>(sessionId, { signal })
  if (paperSelection(current, sessionId).selection.papers) throw new ApiError(409, 'Already active')
  signal.throwIfAborted()
  if (owner.aborted || !localLibraryAvailable(base)) throw new ApiError(403, 'Server changed')
  // Keep the receipt even if the tab closes during activation so that the
  // newly issued permission can be revoked immediately.
  const receipt = await changeSelection<Selection>(sessionId, {
    module: 'papers', requestId: requestId(), value: true, expectedRevision: current.revision,
  }, { signal: owner })
  const state: LibraryGrant = { ...paperSelection(receipt, sessionId, true), owner, selectionRevision: receipt.revision }
  if (signal.aborted) {
    await closeLibrary(state, base)
    signal.throwIfAborted()
  }
  if (owner.aborted || !localLibraryAvailable(base)) throw new ApiError(403, 'Server changed')
  return { state, base }
}

export async function closeLibrary(state: LibraryGrant, base: string, command = requestId()) {
  if (state.owner.aborted || !localLibraryAvailable(base)) throw new ApiError(403, 'Server changed')
  await closeSelection('papers', state.sessionId, state.revision, state.selectionRevision, command)
}

export async function watchLibrary(state: LibraryGrant, base: string, signal: AbortSignal) {
  const token = getAuthToken()
  if (!token || state.owner.aborted || !localLibraryAvailable(base)) throw new ApiError(403, 'Server changed')
  const handshake = new AbortController()
  const timeout = setTimeout(() => handshake.abort(), 10_000)
  const lifetime = AbortSignal.any([signal, state.owner, handshake.signal])
  try {
    lifetime.throwIfAborted()
    const path = selectionWatchPath(state.sessionId, 'papers', state.revision)
    const response = await fetch(getApiUrl(path), {
      method: 'GET', headers: { Authorization: 'Bearer ' + token }, signal: lifetime, cache: 'no-store', redirect: 'error',
    })
    if (!response.ok || !response.body) throw new ApiError(response.status, null)
    const reader = response.body.getReader()
    const cancel = () => { void reader.cancel().catch(() => {}) }
    lifetime.addEventListener('abort', cancel, { once: true })
    try {
      // 04 acknowledges ownership with one byte, then holds the grant open.
      // Never mount the catalog until the server has accepted this reader.
      const ack = await reader.read()
      lifetime.throwIfAborted()
      if (ack.done || ack.value.length !== 1 || ack.value[0] !== 1 || !localLibraryAvailable(base)) {
        throw new ApiError(503, 'Watch unavailable')
      }
      const closed = reader.read().then(() => {}, () => {}).finally(() => {
        lifetime.removeEventListener('abort', cancel)
        cancel()
      })
      return { closed }
    } catch (error) {
      lifetime.removeEventListener('abort', cancel)
      cancel()
      throw error
    }
  } finally {
    clearTimeout(timeout)
  }
}

// Bound to the local server and activation receipt. Losing either cancels
// ongoing reads. Mutable selection and evidence never go into localStorage.
export function libraryApi(sessionId: string, revision: string, base: string, signal: AbortSignal) {
  const owner = connectionSignal()
  const route = (action: string) => {
    signal.throwIfAborted()
    if (owner.aborted || !localLibraryAvailable(base)) throw new ApiError(403, 'Server changed')
    return prefix + action + '?' + new URLSearchParams({ sessionId, revision })
  }
  const options = (cancel?: AbortSignal) => ({ pinServer: true, signal: AbortSignal.any(cancel ? [signal, owner, cancel] : [signal, owner]), timeout: 60_000 })
  const receive = async <T>(request: Promise<T>, cancel?: AbortSignal): Promise<T> => {
    const value = await request
    signal.throwIfAborted()
    cancel?.throwIfAborted()
    if (owner.aborted || !localLibraryAvailable(base)) throw new ApiError(403, 'Server changed')
    return value
  }
  const assert = (result: Selection) => {
    signal.throwIfAborted()
    if (owner.aborted || !localLibraryAvailable(base)) throw new ApiError(403, 'Server changed')
    if (result.revision !== revision) throw new ApiError(403, 'Selection changed')
    return validate(result, sessionId, true)
  }
  return {
    signal,
    async state() {
      route('selection')
      return assert(paperSelection(await readSelection<Selection>(sessionId, options()), sessionId))
    },
    async choose(picks: SourceSelection[]) {
      return assert(await api.post<Selection>(route('choose'), { requestId: requestId(), picks }, options()))
    },
    async chat(targetSessionId: string, expectedPicks: SourceSelection[]) {
      return assert(await api.post<Selection>(route('chat'), { requestId: requestId(), targetSessionId, expectedPicks, shareWithModel: true }, options()))
    },
    get: async <T>(action: string, cancel?: AbortSignal) => receive(api.get<T>(route(action), options(cancel)), cancel),
    post: async <T>(action: string, data: unknown, cancel?: AbortSignal) => receive(api.post<T>(route(action), data, options(cancel)), cancel),
    update: async (id: string, data: unknown) => receive(api.patch(route(id), data, options())),
    remove: async (id: string, data?: unknown) => receive(api.delete(route(id), data, options())),
    file: async (sourceId: string, cancel?: AbortSignal) =>
      receive(apiGetBlob(route('file/' + sourceId), { ...options(cancel), cache: 'no-store' }), cancel),
    locate: async (ref: EvidenceRef, cancel?: AbortSignal) => receive(api.post<Located>(route('locate'), { ref }, options(cancel)), cancel),
  }
}
export type LibraryApi = ReturnType<typeof libraryApi>
