import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ArrowLeft, ArrowRight, Bell, CirclePause, Clock3, GitBranch, Github, Globe, Lock, MessageSquareText,
  Plus, Power, RefreshCw, Square, Tags, WifiOff,
} from 'lucide-react'
import { ResearchHeader, ResearchStart } from '@/components/research/ResearchHeader'
import { researchSessionLabel } from '@/components/research/researchSession'
import { IconButton } from '@/components/ui/IconButton'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { EmptyState } from '@/components/ui/EmptyState'
import { ErrorState } from '@/components/ui/ErrorState'
import { LoadingState } from '@/components/ui/LoadingState'
import { ScrollArea } from '@/components/ui/ScrollArea'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { useTranslation, type TranslationKey } from '@/i18n'
import { getDesktopHost } from '@/lib/desktopHost'
import { useServerConnectionStore } from '@/stores/serverConnectionStore'
import { useTabStore } from '@/stores/tabStore'
import { Activity, useClock } from '@/pages/research/github/Activity'
import { AccessDialog, FollowDialog, ReviewDialog, ScheduleDialog } from '@/pages/research/github/Controls'
import { CommitHistory, tracksCommits } from '@/pages/research/github/CommitHistory'
import { Briefs, Compare, Discover, Overview } from '@/pages/research/github/Panels'
import { attachReview, detachReview, Review } from '@/pages/research/github/Review'
import { GitHubClient, messageFor, retryAtFor, type AgentInfo, type Change, type ConnectionState, type Gap, type Job, type ReviewLimits, type ReviewMeter, type Subscription, type SubscriptionList } from '@/pages/research/github/client'
import { useRequest, useRetryStatus, useWaitClock } from '@/pages/research/github/useRequest'

type Dialog = 'follow' | 'access' | 'remove' | 'review' | 'schedule'
type Panel = 'events' | 'history' | 'detail' | 'compare' | 'topics' | 'briefs'
const panels: Panel[] = ['events', 'history', 'detail', 'compare', 'topics', 'briefs']
const muted = 'text-xs leading-5 text-[var(--color-text-secondary)]'
const icon = { size: 14, strokeWidth: 1.75, 'aria-hidden': true } as const

function target(sub: Subscription) {
  return [sub.repo || sub.target.value, sub.target.detail].filter(Boolean).join(' · ')
}

function waitGap(gap: Gap) { return gap === 'rate' || gap === 'poll' }

function Receipt({ job }: { job: Job }) {
  const t = useTranslation()
  const clock = useClock()
  const now = useWaitClock(...job.reports.map(r => r.nextAt))
  if (job.status === 'failed') return <ErrorState title={t('research.github.failed')} />
  const sum = (key: 'inserted' | 'requests' | 'bytes' | 'unchanged' | 'durationMs') => job.reports.reduce((a, b) => a + b[key], 0)
  const until = Math.max(0, ...job.reports.map(r => r.nextAt > now ? r.nextAt : 0))
  const gaps = [...new Set(job.reports.flatMap(r => r.gaps.filter(gap => !waitGap(gap) || r.nextAt > now)))]
  const ready = !until && job.reports.some(r => r.gaps.some(waitGap))
  return (
    <div role="status" className={`flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-[var(--color-border)] px-5 py-2 ${muted}`}>
      {job.status === 'running' ? t('research.github.syncing', { done: job.reports.length, total: job.total })
        : job.status === 'cancelled' ? t('research.github.cancelled')
        : t('research.github.receipt', { added: sum('inserted'), requests: sum('requests'), cached: sum('unchanged'), bytes: sum('bytes'), ms: Math.round(sum('durationMs')) })}
      {job.status === 'done' && (job.reports.length < job.total || job.reports.some(r => !r.complete)) && <span>{t('research.github.partial')}</span>}
      {gaps.map(gap => <span key={gap}>{t(`research.github.gap.${gap}`)}</span>)}
      {!!until && <span>{t('research.github.retryAt', { time: clock(until) })}</span>}
      {ready && <span>{t('research.github.retryReady')}</span>}
    </div>
  )
}

type TrackerProps = {
  active: boolean
  sessionId: string | null
  autoEnable?: boolean
  onBack?(): void
  onUseRepository?(name: string, subscriptionId: string): void
}

function SessionTracker({ active, sessionId, autoEnable, onBack, onUseRepository }: TrackerProps) {
  const t = useTranslation()
  const title = useTabStore(s => s.tabs.find(tab => tab.sessionId === sessionId)?.title)
  const client = useRef<GitHubClient | null>(null)
  const agent = useRef<AgentInfo | null>(null)
  const [review, setReview] = useState<AgentInfo>()
  const [meter, setMeter] = useState<ReviewMeter>()
  const [access, setAccess] = useState<ConnectionState>()
  const [dialog, setDialog] = useState<Dialog>()
  const [busy, setBusy] = useState(false)
  const [failure, setError] = useState<TranslationKey>()
  const [until, setUntil] = useState(0)
  const { error, retryAt } = useRetryStatus(failure, failure === 'research.github.gap.rate' || failure === 'research.github.gap.network' ? until : 0)
  const clock = useClock()
  const retry = retryAt ? t('research.github.retryAt', { time: clock(retryAt) }) : undefined
  const [job, setJob] = useState<Job>()
  const [panel, setPanel] = useState<Panel>('events')
  const [selected, setSelected] = useState<string>()
  const [refresh, setRefresh] = useState(0)
  function reload() { setRefresh(n => n + 1) }
  const endReview = useCallback(() => {
    if (agent.current) detachReview(agent.current.sessionId)
    agent.current = null
    setReview(undefined)
    setMeter(undefined)
  }, [])
  const disable = useCallback((failure?: TranslationKey) => {
    client.current?.close()
    client.current = null
    endReview()
    setJob(undefined)
    setAccess(undefined)
    setDialog(undefined)
    setBusy(false)
    setError(failure)
    setSelected(undefined)
    setPanel('events')
  }, [endReview])
  useEffect(() => {
    const leave = () => {
      client.current?.close()
      client.current = null
      if (agent.current) detachReview(agent.current.sessionId)
      agent.current = null
    }
    window.addEventListener('pagehide', leave)
    return () => { window.removeEventListener('pagehide', leave); leave() }
  }, [])
  useEffect(() => {
    if (!active) setDialog(undefined)
  }, [active])

  const enable = useCallback(async () => {
    if (!sessionId || client.current) return
    const next = new GitHubClient(sessionId, event => {
      if (next !== client.current) return
      if (event.type === 'revoked') disable('research.github.revoked')
      if (event.type === 'agentClosed') endReview()
      if (event.type === 'access') {
        if (event.rotated) {
          endReview()
          setJob(undefined)
          setSelected(undefined)
          setPanel('events')
          setDialog(undefined)
        }
        setAccess(event.access)
      }
      if (event.type === 'network') {
        setAccess(state => state?.epoch === event.epoch ? { ...state, network: event.usage } : state)
      }
      if (event.type === 'meter' && agent.current?.sessionId === event.meter.sessionId) setMeter(event.meter)
      if (event.type === 'changed') {
        if (event.job) setJob(event.job)
        if (event.job?.status !== 'running') reload()
      }
    })
    client.current = next
    setError(undefined)
    setBusy(true)
    try {
      const value = await next.enable()
      if (next === client.current) setAccess(value)
    } catch {
      if (next === client.current) disable('research.github.revoked')
    } finally {
      if (next === client.current) setBusy(false)
    }
  }, [disable, endReview, sessionId])

  useEffect(() => {
    if (autoEnable && active && !error) void enable()
  }, [active, autoEnable, enable, error])

  async function run(action: (api: GitHubClient) => Promise<void>) {
    const api = client.current
    if (!api || !access || busy) return
    setBusy(true)
    setError(undefined)
    try {
      await action(api)
      if (api === client.current) setDialog(undefined)
    } catch (e) {
      if (api === client.current) {
        setUntil(retryAtFor(e))
        setError(messageFor(e))
      }
    } finally {
      if (api === client.current) setBusy(false)
    }
  }

  async function refreshTarget(api: GitHubClient, subscriptionId?: string) {
    if (!access) return
    if (access.mode === 'offline') {
      // This path is only offered by a labelled public refresh for one
      // specific target. A local follow never authorizes a batch refresh.
      if (!subscriptionId) return
      const next = await api.configure('access', { mode: 'public', host: access.host })
      if (next.mode !== 'public' || next.host !== access.host || next.login) throw new Error()
      setAccess(next)
      setJob(undefined)
    }
    const receipt = await api.request<Job>('sync', { subscriptionId, requestId: crypto.randomUUID() })
    setJob(last => last?.id === receipt.id && last.status !== 'running' ? last : receipt)
  }

  if (!active) return null
  const api = client.current
  const disabled = !access || !api
  const scope = sessionId ? t('research.github.scope', { title: researchSessionLabel(sessionId, title) }) : ''
  return (
    <section className="v6c-main-canvas absolute inset-0 z-[var(--z-raised)] flex min-h-0 flex-col overflow-hidden bg-[var(--color-surface)] text-[var(--color-text-primary)]"
      aria-label={t('research.github.title')}>
      {(!disabled || autoEnable) && (
        <ResearchHeader icon={Github} title={t('research.github.title')} scope={scope}>
          {onBack && <Button size="base" variant="ghost" icon={<ArrowLeft {...icon} />}
            onClick={onBack}>{t('research.github.backToChat')}</Button>}
          {!disabled && !review && <>
            <Button size="base" variant="secondary" disabled={busy}
              icon={access.mode === 'offline' ? <WifiOff {...icon} /> : access.mode === 'private' ? <Lock {...icon} /> : <Globe {...icon} />}
              onClick={() => { setError(undefined); setDialog('access') }}>{t(`research.github.${access.mode}`)}</Button>
            <Button size="base" variant="ghost" disabled={busy} icon={<Bell {...icon} />}
              onClick={() => { setError(undefined); setDialog('schedule') }}>{t('research.github.schedule')}</Button>
          </>}
          {!autoEnable && <IconButton label={t('research.github.disable')} size="md" hoverTone="danger" onClick={() => disable()}
            icon={<Power size={16} strokeWidth={1.75} />} />}
        </ResearchHeader>
      )}
      {error && !dialog && !disabled && <ErrorState title={t(error)} detail={retry} size="sm" />}
      {disabled && autoEnable ? (
        !sessionId ? <EmptyState title={t('research.github.needsSession')} variant="plain" />
          : error ? <ErrorState title={t(error)} onRetry={() => void enable()} retryLabel={t('research.github.retry')} />
          : <LoadingState label={t('research.github.loading')} />
      ) : disabled ? (
        <ResearchStart icon={Github} title={t('research.github.title')} status={t('research.workspace.closed')}
          intro={t('research.github.description')} note={t('research.github.lifetime')}
          features={[
            [Tags, t('research.github.useFollow')],
            [GitBranch, t('research.github.useVerify')],
            [Clock3, t('research.github.useSchedule')],
          ]}>
          {sessionId && <p className="truncate text-sm font-medium" title={scope}>{scope}</p>}
          {error && <ErrorState title={t(error)} size="sm" />}
          {sessionId
            ? <Button className="self-start" loading={busy} onClick={() => void enable()}
                icon={<ArrowRight {...icon} />} iconPosition="end">{t('research.github.enable')}</Button>
            : <p role="status" className="text-sm font-medium">{t('research.github.needsSession')}</p>}
        </ResearchStart>
      ) : review ? (
        <Review info={review} meter={meter} close={() => {
          endReview()
          void run(async a => { await a.request('agent', { action: 'close', expectedSessionId: review.sessionId }); reload() })
        }} />
      ) : <>
        {job && <Receipt job={job} />}
        <Watchlist key={access.epoch} client={api} access={access} refresh={refresh} reload={reload}
          onUseRepository={autoEnable ? onUseRepository : undefined}
          panel={panel} selectPanel={setPanel} selected={selected} choose={setSelected}
          show={name => { setError(undefined); setDialog(name) }} busy={busy} running={job?.status === 'running'}
          sync={subscriptionId => void run(a => refreshTarget(a, subscriptionId))}
          cancel={() => void run(async a => { if (job) await a.request('cancel', { jobId: job.id }) })}
          change={(input, refreshUnless) => void run(async a => {
            const result = await a.request<{ id: string }>('subscriptions', { requestId: crypto.randomUUID(), change: input })
            if (input.action === 'follow') {
              if (!result.id) throw new Error()
              setSelected(result.id)
              setPanel('events')
              setDialog(undefined)
              if (refreshUnless && !refreshUnless.has(result.id)) await refreshTarget(a, result.id)
            }
            if (input.action === 'unfollow') setSelected(undefined)
          })}
          dialog={dialog} dialogError={error ? [t(error), retry].filter(Boolean).join(' · ') : undefined}
          close={() => { if (!busy) { setDialog(undefined); setError(undefined) } }}
          configure={(action, data) => void run(async a => {
            const value = await a.configure(action, data)
            if (action === 'access') { setJob(undefined); setSelected(undefined); setPanel('events') }
            setAccess(value)
          })}
          openReview={(sourceIds, consent, limits) => void run(async a => {
            const info = await a.request<AgentInfo>('agent', { action: 'open', sourceIds, confirmModel: true, privateConsent: consent, limits })
            agent.current = info
            attachReview(info, a.sessionId)
            setMeter({ sessionId: info.sessionId, calls: 0, tokens: 0, context: 0, denied: false, limits })
            setReview(info)
          })} />
      </>}
    </section>
  )
}

type WatchProps = {
  client: GitHubClient; access: ConnectionState; busy: boolean; refresh: number; running: boolean
  panel: Panel; selectPanel(panel: Panel): void; selected?: string; choose(id?: string): void
  dialog?: Dialog; dialogError?: string; show(name: Dialog): void; close(): void; reload(): void
  change(change: Change, refreshUnless?: Set<string>): void; sync(subscriptionId?: string): void; cancel(): void
  configure(action: 'access' | 'preferences', data: object): void
  openReview(ids: string[], consent: boolean, limits: ReviewLimits): void
  onUseRepository?: TrackerProps['onUseRepository']
}

// Passing a path, branch or issue as a whole repository would silently widen
// the selected evidence. Transfer names only for verified public repositories.
function chatRepository(access: ConnectionState, sub?: Subscription) {
  if (access.host !== 'github.com' || access.mode === 'private' || access.login ||
    !sub?.active || sub.frozen || !sub.lastSuccess || !sub.repoId || !sub.repo || sub.target.kind !== 'repository' ||
    sub.repo.toLowerCase() !== sub.target.value.toLowerCase() ||
    sub.gaps.some(gap => gap === 'revoked' || gap === 'missing' || gap === 'changed')) return
  return sub.target.value.toLowerCase()
}

function Watchlist(props: WatchProps) {
  const { client, access, running, busy, dialog, show, close, change, sync } = props
  const t = useTranslation()
  const clock = useClock()
  const { value, error, retryAt } = useRequest<SubscriptionList>(client, access.epoch + props.refresh, 'subscriptions')
  const items = value?.subscriptions ?? []
  const sub = items.find(s => s.id === props.selected) ?? items[0]
  const now = useWaitClock(value?.retryAt ?? 0, ...items.map(item => item.nextAt ?? 0))
  const quota = (value?.retryAt ?? 0) > now
  const waiting = (item: SubscriptionList['subscriptions'][number]) => quota || (item.nextAt ?? 0) > now
  const repository = props.onUseRepository && chatRepository(access, sub)
  const history = !!sub && tracksCommits(sub)
  const panel = props.panel === 'history' && !history ? 'events' : props.panel
  // A background refresh may reorder or remove rows while a dialog is open.
  // Never transfer a destructive action or model consent to a fallback row.
  const [subjectId, setSubjectId] = useState<string>()
  const subject = items.find(s => s.id === subjectId)
  const controls = { close, busy, error: props.dialogError }
  const connected = access.mode !== 'offline'
  const ready = connected && !busy && !running
  const empty = !!value && !sub && !error
  const add = <Button size="base" disabled={busy} icon={<Plus {...icon} />} onClick={() => show('follow')}>{t('research.github.add')}</Button>
  const secondary = { size: 'sm', variant: 'secondary' } as const
  return <>
    <div className="flex flex-wrap items-center gap-2 px-5 py-2">
      <span className={`mr-auto break-words ${muted}`}>
        {access.host}{access.login && ' · ' + access.login} · {t('research.github.auto')} · {t(`research.github.${access.preferences.auto}`)}
        {!!access.network?.requests && <span className="block">{t('research.github.networkTotal', {
          requests: access.network.requests, bytes: access.network.bytes, cached: access.network.unchanged,
        })}</span>}
      </span>
      {running
        ? <Button {...secondary} icon={<Square {...icon} />} onClick={props.cancel}>{t('research.github.stop')}</Button>
        : !empty && connected && <Button {...secondary} icon={<RefreshCw {...icon} />} disabled={!ready || !items.some(s => s.active && !s.frozen && !waiting(s))}
            onClick={() => sync()}>{t('research.github.refreshAll')}</Button>}
      {!empty && add}
    </div>
    {!connected && <p className={`px-5 pb-3 ${muted}`}>{t('research.github.offlineHint')}</p>}
    {quota && value?.retryAt && <p className={`px-5 pb-3 ${muted}`} role="status">
      {t('research.github.gap.rate')} · {t('research.github.retryAt', { time: clock(value.retryAt) })}
    </p>}
    {error ? <ErrorState title={t(error)} onRetry={retryAt ? undefined : props.reload}
      detail={retryAt ? t('research.github.retryAt', { time: clock(retryAt) }) : undefined} retryLabel={t('research.github.retry')} />
      : !value ? <LoadingState label={t('research.github.loading')} />
      : !sub ? (
        <div className="scrollbar-autohide flex min-h-0 flex-1 flex-col overflow-auto">
          <EmptyState className="m-auto max-w-md" variant="plain" headingLevel={2} icon={<GitBranch size={20} strokeWidth={1.75} />}
            title={t('research.github.nothing')} description={t('research.github.first')}>
            {add}
          </EmptyState>
        </div>
      )
      : (
        <div className="@container min-h-0 flex-1 border-t border-[var(--color-border)]">
          <div className="flex h-full min-h-0 flex-col @[650px]:flex-row">
            <nav className="flex max-h-36 shrink-0 flex-col border-b border-[var(--color-border)] @[650px]:max-h-none @[650px]:w-[min(30%,260px)] @[650px]:border-b-0 @[650px]:border-r"
              aria-label={t('research.github.watchlist')}>
              <h2 className="flex items-center justify-between px-4 pb-1 pt-3 text-[13px] font-semibold">
                {t('research.github.watchlist')} <Badge>{items.length}</Badge>
              </h2>
              <ScrollArea className="min-h-0 flex-1 px-2 pb-3">
                {items.map(item => (
                  <button key={item.id} type="button" aria-current={sub.id === item.id}
                    className={`mt-1 block w-full rounded-[var(--radius-md)] px-2.5 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-border-focus)] ${
                      sub.id === item.id ? 'bg-[var(--color-brand-soft)] text-[var(--color-on-brand-soft)]' : 'hover:bg-[var(--color-surface-hover)]'
                    }`}
                    onClick={() => { props.choose(item.id); props.selectPanel('events') }}>
                    <span className="block truncate text-[13px] font-medium" title={target(item)}>{target(item)}</span>
                    <span className={`mt-1 flex items-center gap-1 ${muted}`}>
                      {!item.active && <CirclePause {...icon} />}
                      {t(`research.github.kind.${item.target.kind}`)}
                      {item.frozen && <Badge tone="warning" wrap>{t('research.github.frozen')}</Badge>}
                    </span>
                  </button>
                ))}
              </ScrollArea>
            </nav>
            <ScrollArea className="min-h-0 min-w-0 flex-1" key={sub.id + panel}>
              <div className="mx-auto flex max-w-4xl flex-col gap-4 px-5 pb-6 pt-4">
                <div>
                  <h2 className="break-all text-[18px] font-semibold">{target(sub)}</h2>
                  <p className={muted}>{sub.lastSuccess ? t('research.github.last', { time: clock(sub.lastSuccess) })
                    : !connected && sub.active && !sub.frozen ? t('research.github.savedLocally') : t('research.github.never')}</p>
                  {!!sub.gaps.length && <div className="mt-2 flex flex-wrap gap-1">
                    {sub.gaps.filter(g => g !== 'rate' || !quota).map(g => waitGap(g) && !waiting(sub)
                      ? <Badge key={g} wrap>{t('research.github.retryReady')}</Badge>
                      : <Badge key={g} wrap tone="warning">{t(`research.github.gap.${g}`)}</Badge>)}
                    {!quota && sub.nextAt && sub.nextAt > now
                      ? <span className={muted}>{t('research.github.retryAt', { time: clock(sub.nextAt) })}</span> : null}
                  </div>}
                  <div className="mt-3 flex flex-wrap gap-2">
                    {repository && <Button size="sm" icon={<MessageSquareText {...icon} />} disabled={busy || running}
                      title={t('research.github.useInChatHint')} onClick={() => props.onUseRepository?.(repository, sub.id)}>
                      {t('research.github.useInChat')}
                    </Button>}
                    <Button size="sm" variant={repository ? 'secondary' : 'primary'} icon={<RefreshCw {...icon} />} disabled={busy || running || !sub.active || waiting(sub)}
                      title={connected ? undefined : t('research.github.enablePublic', { host: access.host })}
                      onClick={() => sync(sub.id)}>{t(connected ? 'research.github.refresh' : 'research.github.publicRefresh')}</Button>
                    <Button {...secondary} disabled={busy} onClick={() => change({ action: sub.active ? 'pause' : 'resume', subscriptionId: sub.id })}>
                      {t(sub.active ? 'research.github.pause' : 'research.github.resume')}
                    </Button>
                    <Button variant={repository ? 'ghost' : 'secondary'} size="sm" icon={repository ? undefined : <MessageSquareText {...icon} />}
                      disabled={busy || running || sub.frozen || !sub.active}
                      onClick={() => { setSubjectId(sub.id); show('review') }}>{t('research.github.agent')}</Button>
                    <Button variant="danger-ghost" size="sm" disabled={busy} onClick={() => { setSubjectId(sub.id); show('remove') }}>{t('research.github.remove')}</Button>
                  </div>
                </div>
                {!sub.active || sub.frozen ? <EmptyState title={t(sub.active ? 'research.github.frozen' : 'research.github.paused')} variant="plain" /> : <>
                  <SegmentedControl<Panel> appearance="chip" value={panel} label={t('research.github.views')} onChange={props.selectPanel}
                    items={panels.filter(value => value !== 'history' || history).map(value => ({ value, label: t(`research.github.${value}`) }))} />
                  <div className="min-w-0">
                    {panel === 'events' && <Activity client={client} sub={sub} />}
                    {panel === 'history' && <CommitHistory client={client} sub={sub} choose={props.choose}
                      subscriptions={items} connected={connected} />}
                    {panel === 'detail' && <Overview client={client} sub={sub} />}
                    {panel === 'compare' && <Compare client={client} sub={sub} />}
                    {panel === 'topics' && <Discover client={client} sub={sub} subscriptions={items} />}
                    {panel === 'briefs' && <Briefs client={client} sub={sub} />}
                  </div>
                </>}
              </div>
            </ScrollArea>
          </div>
        </div>
      )}
    {dialog === 'follow' && <FollowDialog {...controls} mode={access.mode} host={access.host}
      submit={target => change({ action: 'follow', target })}
      refresh={running || !value ? undefined : target => change({ action: 'follow', target },
        new Set(items.filter(item => !item.active || item.frozen).map(item => item.id)))} />}
    {dialog === 'access' && <AccessDialog {...controls} state={access} submit={(mode, host) => props.configure('access', { mode, host })} />}
    {dialog === 'schedule' && <ScheduleDialog {...controls} state={access} submit={preferences => props.configure('preferences', { preferences })} />}
    {dialog === 'review' && subject?.active && !subject.frozen && (
      <ReviewDialog {...controls} privateMode={access.mode === 'private'} submit={props.openReview}
        choices={[subject, ...items.filter(s => s !== subject && s.active && !s.frozen)].map(s => ({
          id: s.id, label: target(s) + ' · ' + t(`research.github.kind.${s.target.kind}`),
        }))} />
    )}
    {dialog === 'remove' && subject && <ConfirmDialog open onClose={close} loading={busy}
      title={t('research.github.remove')} body={props.dialogError ?? t('research.github.confirmRemove', { target: target(subject) })}
      confirmLabel={t('research.github.remove')} cancelLabel={t('research.github.cancel')} confirmVariant="danger"
      onConfirm={() => change({ action: 'unfollow', subscriptionId: subject.id })} />}
  </>
}

export default function GitHubIntelligence(props: TrackerProps) {
  const owner = useServerConnectionStore(s => s.activeProfileId)
  const local = useServerConnectionStore(s => s.activeMode !== 'remote' && !s.switching)
  if (!local || !getDesktopHost().isDesktop) return null
  return <SessionTracker key={JSON.stringify([owner, props.sessionId, !!props.autoEnable])} {...props} />
}
