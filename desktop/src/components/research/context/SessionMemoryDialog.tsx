import { useEffect, useId, useRef, useState } from 'react'
import { ChevronRight, Clock3, MessageSquare, Shield, ShieldCheck } from 'lucide-react'
import { ApiError, getAuthToken, getBaseUrl } from '@/api/client'
import { connectionSignal } from '@/api/connectionScope'
import { ContextManager } from '@/components/research/context/ContextManager'
import type { MemoryMode, SessionMemory } from '@/api/researchContext'
import { Button } from '@/components/ui/Button'
import { ErrorState } from '@/components/ui/ErrorState'
import { LoadingState } from '@/components/ui/LoadingState'
import { Modal } from '@/components/ui/Modal'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { useTranslation } from '@/i18n'
import { isDesktopRuntime, isLoopbackHostname } from '@/lib/desktopRuntime'
import { isPublicAccessRuntime } from '@/lib/publicAccessRuntime'
import { isTouchH5Document } from '@/lib/touchH5'
import { useChatStore, type PerSessionState } from '@/stores/chatStore'
import { useServerConnectionStore } from '@/stores/serverConnectionStore'
import { useSessionStore } from '@/stores/sessionStore'
import type { SessionListItem } from '@/types/session'

function localDesktop() {
  if (isPublicAccessRuntime() || isTouchH5Document()) return false
  try {
    const server = new URL(getBaseUrl())
    if (!isLoopbackHostname(server.hostname)) return false
    if (isDesktopRuntime()) return Boolean(getAuthToken())
    // The development renderer can share an authenticated local proxy.
    return import.meta.env.DEV && window.location.origin === server.origin
  } catch {
    return false
  }
}

function supportsMemory(session?: SessionListItem | null) {
  return !!session && !session.archived && session.agentProfile !== 'lean' &&
    session.runtimeProviderId !== 'antigravity-acp'
}

// The sidebar, settings and the in-chat panel own separate dialogs. Share
// invalidations only, never a cached choice, credentials or a one-shot grant.
type MemoryChange = 'changing' | 'refresh' | 'unconfirmed' | Pick<SessionMemory, 'revision' | 'memoryRevision' | 'pending'>
const observers = new Set<(scope: AbortSignal, id: string, change: MemoryChange) => void>()

type Target = Pick<SessionListItem, 'id' | 'workDir' | 'projectPath'> & {
  activeId: string | null
  generation: number
  server: string
  scope: AbortSignal
}

// A choice belongs to the session, not the page that opened the dialog.
// Share only a completion barrier. A remounted reader must query the host
// again; neither the chosen mode nor any one-shot grant is cached here.
const saving = new WeakMap<AbortSignal, Map<string, Promise<void>>>()

export function pendingMemoryChange(sessionId: string) {
  return saving.get(connectionSignal())?.get(sessionId)
}

function trackChoice(target: Target, controller: AbortController, onCancel: () => void) {
  const { id, scope } = target
  const changes = saving.get(scope) ?? new Map<string, Promise<void>>()
  saving.set(scope, changes)
  let done!: () => void
  const completion = new Promise<void>(resolve => { done = resolve })
  changes.set(id, completion)
  const abort = () => {
    controller.abort()
    onCancel()
  }
  const check = () => {
    const connection = useServerConnectionStore.getState()
    const { sessions, activeSessionId } = useSessionStore.getState()
    const session = sessions.find(item => item.id === id)
    if (scope.aborted || !localDesktop() || target.server !== getBaseUrl() ||
        connection.activeMode !== 'local' || connection.switching || connection.switchGeneration !== target.generation ||
        activeSessionId !== target.activeId || !session || !supportsMemory(session) ||
        session.workDir !== target.workDir || session.projectPath !== target.projectPath) abort()
  }
  const stopSession = useSessionStore.subscribe(check)
  const stopConnection = useServerConnectionStore.subscribe(check)
  scope.addEventListener('abort', abort, { once: true })
  const finish = () => {
    if (changes.get(id) !== completion) return
    stopSession()
    stopConnection()
    scope.removeEventListener('abort', abort)
    controller.signal.removeEventListener('abort', finish)
    changes.delete(id)
    done()
  }
  controller.signal.addEventListener('abort', finish, { once: true })
  check()
  return finish
}

export function watchSessionMemory(sessionId: string, onChange: (change: MemoryChange) => void) {
  const current = connectionSignal()
  const observer = (scope: AbortSignal, id: string, change: MemoryChange) => {
    if (current === scope && !scope.aborted && id === sessionId) onChange(change)
  }
  observers.add(observer)
  return () => { observers.delete(observer) }
}

// Opening a menu or browsing project memories does not read the research API.
// Forget the target on a session or server switch, even if the IDs later match.
export function useSessionMemoryDialog() {
  const generation = useServerConnectionStore(s =>
    s.activeMode === 'local' && !s.switching ? s.switchGeneration : null,
  )
  const [target, setTarget] = useState<Target | null>(null)
  const session = useSessionStore(s => target && target.activeId === s.activeSessionId
    ? s.sessions.find(item => item.id === target.id && !item.archived)
    : null)
  const visible = generation !== null && localDesktop()
  const valid = visible && target && session && supportsMemory(session) &&
    target.workDir === session.workDir && target.projectPath === session.projectPath &&
    target.generation === generation && !target.scope.aborted && target.server === getBaseUrl()
  useEffect(() => {
    if (!target) return
    const clear = () => setTarget(current => current === target ? null : current)
    if (!valid || target.scope.aborted) {
      clear()
      return
    }
    target.scope.addEventListener('abort', clear, { once: true })
    return () => target.scope.removeEventListener('abort', clear)
  }, [target, valid])

  return {
    visible,
    supportsMemory,
    open(id: string) {
      if (!visible || generation === null) return
      const { sessions, activeSessionId } = useSessionStore.getState()
      const item = sessions.find(candidate => candidate.id === id)
      if (!item || !supportsMemory(item)) return
      setTarget({ id, activeId: activeSessionId, projectPath: item.projectPath, workDir: item.workDir,
        generation, server: getBaseUrl(), scope: connectionSignal() })
    },
    dialog: valid ? (
      <SessionMemoryDialog
        key={target.id}
        target={target}
        title={session.title}
        onClose={() => setTarget(null)}
      />
    ) : null,
  }
}

export function SessionMemoryOptions({ value, disabled, onChange }: {
  value: MemoryMode
  disabled: boolean
  onChange: (mode: MemoryMode) => void
}) {
  const t = useTranslation()
  return (
    <div className="space-y-3">
      <SegmentedControl<MemoryMode>
        label={t('research.context.mode')}
        value={value}
        onChange={onChange}
        layout="fill"
        items={[
          { value: 'standard', label: t('research.context.standard'), disabled },
          { value: 'billion-context', label: t('research.context.enhanced'), title: t('research.context.scope'), disabled },
        ]}
      />
      {value === 'standard' && <p>{t('research.context.default')}</p>}
      <p className="text-[var(--color-text-primary)]">{t('research.context.scope')}</p>
      {value === 'billion-context' && <p className="text-xs leading-5">{t('research.context.cost')}</p>}
    </div>
  )
}

type Action = 'read' | 'authorize' | MemoryMode

function hasPendingMessages(chat?: PerSessionState) {
  return Boolean(chat && (
    chat.chatState !== 'idle' || chat.cliRunState === 'running' || chat.isPreparingTurn ||
    chat.awaitingStopIdle || chat.awaitingReconnectSync || chat.queuedUserMessages?.length
  ))
}

function SessionMemoryDialog({ target, title, onClose }: {
  target: Target
  title: string
  onClose: () => void
}) {
  const { id: sessionId, server, scope } = target
  const t = useTranslation()
  const errorId = useId()
  const consentId = useId()
  const panelId = useId()
  const pendingMessages = useChatStore(s => hasPendingMessages(s.sessions[sessionId]))
  const checkAfterTurn = useRef(false)
  const [history, setHistory] = useState<'closed' | 'loading' | 'ready'>('closed')
  const expanded = history !== 'closed'
  const [state, setState] = useState<SessionMemory | null>(null)
  const [busy, setBusy] = useState<Action | null>('read')
  const [error, setError] = useState<'conflict' | 'unavailable' | 'interrupted' | null>(null)
  const request = useRef<{ controller: AbortController; action: Action; closeAfterSuccess: boolean } | null>(null)

  function notify(change: MemoryChange) {
    for (const observer of [...observers]) observer(scope, sessionId, change)
  }

  function dismiss() {
    // Closing immediately after a click must not cancel the user's choice.
    // A failed switch stays visible. A session/server change still cancels it.
    if (request.current?.action === 'standard' || request.current?.action === 'billion-context') {
      request.current.closeAfterSuccess = true
    }
    else {
      if (expanded && !request.current && !error) notify('refresh')
      onClose()
    }
  }

  function invalidate(reason: 'interrupted' | 'unavailable') {
    notify('unconfirmed')
    setHistory('closed')
    setState(null)
    setError(reason)
  }

  async function submit(action: Action) {
    if (request.current) return
    const savingChoice = pendingMemoryChange(sessionId)
    if (savingChoice && action !== 'read') return
    const controller = new AbortController()
    const signal = controller.signal
    const pending = { controller, action, closeAfterSuccess: false }
    request.current = pending
    setHistory('closed')
    setError(null)
    setBusy(action)
    const writing = action !== 'read'
    const finish = action === 'standard' || action === 'billion-context'
      ? trackChoice(target, controller, () => notify('unconfirmed')) : undefined
    if (finish && !signal.aborted) notify('changing')
    try {
      if (savingChoice) await savingChoice
      const { researchContextApi } = await import('@/api/researchContext')
      if (signal.aborted || scope.aborted) return
      if (server !== getBaseUrl()) throw new Error('Server changed')
      // A queued message may have arrived while the request module loaded.
      if (action === 'authorize' && hasPendingMessages(useChatStore.getState().sessions[sessionId])) return
      const next = action === 'read'
        ? await researchContextApi.read(sessionId, signal)
        : action === 'authorize'
          ? await researchContextApi.authorize(state!, signal)
          : await researchContextApi.select(state!, action, signal)
      if (signal.aborted || scope.aborted) return
      if (server !== getBaseUrl()) throw new Error('Server changed')
      if (writing || error) notify('refresh')
      else notify({ revision: next.revision, memoryRevision: next.memoryRevision, pending: next.pending })
      if (request.current !== pending) return
      if (pending.closeAfterSuccess) return onClose()
      setState(next)
    } catch (reason) {
      if (signal.aborted || scope.aborted) return
      notify('unconfirmed')
      if (request.current !== pending) return
      setState(null)
      setError(reason instanceof ApiError && reason.status === 409 ? 'conflict' : 'unavailable')
    } finally {
      finish?.()
      if (request.current === pending) {
        request.current = null
        setBusy(null)
      }
    }
  }

  useEffect(() => {
    void submit('read')
    return () => {
      // Only the explicit mode PATCH may outlive navigation. Authorizing
      // history or opening a preview always ends with the current view.
      if (request.current?.action === 'authorize') notify('unconfirmed')
      if (request.current?.action === 'read' || request.current?.action === 'authorize') request.current.controller.abort()
      request.current = null
    }
  }, [])

  useEffect(() => {
    // A turn can attach a cold CLI or consume a one-shot grant while this
    // dialog stays open. Confirm the outcome once at idle, without polling.
    if (pendingMessages) {
      checkAfterTurn.current = !!(state?.pending || state?.authorized)
    } else if (checkAfterTurn.current && !busy) {
      checkAfterTurn.current = false
      if (state?.pending || state?.authorized) {
        setState(null)
        void submit('read')
      }
    }
  }, [pendingMessages, state, busy])

  useEffect(() => {
    if (!state?.authorizedUntil) return
    const timer = window.setTimeout(() => {
      setState(current => current === state ? { ...state, authorized: false, authorizedUntil: null } : current)
    }, state.authorizedUntil - Date.now())
    return () => window.clearTimeout(timer)
  }, [state])

  const enabled = state?.memory === 'billion-context'
  const unavailable = state && !state.available
  const refresh = error || unavailable || state?.pending
  const StatusIcon = state?.pending || pendingMessages
    ? Clock3 : state?.authorized ? ShieldCheck : Shield
  return (
    <Modal
      open
      onClose={dismiss}
      title={t('research.context.mode')}
      width={540}
      typography="interface"
      footer={(
        <div className="flex w-full flex-wrap justify-end gap-2 border-t border-[var(--color-border)] pt-4">
          <Button variant="ghost" size="base" onClick={dismiss}>{t('common.close')}</Button>
          {refresh ? (
            <Button
              variant="secondary"
              size="base"
              onClick={() => void submit('read')}
              aria-describedby={error || unavailable ? errorId : undefined}
              loading={busy === 'read'}
              disabled={!!busy}
            >
              {t('common.retry')}
            </Button>
          ) : enabled && busy !== 'standard' && !state.authorized ? (
            <Button
              size="base"
              variant={expanded ? 'secondary' : 'primary'}
              aria-describedby={consentId}
              disabled={!!busy || history === 'loading' || pendingMessages}
              onClick={() => void submit('authorize')}
              loading={busy === 'authorize'}
            >
              {t('research.context.authorize')}
            </Button>
          ) : null}
        </div>
      )}
    >
      <div className="space-y-4 text-[13px] leading-5 text-[var(--color-text-secondary)]">
        <div className="flex min-w-0 items-center gap-2">
          <MessageSquare size={15} strokeWidth={1.75} aria-hidden="true" className="shrink-0" />
          <p className="min-w-0 truncate font-medium text-[var(--color-text-primary)]" title={title || sessionId}>
            {title || t('tabs.untitled')}
          </p>
          <span className="ml-auto shrink-0 font-mono text-xs text-[var(--color-text-tertiary)]" title={sessionId}>
            {sessionId.slice(0, 8)}
          </span>
        </div>
        {busy === 'read' && <LoadingState label={t('research.context.loading')} size="sm" />}
        {error === 'interrupted' ? (
          <p id={errorId} role="status">{t('research.context.interrupted')}</p>
        ) : (error || unavailable) && (
          <div id={errorId}>
            <ErrorState
              size="sm"
              title={t(error === 'conflict' ? 'research.context.conflict' : 'research.context.unavailable')}
            />
          </div>
        )}
        {state && (!unavailable || enabled) && (
          <SessionMemoryOptions
            value={state.memory}
            disabled={!!busy}
            onChange={mode => {
              if (mode !== state.memory) void submit(mode)
            }}
          />
        )}
        {enabled && !unavailable && busy !== 'standard' && (
          <div
            id={consentId}
            role="status"
            className="flex items-start gap-2.5 border-t border-[var(--color-border)] pt-4 text-[var(--color-text-primary)]"
          >
            <StatusIcon size={16} strokeWidth={1.75} aria-hidden="true"
              className={state.authorized && !pendingMessages
                ? 'mt-0.5 shrink-0 text-[var(--color-success)]'
                : 'mt-0.5 shrink-0 text-[var(--color-text-secondary)]'}
            />
            <p>
              {state.pending
                ? t('research.context.pending')
                : pendingMessages
                  ? t('research.context.waitForIdle')
                  : t(state.authorized ? 'research.context.authorized' : 'research.context.consent')}
            </p>
          </div>
        )}
        {enabled && !unavailable && busy !== 'standard' && !state.pending && (
          <>
            <Button
              block
              size="base"
              variant="ghost"
              aria-expanded={expanded}
              aria-controls={expanded ? panelId : undefined}
              disabled={!!busy}
              icon={<ChevronRight size={14} strokeWidth={1.75} aria-hidden="true"
                className={expanded ? 'rotate-90 text-[var(--color-brand)]' : undefined} />}
              onClick={() => {
                if (history === 'loading') invalidate('interrupted')
                else setHistory(expanded ? 'closed' : 'loading')
              }}
            >
              <span className="flex-1 text-left">{t('research.context.manageHistory')}</span>
            </Button>
            {expanded && (
              <div id={panelId}>
                <ContextManager
                  sessionId={sessionId}
                  server={server}
                  onRequestChange={status => {
                    if (request.current) return
                    if (status === 'unavailable') invalidate(status)
                    else setHistory(status)
                  }}
                />
              </div>
            )}
          </>
        )}
        {(busy === 'standard' || busy === 'billion-context') && (
          <LoadingState variant="inline" label={t(busy === 'standard' ? 'research.context.disabling' : 'research.context.enabling')} size="sm" />
        )}
      </div>
    </Modal>
  )
}
