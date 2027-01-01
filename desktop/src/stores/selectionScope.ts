import { useSyncExternalStore } from 'react'
import type { Locale } from '@/i18n'

type Binding = Readonly<{ paperScope: string; ownerId: string; count: number; language?: Locale }>
type Scope = Binding & { readonly active: boolean }

// Only the server can grant tool access. This in-memory receipt *requires*
// that binding on a send. An expired draft must never become an ordinary
// prompt by losing its marker, including when an inactive tab is reopened.
const scopes = new Map<string, Scope>()
const changed = new Set<() => void>()
const retired = new Set<(id: string) => void>()

export function getSelectionScope(sessionId: string) {
  return scopes.get(sessionId)
}

function subscribe(listener: () => void) {
  changed.add(listener)
  return () => { changed.delete(listener) }
}

export function useSelectionScope(sessionId: string | null | undefined) {
  const read = () => sessionId ? getSelectionScope(sessionId) : undefined
  return useSyncExternalStore(subscribe, read, read)
}

export function subscribeSelectionExpiry(listener: (sessionId: string) => void) {
  retired.add(listener)
  return () => { retired.delete(listener) }
}

export function expireSelectionScope(sessionId: string, expected?: string) {
  const current = scopes.get(sessionId)
  if (!current?.active || (expected !== undefined && expected !== current.paperScope)) return
  scopes.set(sessionId, { ...current, active: false })
  retired.forEach(listener => listener(sessionId))
  changed.forEach(listener => listener())
}

export function bindSelectionScope(sessionId: string, binding: Binding) {
  const current = scopes.get(sessionId)
  if (current?.paperScope === binding.paperScope) return
  expireSelectionScope(sessionId)
  const { paperScope, ownerId, count, language } = binding
  scopes.set(sessionId, { paperScope, ownerId, count, language, active: true })
  changed.forEach(listener => listener())
}
