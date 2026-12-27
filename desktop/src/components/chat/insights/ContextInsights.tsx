import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Info, RefreshCw } from 'lucide-react'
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
import { Button } from '@/components/ui/Button'
import { EmptyState } from '@/components/ui/EmptyState'
import { ErrorState } from '@/components/ui/ErrorState'
import { LoadingState } from '@/components/ui/LoadingState'
import { Modal } from '@/components/ui/Modal'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { Switch } from '@/components/ui/Switch'
import { useTranslation } from '@/i18n'
import type { ChatNavigationTarget } from '@/lib/trajectory/chatTarget'
import { useChatStore } from '@/stores/chatStore'
import { useTrajectoryViewStore } from '@/stores/trajectoryViewStore'
import { useContextUsageStore, type ContextUsageRevision } from '@/stores/contextUsageStore'

export type UsageObserver = { manual: boolean; revoke: () => void }
type Props = {
  sessionId: string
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

export default function ContextInsights({ sessionId, revision, onClose, ...windowProps }: Props) {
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

  useEffect(() => {
    void update()
    return () => request.current?.abort()
  }, [update])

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
  return (
    <Modal open onClose={onClose} title={s('title')} width={enabled ? 940 : 490} typography="interface">
      <div className="@container min-w-0 space-y-4 text-[13px] leading-5 text-[var(--color-text-primary)]">
        {selection.error ? (
          <ErrorState title={s(selection.error)} detail={s('basic')} onRetry={refresh} retryLabel={t('common.retry')} />
        ) : !owner || !controls ? (
          <LoadingState label={t('contextIndicator.loading')} />
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <Switch
                checked={enabled}
                onChange={value => void update({ from: owner, value })}
                label={s('toggle')}
                className={enabled ? undefined : 'w-full'}
                description={enabled ? undefined : <span className="mt-1 block leading-5">{s('local')}</span>}
              />
              {enabled && (
                <Button size="sm" variant="ghost" onClick={refresh}
                  icon={<RefreshCw size={14} strokeWidth={1.75} aria-hidden="true" />}>
                  {t('usageWidget.refresh')}
                </Button>
              )}
            </div>
            {enabled ? <>
              <div className="scrollbar-autohide overflow-x-auto px-0.5 pt-0.5 pb-1">
                <SegmentedControl
                  as="tablist"
                  appearance="underline"
                  className="min-w-full"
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
                {tab === 'dashboard' && <Dashboard {...controls} />}
                {tab === 'manage' && (canManage(owner)
                  ? <Management {...controls} revision={revision} />
                  : <EmptyState title={s('readOnly')} description={s('requiresEngine')} />)}
              </div>
            </> : (
              <p className="flex items-start gap-2 border-t border-[var(--color-border)] pt-3 text-xs leading-5 text-[var(--color-text-secondary)]">
                <Info size={14} strokeWidth={1.75} aria-hidden="true" className="mt-0.5 shrink-0" />
                {s('basic')}
              </p>
            )}
          </>
        )}
      </div>
    </Modal>
  )
}
