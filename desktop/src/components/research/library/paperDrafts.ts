import type { KeyboardEvent } from 'react'
import { createStore, type StoreApi } from 'zustand'
import { requestId } from './libraryApi'

export type Attempt = { key: string; id: string }

// Pane changes and detail refreshes unmount both editors. A grant owns
// their transient inputs, never a global project or a persistent copy.
export function createDrafts<T>() {
  const byGrant = new WeakMap<AbortSignal, StoreApi<Map<string, T>>>()
  return (signal: AbortSignal) => {
    const previous = byGrant.get(signal)
    if (previous) return previous
    const store = createStore<Map<string, T>>(() => new Map())
    if (!signal.aborted) {
      byGrant.set(signal, store)
      signal.addEventListener('abort', () => store.setState(new Map(), true), { once: true })
    }
    return store
  }
}

export function attempt(previous: Attempt | undefined, values: unknown[]) {
  const key = JSON.stringify(values)
  return previous?.key === key ? previous : { key, id: requestId() }
}

export function shortcut(event: KeyboardEvent, save: () => void, cancel?: () => void) {
  if (event.nativeEvent.isComposing) return
  if (event.key === 'Escape' && cancel) {
    event.preventDefault()
    event.stopPropagation()
    cancel()
  } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault()
    event.stopPropagation()
    save()
  }
}
