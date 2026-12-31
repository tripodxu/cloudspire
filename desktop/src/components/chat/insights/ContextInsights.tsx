import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Brain, ChartNoAxesCombined, Info, RefreshCw } from 'lucide-react'
import { connectionRequest } from '@/api/connectionScope'
import { canManage, canObserve, insightsApi, type Selection } from '@/api/insights'
import type { SessionUsageSnapshot } from '@/api/sessions'
import { Agents } from '@/components/chat/insights/Agents'
import { Dashboard } from '@/components/chat/insights/Dashboard'
import { Management } from '@/components/chat/insights/Management'
import { Timeline } from '@/components/chat/insights/Timeline'
import { failure, type Resource } from '@/components/chat/insights/useResource'
import { useText } from '@/components/chat/insights/viewModel'
import { WindowBreakdown } from '@/components/chat/insights/WindowBreakdown'
import { pendingMemoryChange } from '@/api/sessionMemoryChange'
import { useSessionMemoryDialog, watchSessionMemory } from '@/components/research/context/SessionMemoryDialog'
import { TrajectoryStopButton } from '@/components/trajectory/TrajectoryStopButton'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { EmptyState } from '@/components/ui/EmptyState'
import { ErrorState } from '@/components/ui/ErrorState'
import { LoadingState } from '@/components/ui/LoadingState'
import { Modal } from '@/components/ui/Modal'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { Switch } from '@/components/ui/Switch'
import { useTranslation } from '@/i18n'
import { openSessionSource } from '@/lib/sessionNavigation'
import type { ChatNavigationTarget } from '@/lib/trajectory/chatTarget'
import { useChatStore } from '@/stores/chatStore'
import { useSessionStore } from '@/stores/sessionStore'
import { useTrajectoryViewStore } from '@/stores/trajectoryViewStore'
import { useContextUsageStore, type ContextUsageRevision } from '@/stores/contextUsageStore'

export type UsageObserver = { manual: boolean; revoke: () => void }
type Props = {
  sessionId: string
  embedded?: boolean
  usage?: SessionUsageSnapshot
  usageError: boolean
  observeUsage: (watch: UsageObserver | null) => void
  windowDetails: ReactNode
  revision: ContextUsageRevision
  onClose: () => void
}

const tabs = ['window', 'timeline', 'agents', 'dashboard', 'manage'] as const

function WindowView({ sessionId, revision, windowDetails, usage, usageError, observeUsage, revoke, refreshMode, openRecorded }: Omit<Props, 'onClose'> & {
  revoke: () => void
  refreshMode: () => 'restore' | 'manual'
  openRecorded: () => void
}) {
  const t = useTranslation()
  const s = useText()
  const snapshot = useContextUsageStore(state => state.bySession[sessionId])
  const current = useRef(revision)
  current.current = revision
  useEffect(() => {
    const { refresh } = useContextUsageStore.getState()
    const controller = connectionRequest()
    const { signal } = controller
    // Share the indicator's pending summary. A closed tab must never start
    // a late detail request after that summary resolves.
    const mode = refreshMode()
    observeUsage({ manual: mode === 'manual', revoke })
    void refresh(sessionId, current.current, mode, true, false, signal).then(ready => {
      if (ready && !signal.aborted) void refresh(sessionId, current.current, mode, true, true, signal)
    })
    return () => {
      controller.abort()
      observeUsage(null)
    }
  }, [sessionId, refreshMode, observeUsage, revoke])
  return (
    <>
      {snapshot?.detailsInFlight && <LoadingState variant="inline" label={t('contextIndicator.loading')} size="sm" />}
      {usageError && <ErrorState size="sm" title={s('usageMissing')} />}
      <WindowBreakdown openRecorded={openRecorded} live={snapshot?.source === 'live'} context={snapshot?.context} detail={snapshot?.detailContext} usage={usage}>
        {windowDetails}
      </WindowBreakdown>
    </>
  )
}

export default function ContextInsights({ sessionId, revision, onClose, embedded, ...windowProps }: Props) {
  const t = useTranslation()
  const s = useText()
  const [tab, setTab] = useState<typeof tabs[number]>('window')
  const [selection, setSelection] = useState<Resource<Selection>>({})
  const [version, setVersion] = useState(0)
  const request = useRef<AbortController | null>(null)
  const disconnected = useRef(false)
  const pending = useRef<'check' | 'disable' | null>(null)
  const manual = useRef(false)
  const refreshMode = useCallback((): 'manual' | 'restore' => {
    const mode = manual.current ? 'manual' : 'restore'
    manual.current = false
    return mode
  }, [])
  const owner = selection.data
  const enabled = !!owner && canObserve(owner)

  const revoke = useCallback(() => {
    request.current?.abort()
    setSelection({ error: 'loadFailed' })
    setTab('window')
  }, [])

  // An inspection can be shared with the ordinary popover, including a
  // request that began before the enhanced panel opened.
  useEffect(() => useContextUsageStore.subscribe((state, previous) => {
    if (previous.bySession[sessionId] && !state.bySession[sessionId]) revoke()
  }), [sessionId, revoke])

  const update = useCallback(async (change?: { from: Selection; value: boolean }, reload = false) => {
    disconnected.current = false
    request.current?.abort()
    const controller = connectionRequest()
    request.current = controller
    pending.current = change?.value === false ? 'disable' : 'check'
    const { signal } = controller
    // Immediately unmount and cancel all reads and previews on disable.
    setSelection({})
    try {
      const saving = pendingMemoryChange(sessionId)
      if (saving) await saving
      if (signal.aborted) return
      const data = change
        ? await insightsApi.change(change.from, change.value, crypto.randomUUID(), signal)
        : await insightsApi.selection(sessionId, signal)
      if (signal.aborted) return
      if (!data.selection.insights) setTab('window')
      manual.current = reload && data.selection.insights
      setVersion(v => v + 1)
      setSelection({ data })
    } catch (error) {
      if (!signal.aborted) setSelection({ error: failure(error) })
    } finally {
      if (request.current === controller) pending.current = null
    }
  }, [sessionId])
  const refresh = useCallback(() => { void update(undefined, true) }, [update])
  const memory = useSessionMemoryDialog()
  const session = useSessionStore(state => state.sessions.find(item => item.id === sessionId))

  useEffect(() => {
    void update()
    return () => request.current?.abort()
  }, [update])

  useEffect(() => watchSessionMemory(sessionId, change => {
    if (pending.current === 'disable') return
    // A read may discover a CLI reattachment. Avoid remounting the current
    // tab merely because another entry opened an unchanged dialog.
    if (typeof change === 'object' && (!owner || (owner.revision === change.revision &&
      owner.moduleRevisions.memory === change.memoryRevision && !!owner.pending === change.pending))) return
    if (change === 'changing') {
      // Cancel old management reads and previews as soon as revocation
      // starts. Keep the selected tab so it can become read-only in place.
      request.current?.abort()
      setSelection({})
    } else if (change === 'unconfirmed') {
      revoke()
    } else {
      void update()
    }
  }), [sessionId, update, revoke, owner])

  // The CLI can attach or lose its selection during a turn. If a read was
  // already in flight at idle, check its receipt before keeping the badge.
  const checkAfterTurn = useRef(false)
  useEffect(() => {
    if (revision.chatState !== 'idle') {
      checkAfterTurn.current = true
    } else if (checkAfterTurn.current && !pending.current) {
      checkAfterTurn.current = false
      if (owner?.selection.memory === 'billion-context') void update()
    }
  }, [revision.chatState, owner, update])

  useEffect(() => {
    const offline = () => {
      if ((!enabled && !pending.current) || disconnected.current) return
      // A disconnect must also cancel the initial /selection or a PATCH.
      // Never restore observers automatically after an unconfirmed disable.
      disconnected.current = pending.current !== 'disable'
      revoke()
    }
    const online = () => {
      if (disconnected.current) refresh()
    }
    window.addEventListener('offline', offline)
    window.addEventListener('online', online)
    return () => {
      window.removeEventListener('offline', offline)
      window.removeEventListener('online', online)
    }
  }, [enabled, refresh, revoke])

  // Streaming frames update the shared live meter. Remount other readers
  // only at turn boundaries, compaction, explicit refresh or runtime changes.
  const epoch = [version, revision.refreshNonce, revision.chatState === 'idle'
    ? revision.contentRevision + '/' + revision.messageCount : 'active'].join(':')
  const onLocate = (target: ChatNavigationTarget) => {
    if (target.toolUseId) {
      useTrajectoryViewStore.getState().revealInChat(sessionId, target)
    } else if (target.uuids?.length) {
      // Reuse global search's exact-id history paging. A preview excerpt
      // is never an identity and must not match a different message.
      const chat = useChatStore.getState()
      const ids = new Set(target.uuids)
      const loaded = chat.sessions[sessionId]?.messages.find(message =>
        ids.has(message.id) || ('transcriptMessageId' in message && !!message.transcriptMessageId && ids.has(message.transcriptMessageId)))
      chat.requestMessageJump(sessionId, { messageId: loaded?.id ?? target.uuids[0] })
    } else return
    onClose()
  }
  const controls = owner && { owner, revoke, refresh, onLocate }
  const changeMemory = memory.visible && memory.supportsMemory(session) && owner?.available.includes('memory')
  function openSession(id: string) {
    const target = useSessionStore.getState().sessions.find(item => item.id === id && !item.archived)
    if (!target) return
    onClose()
    if (id !== sessionId) openSessionSource(id, target.title)
  }
  const content = (
    <div className="@container min-w-0 space-y-4 text-[13px] leading-5 text-[var(--color-text-primary)]">
      {embedded && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-[15px] font-semibold">
            <ChartNoAxesCombined size={17} strokeWidth={1.75} aria-hidden />
            {s('title')}
          </h2>
          <TrajectoryStopButton sessionId={sessionId} />
        </div>
      )}
      {selection.error ? (
        <ErrorState title={s(selection.error)} detail={s('basic')} onRetry={refresh} retryLabel={t('common.retry')} />
      ) : !owner || !controls ? (
        <LoadingState label={t('contextIndicator.loading')} />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <Switch
              checked={enabled}
              onChange={value => void update({ from: owner, value })}
              label={s('toggle')}
              className={enabled ? undefined : 'min-w-0 grow'}
              description={enabled ? undefined : <span className="mt-1 block leading-5">{s('local')}</span>}
            />
            <div className="ml-auto flex flex-wrap items-center gap-2">
              {changeMemory && (
                <Button size="sm" variant="secondary" aria-haspopup="dialog" title={t('research.context.manage')}
                  onClick={() => memory.open(sessionId)}
                  icon={<Brain size={14} strokeWidth={1.75} aria-hidden />}>
                  {t(owner.selection.memory === 'standard' ? 'research.context.standard' :
                    owner.pending ? 'research.context.awaiting' : 'research.context.enhanced')}
                </Button>
              )}
              {enabled && (
                <Button size="sm" variant="ghost" onClick={refresh}
                  icon={<RefreshCw size={14} strokeWidth={1.75} aria-hidden />}>
                  {t('usageWidget.refresh')}
                </Button>
              )}
            </div>
          </div>
          {enabled ? <>
            <div className="px-0.5 pt-0.5 pb-1">
              <SegmentedControl
                as="tablist"
                appearance="underline"
                className="w-full @max-[540px]:h-auto @max-[540px]:flex-wrap @max-[540px]:[&>button]:h-8 @max-[540px]:[&>button]:px-1.5 @max-[540px]:[&>button]:text-[13px]"
                label={s('title')}
                items={tabs.map(value => ({ value, label: s(value) }))}
                value={tab}
                onChange={setTab}
              />
            </div>
            <div role="tabpanel" aria-label={s(tab)} key={epoch} className="min-h-[min(240px,38vh)] min-w-0">
              {tab === 'window' && <WindowView sessionId={sessionId} revision={revision} {...windowProps} revoke={revoke} refreshMode={refreshMode} openRecorded={() => setTab('agents')} />}
              {tab === 'timeline' && <Timeline {...controls} revision={revision} />}
              {tab === 'agents' && <Agents {...controls} />}
              {tab === 'dashboard' && <Dashboard {...controls} onOpenSession={openSession} />}
              {tab === 'manage' && (canManage(owner)
                ? <Management {...controls} revision={revision} />
                : <EmptyState title={s('readOnly')} description={owner.pending
                    ? t('research.context.pending') : s('requiresEngine')}
                  action={changeMemory ? { label: t('research.context.manage'), onClick: () => memory.open(sessionId) } : undefined} />)}
            </div>
          </> : (
            <div className="space-y-4 border-t border-[var(--color-border)] pt-3">
              {embedded && <Card className="mx-auto max-w-[600px]">{windowProps.windowDetails}</Card>}
              <p className="flex items-start gap-2 text-xs leading-5 text-[var(--color-text-secondary)]">
                <Info size={14} strokeWidth={1.75} aria-hidden className="mt-0.5 shrink-0" />
                {embedded ? s('explore') : s('basic')}
              </p>
            </div>
          )}
        </>
      )}
      {memory.dialog}
    </div>
  )
  if (embedded) return (
    <section aria-label={s('title')} className="scrollbar-autohide min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-2 pb-6">
      <div className="mx-auto max-w-[1240px]">{content}</div>
    </section>
  )
  return (
    <Modal open onClose={onClose} title={s('title')} width={enabled ? 1060 : 510} typography="interface">
      {content}
    </Modal>
  )
}
