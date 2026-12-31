import { connectionSignal } from './connectionScope'

// Share only the lifetime of an explicit mode write. Readers still consult
// the host for the mode, and no message or one-shot permission is retained.
const saving = new WeakMap<AbortSignal, Map<string, Promise<void>>>()
const listeners = new Set<() => void>()

export function watchMemoryWrites(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function pendingMemoryChange(sessionId: string) {
  return saving.get(connectionSignal())?.get(sessionId)
}

export function beginMemoryChange(scope: AbortSignal, sessionId: string) {
  const changes = saving.get(scope) ?? new Map<string, Promise<void>>()
  saving.set(scope, changes)
  let done!: () => void
  const completion = new Promise<void>(resolve => { done = resolve })
  changes.set(sessionId, completion)
  for (const listener of listeners) listener()
  return () => {
    if (changes.get(sessionId) !== completion) return
    changes.delete(sessionId)
    done()
    for (const listener of listeners) listener()
  }
}
