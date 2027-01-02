import { useEffect } from 'react'
import { create } from 'zustand'
import { sessionCollaborationApi, type SessionDelegationSnapshot } from '@/api/sessionCollaboration'
import {
  buildDelegatedSessionRows,
  delegationChangeSummaries,
  type DelegatedSessionRow,
  type DelegationChangeSummary,
} from '@/components/sessionDelegation/sessionDelegationModel'
import { t } from '@/i18n'
import { useChatStore } from './chatStore'
import { useUIStore } from './uiStore'
import { samePollSnapshot } from './samePollSnapshot'

export type SessionDelegationEntry = {
  snapshot: SessionDelegationSnapshot | null
  /**
   * Derived once per snapshot and kept by identity while unchanged: the tab bar
   * and the session page pass this array into the shared Activity model cache,
   * which compares its inputs item by item.
   */
  rows: DelegatedSessionRow[]
  changes: DelegationChangeSummary[]
  error: string | null
  manageOpen: boolean
}

export const EMPTY_DELEGATED_SESSION_ROWS: DelegatedSessionRow[] = []
const EMPTY_CHANGES: DelegationChangeSummary[] = []
const EMPTY: SessionDelegationEntry = { snapshot: null, rows: EMPTY_DELEGATED_SESSION_ROWS, changes: EMPTY_CHANGES, error: null, manageOpen: false }
const reads = new Map<string, Promise<void>>()

function keepIfEqual<T>(previous: T[], next: T[], empty: T[]): T[] {
  if (next.length === 0) return empty
  return samePollSnapshot(previous, next) ? previous : next
}

type SessionDelegationState = {
  bySession: Record<string, SessionDelegationEntry>
  /**
   * Polls share a read already in flight. After a mutation pass `fresh`: a read
   * that started before it may answer with the state before it.
   */
  refresh: (sessionId: string, options?: { fresh?: boolean }) => Promise<void>
  setSnapshot: (sessionId: string, snapshot: SessionDelegationSnapshot) => void
  setManageOpen: (sessionId: string, open: boolean) => void
  clearSession: (sessionId: string) => void
}

export const useSessionDelegationStore = create<SessionDelegationState>((set, get) => {
  // Sessions share the state file, so a reset is identified by its backup, not the session being polled.
  const notifiedResetBackups = new Set<string>()
  const update = (id: string, fn: (entry: SessionDelegationEntry) => SessionDelegationEntry) => set(state => ({
    bySession: { ...state.bySession, [id]: fn(state.bySession[id] ?? EMPTY) },
  }))
  const apply = (entry: SessionDelegationEntry, snapshot: SessionDelegationSnapshot): SessionDelegationEntry => ({
    ...entry,
    snapshot,
    rows: keepIfEqual(entry.rows, buildDelegatedSessionRows(snapshot), EMPTY_DELEGATED_SESSION_ROWS),
    changes: keepIfEqual(entry.changes, delegationChangeSummaries(snapshot), EMPTY_CHANGES),
    error: null,
  })
  return {
    bySession: {},
    refresh: (id, options) => {
      const pending = reads.get(id)
      if (pending && !options?.fresh) return pending
      const request: Promise<void> = (async () => {
        // Let the earlier read land first so it cannot overwrite this one.
        if (pending) await pending
        try {
          const snapshot = await sessionCollaborationApi.get(id)
          const current = get().bySession[id]
          if (!current || current.error !== null || !samePollSnapshot(current.snapshot, snapshot)) {
            update(id, entry => apply(entry, snapshot))
          }
          const backup = snapshot.stateResetBackup
          if (backup && !notifiedResetBackups.has(backup)) {
            notifiedResetBackups.add(backup)
            useUIStore.getState().addToast({ type: 'info', message: t('delegation.stateReset', { backup }) })
          }
        } catch (error) {
          update(id, entry => ({ ...entry, error: error instanceof Error ? error.message : String(error) }))
        }
      })().finally(() => {
        if (reads.get(id) === request) reads.delete(id)
      })
      reads.set(id, request)
      return request
    },
    setSnapshot: (id, snapshot) => update(id, entry => apply(entry, snapshot)),
    setManageOpen: (id, open) => {
      if ((get().bySession[id]?.manageOpen ?? false) === open) return
      update(id, entry => ({ ...entry, manageOpen: open }))
    },
    clearSession: (id) => {
      if (!(id in get().bySession)) return
      set((state) => {
        const { [id]: _, ...rest } = state.bySession
        return { bySession: rest }
      })
    },
  }
})

const DELEGATION_POLL_BASE_MS = 2_000
const DELEGATION_POLL_IDLE_MS = 15_000
const DELEGATION_POLL_MAX_BACKOFF_MS = 30_000

function getDelegationPollDelayMs(sessionId: string, consecutiveFailures: number): number {
  if (consecutiveFailures > 0) {
    return Math.min(DELEGATION_POLL_MAX_BACKOFF_MS, DELEGATION_POLL_BASE_MS * 2 ** Math.min(consecutiveFailures, 4))
  }
  const entry = useSessionDelegationStore.getState().bySession[sessionId]
  const chat = useChatStore.getState().sessions[sessionId]
  const hasActiveContext = Boolean(
    entry?.manageOpen ||
    (entry?.rows.length ?? 0) > 0 ||
    (chat && (chat.chatState !== 'idle' || chat.cliRunState === 'running')),
  )
  return hasActiveContext ? DELEGATION_POLL_BASE_MS : DELEGATION_POLL_IDLE_MS
}

/** Server state outlives navigation and reload; poll fast while active/delegating and back off while idle. */
export function useSessionDelegationSync(sessionId: string | null | undefined): void {
  const isChatBusy = useChatStore((state) => {
    if (!sessionId) return false
    const session = state.sessions[sessionId]
    return Boolean(session && (session.chatState !== 'idle' || session.cliRunState === 'running'))
  })

  useEffect(() => {
    if (!sessionId) return
    let cancelled = false
    let timer: number | null = null
    let consecutiveFailures = 0

    const clearTimer = () => {
      if (timer !== null) {
        window.clearTimeout(timer)
        timer = null
      }
    }

    const scheduleNext = () => {
      if (cancelled) return
      clearTimer()
      const delay = getDelegationPollDelayMs(sessionId, consecutiveFailures)
      timer = window.setTimeout(() => {
        timer = null
        void tick()
      }, delay)
    }

    const tick = async () => {
      if (cancelled) return
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        scheduleNext()
        return
      }
      await useSessionDelegationStore.getState().refresh(sessionId)
      if (cancelled) return
      const hasError = Boolean(useSessionDelegationStore.getState().bySession[sessionId]?.error)
      consecutiveFailures = hasError ? consecutiveFailures + 1 : 0
      scheduleNext()
    }

    const onVisibilityChange = () => {
      if (cancelled || document.visibilityState === 'hidden') return
      consecutiveFailures = 0
      clearTimer()
      void tick()
    }

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange)
    }
    const onCollaborationUpdated = (event: Event) => {
      if (cancelled) return
      const detail = (event as CustomEvent<{ sessionId?: string }>).detail
      if (detail?.sessionId && detail.sessionId !== sessionId) return
      consecutiveFailures = 0
      clearTimer()
      void useSessionDelegationStore.getState().refresh(sessionId, { fresh: true }).finally(() => {
        if (!cancelled) scheduleNext()
      })
    }
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('cloudspire:session-collaboration-updated', onCollaborationUpdated)
    }
    void tick()

    return () => {
      cancelled = true
      clearTimer()
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange)
      }
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('cloudspire:session-collaboration-updated', onCollaborationUpdated)
      }
    }
  }, [isChatBusy, sessionId])
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('cloudspire:session-closed', (event) => {
    const detail = (event as CustomEvent<{ sessionId?: string }>).detail
    if (detail?.sessionId) {
      useSessionDelegationStore.getState().clearSession(detail.sessionId)
    }
  })
}
