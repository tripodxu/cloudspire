import { ApiError, getBaseUrl } from '@/api/client'
import { connectionSignal } from '@/api/connectionScope'
import {
  closeLibrary, libraryApi, localLibraryAvailable, openLibrary, requestId, watchLibrary,
  type LibraryApi, type LibraryGrant,
} from './libraryApi'

export type LibraryLease = {
  state: LibraryGrant
  base: string
  api: LibraryApi
  closed: Promise<void>
  subscribe(changed: () => void): () => void
  close(): Promise<void>
}

// One acknowledged reader per renderer and server session. Other windows
// must still obtain their own grant, never adopt a server-side selection.
const readers = new Map<string, ReturnType<typeof connect>>()

function connect(sessionId: string, owner: AbortSignal, base: string) {
  const lifetime = new AbortController()
  let opened: Awaited<ReturnType<typeof openLibrary>> | undefined
  let command: ReturnType<typeof requestId>
  let closing: Promise<void> | undefined
  const ready = openLibrary(sessionId, lifetime.signal).then(async value => {
    opened = value
    command = requestId()
    lifetime.signal.throwIfAborted()
    const watch = await watchLibrary(value.state, value.base, lifetime.signal)
    lifetime.signal.throwIfAborted()
    void watch.closed.then(revoke, revoke)
    return value
  })
  const reader = { base, owner, ready, signal: lifetime.signal, users: 0, close, updates: new EventTarget() }
  owner.addEventListener('abort', revoke, { once: true, signal: lifetime.signal })
  window.addEventListener('pagehide', revoke, { once: true, signal: lifetime.signal })
  void ready.catch(revoke)

  function revoke() {
    void close().catch(() => {})
  }

  async function disconnect() {
    // An activation PATCH may finish after its last consumer has left.
    if (!opened) await ready.catch(() => {})
    if (opened && !owner.aborted && localLibraryAvailable(base)) {
      await closeLibrary(opened.state, base, command)
    }
  }

  function forget() {
    owner.removeEventListener('abort', forget)
    if (readers.get(sessionId) === reader) readers.delete(sessionId)
  }

  function close(): Promise<void> {
    if (closing) return closing
    lifetime.abort()
    closing = disconnect().then(forget, error => {
      // A closed workspace may no longer have a retry button. Reconcile its
      // original command on the next acquire, only on the same connection.
      if (owner.aborted || !localLibraryAvailable(base)) forget()
      else owner.addEventListener('abort', forget, { once: true })
      closing = undefined
      throw error
    })
    return closing
  }
  return reader
}

export async function acquireLibrary(sessionId: string, signal: AbortSignal): Promise<LibraryLease> {
  signal.throwIfAborted()
  const owner = connectionSignal()
  const base = getBaseUrl()
  let reader = readers.get(sessionId)
  // Wait for the previous close to settle before attempting a new activation.
  while (reader?.owner === owner && reader.signal.aborted) {
    await reader.close()
    reader = readers.get(sessionId)
  }
  signal.throwIfAborted()
  if (owner.aborted || !localLibraryAvailable(base)) throw new ApiError(403, 'Server changed')
  if (!reader || reader.owner !== owner || reader.base !== base) {
    reader = connect(sessionId, owner, base)
    readers.set(sessionId, reader)
  }
  const shared = reader
  shared.users++
  const client = new AbortController()
  const lifetime = AbortSignal.any([client.signal, shared.signal])
  const closed = new Promise<void>(resolve => lifetime.addEventListener('abort', () => resolve(), { once: true }))
  let last = false
  function close() {
    if (!client.signal.aborted) {
      last = --shared.users === 0
      client.abort()
    }
    return last ? shared.close() : Promise.resolve()
  }
  signal.addEventListener('abort', () => { void close().catch(() => {}) }, { once: true, signal: lifetime })
  try {
    const value = await shared.ready
    lifetime.throwIfAborted()
    if (owner.aborted || !localLibraryAvailable(base)) throw new ApiError(403, 'Server changed')
    const clientApi = libraryApi(sessionId, value.state.revision, base, lifetime)
    // A viewer may already be open when the agent finishes importing. Notify
    // sibling leases of a change, without broadcasting any papers or text.
    const origin = Symbol()
    const api: LibraryApi = {
      ...clientApi,
      async choose(picks) {
        const result = await clientApi.choose(picks)
        shared.updates.dispatchEvent(new CustomEvent('selection', { detail: origin }))
        return result
      },
    }
    function subscribe(changed: () => void) {
      const observer = (event: Event) => {
        if ((event as CustomEvent).detail !== origin) changed()
      }
      shared.updates.addEventListener('selection', observer, { signal: lifetime })
      return () => shared.updates.removeEventListener('selection', observer)
    }
    return { ...value, api, closed, close, subscribe }
  } catch (error) {
    await close().catch(() => {})
    throw error
  }
}
