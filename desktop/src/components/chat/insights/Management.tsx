import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError } from '@/api/client'
import { connectionRequest } from '@/api/connectionScope'
import {
  canManage, exchangePageSize, insightsApi, type ContextPreview, type ContextState, type ResearchContextCommand, type ResearchContextEvent, type Selection,
} from '@/api/insights'
import { address, candidates, confirmUnpin, exchange, permits, previewValid, readContext, stillSelectable, type Action, type ExchangePage } from '@/components/chat/insights/contextActions'
import { CompositionRing } from '@/components/chat/insights/Metrics'
import { useResource } from '@/components/chat/insights/useResource'
import { number, signed, useText } from '@/components/chat/insights/viewModel'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { Checkbox } from '@/components/ui/Checkbox'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { EmptyState } from '@/components/ui/EmptyState'
import { ErrorState } from '@/components/ui/ErrorState'
import { LoadingState } from '@/components/ui/LoadingState'
import { SearchField } from '@/components/ui/SearchField'
import { useTranslation } from '@/i18n'
import { useContextUsageStore, type ContextUsageRevision } from '@/stores/contextUsageStore'

type Props = { owner: Selection; revoke: () => void; refresh: () => void; revision: ContextUsageRevision }
type Notice = 'changed' | 'applied' | 'cancelled' | 'unavailable'
type Reload = (notice: Notice) => void

export function RequestChange({ event }: { event: ResearchContextEvent }) {
  const t = useTranslation()
  const s = useText()
  const missing = s('unknown')
  return (
    <div className="space-y-1 py-1.5 text-xs leading-5 break-all">
      <strong>#{event.sequence} · {s(event.action)}</strong>
      {' · '}{event.measurement === 'unavailable' || event.deltaTokens === null ? missing :
        <>{event.measurement === 'reported' ? s('reported') : t('contextIndicator.estimate')} {signed(event.deltaTokens, missing)}</>}
      <p className="text-[var(--color-text-tertiary)]">{event.agentId} {event.requestId}</p>
      {event.refs.length > 0 && <ul aria-label={t('trajectory.detail.source')}>
        {event.refs.map((ref, index) => (
          <li key={index}>{ref.kind} · {ref.sourceId} · {ref.unitId} · {ref.revision}</li>
        ))}
      </ul>}
    </div>
  )
}

export function ContextHistory({ events }: { events: ResearchContextEvent[] }) {
  const s = useText()
  const [limit, setLimit] = useState(20)
  const [open, setOpen] = useState(false)
  return (
    <details onToggle={event => setOpen(event.currentTarget.open)} className="text-xs">
      <summary className="cursor-pointer py-1 focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]">
        {s('history')} · {events.length}
      </summary>
      {open && <div className="max-h-60 overflow-auto">
        {!events.length && <p>{s('none')}</p>}
        <ol className="divide-y divide-[var(--color-border)]">
          {events.slice(-limit).reverse().map(event => (
            <li key={event.sequence}><RequestChange event={event} /></li>
          ))}
        </ol>
        {events.length > limit && <Button size="sm" variant="ghost" onClick={() => setLimit(value => value + 20)}>
          {s('older')}
        </Button>}
      </div>}
    </details>
  )
}

function Plan({ data }: { data: ContextState }) {
  const s = useText()
  const missing = s('unknown')
  const last = data.lastRequest
  const exchanges = new Map(data.recent?.map(row => [exchange(row.ref), row.excerpt]))
  const matches = data.events.filter(event => event.requestId === last?.requestId &&
    !event.agentId && ['recall', 'offload', 'fallback'].includes(event.action))
  const sent = matches.length === 1 ? matches[0] : undefined
  // Fallback events can retain the original plan even when nothing reached the model.
  const delivered = sent && sent.action !== 'fallback'
  const references = new Set(delivered ? sent.refs.map(address) : [])
  return (
    <div className="min-w-0 space-y-3 text-xs leading-5">
      <h3 className="text-[13px] font-semibold">{s('plan')}</h3>
      {data.plan?.length ? <ul className="max-h-44 space-y-2 overflow-auto">
        {data.plan.map(({ ref, groupRef, kind, memory }) => (
          <li key={address(ref)}>
            <div className="flex flex-wrap items-center gap-x-2">
              <Badge>{s(kind)}</Badge>
              <span className="text-[var(--color-text-tertiary)]">
                {delivered ? s(references.has(address(ref)) || (memory && references.has(address(memory))) ? 'matched' : 'unconfirmed') : missing}
              </span>
            </div>
            <details className="[overflow-wrap:anywhere]">
              <summary className="cursor-pointer focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]">
                {exchanges.get(exchange(groupRef ?? ref)) || ref.unitId}
              </summary>
              <span className="text-[var(--color-text-tertiary)]">{ref.kind} · {ref.sourceId} · {ref.unitId} · {ref.revision}</span>
            </details>
          </li>
        ))}
      </ul> : <p>{data.plan ? s('none') : missing}</p>}
      <h3 className="border-t border-[var(--color-border)] pt-3 text-[13px] font-semibold">{s('actual')}</h3>
      {last ? <>
        <p className="break-all">{last.model} · {last.requestId} · {sent && s(sent.action)}</p>
        <div className="flex flex-wrap items-center gap-3">
          {/* The engine includes cache reads and writes in its prompt total. */}
          {last.input !== null && last.window > 0 && (
            <CompositionRing values={[last.input]} total={last.window}
              caption={Math.round(last.input / last.window * 100) + '%'}
              label={s('windowParts', { used: number(last.input, missing), limit: number(last.window, missing) })} />
          )}
          <p className="min-w-0 flex-1 basis-[170px]">{s('meter', {
            window: number(last.window, missing), reserved: number(last.reservedOutput, missing),
            tools: number(last.tools, missing), recall: number(last.recall, missing),
            summary: number(last.summary, missing), delta: signed(last.deltaTokens, missing),
          })}</p>
        </div>
        <p>{last.input === null && last.output === null ? missing : s('reported')} · {s('sent', {
          prompt: number(last.input, missing), output: number(last.output, missing),
          read: number(last.cacheRead, missing), write: number(last.cacheWrite, missing),
        })}</p>
      </> : <p>{missing}</p>}
      <p className="text-[var(--color-text-tertiary)]">{s('matchNote')}</p>
      <ContextHistory events={data.events} />
    </div>
  )
}

type Navigation = {
  page?: ExchangePage
  navigate: (page: ExchangePage) => void
  query: string
  setQuery: (query: string) => void
}

function GroupPager({ data, navigate, locked }: Pick<Navigation, 'navigate'> & { data: ContextState; locked?: boolean }) {
  const s = useText()
  const offset = data.groupOffset ?? 0
  const next = data.nextGroupOffset
  if (!offset && next == null) return null
  return (
    <div className="flex flex-wrap items-center gap-1 text-xs">
      <Button size="sm" variant="ghost" disabled={locked || !offset}
        onClick={() => navigate({ offset: offset - exchangePageSize, revision: data.revision })}>{s('laterGroups')}</Button>
      <span role="status">{s('groupPage', { page: offset / exchangePageSize + 1 })}</span>
      <Button size="sm" variant="ghost" disabled={locked || next == null}
        onClick={() => next != null && navigate({ offset: next, revision: data.revision })}>{s('earlierGroups')}</Button>
    </div>
  )
}

function Editor({ owner, data, reload, revoke, navigation }: Pick<Props, 'owner' | 'revoke'> & {
  data: ContextState & { items: ReturnType<typeof candidates> }; reload: Reload; navigation: Navigation
}) {
  const t = useTranslation()
  const s = useText()
  const [picked, setPicked] = useState<string[]>([])
  const { query, setQuery, navigate } = navigation
  const [preview, setPreview] = useState<ContextPreview>()
  const [expired, setExpired] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const previewPanel = useRef<HTMLElement>(null)
  const [busy, setBusy] = useState(false)
  const [retry, setRetry] = useState<ResearchContextCommand>()
  const request = useRef<AbortController | null>(null)
  const { items } = data
  const selected = items.filter(item => picked.includes(address(item.ref)))
  const refs = selected.map(item => item.ref)
  const affected = selected.every(item => item.anchorCount !== undefined)
    ? selected.reduce((n, item) => n + (item.anchorCount ?? 0), 0) : null
  const ready = preview && !expired && previewValid(preview, data.revision, refs)
  const excerpts = new Map(selected.map(item => [address(item.ref), item.excerpt]))
  const term = query.trim().toLowerCase()
  const filtered = items.filter(item =>
    [item.excerpt, item.ref.unitId, item.ref.sourceId, ...(item.tools ?? [])]
      .some(value => value?.toLowerCase().includes(term)))

  useEffect(() => () => request.current?.abort(), [])
  useEffect(() => {
    if (!preview) return
    previewPanel.current?.scrollIntoView?.({ block: 'nearest' })
    const remaining = Date.parse(preview.expiresAt) - Date.now()
    const timer = setTimeout(() => setExpired(true), Math.max(0, Math.min(remaining, 2147483647)))
    return () => clearTimeout(timer)
  }, [preview])

  function clearPreview() {
    setPreview(undefined)
    setConfirming(false)
    setRetry(undefined)
    setExpired(false)
  }

  async function send(command: ResearchContextCommand) {
    if (request.current || !data.actions.includes(command.action)) return
    const applying = command.action === 'apply-compact'
    if (applying && (!ready || command.previewId !== preview.previewId)) return
    const controller = connectionRequest()
    request.current = controller
    const { signal } = controller
    setBusy(true)
    setRetry(undefined)
    if (!applying) clearPreview()
    try {
      const current = await insightsApi.selection(owner.sessionId, signal)
      signal.throwIfAborted()
      if (!canManage(current) || current.moduleRevisions.insights !== owner.moduleRevisions.insights ||
          current.moduleRevisions.memory !== owner.moduleRevisions.memory) return revoke()
      // A retry with the same id can return the original receipt after a lost
      // response. A fresh action, in contrast, must still match current state.
      if (!retry) {
        const fresh = await insightsApi.state(owner, 0, signal, data.groupOffset)
        signal.throwIfAborted()
        const checkAction = command.action === 'apply-compact' ? 'preview-compact' : command.action
        if (fresh.revision !== data.revision || !fresh.actions.includes(command.action) ||
            !stillSelectable(fresh, selected, checkAction)) return reload('changed')
      }
      if (applying && (!preview || !previewValid(preview, data.revision, refs))) return setExpired(true)
      const result = await insightsApi.command(owner, command, signal)
      signal.throwIfAborted()
      if (result.status === 'preview' && command.action === 'preview-compact' && result.revision === data.revision) {
        const full = await insightsApi.preview(owner, result.previewId, data.revision, signal, refs[0]?.scopeId)
        signal.throwIfAborted()
        if (result.estimatedDeltaTokens !== full.estimatedDeltaTokens) return reload('changed')
        setPreview(full)
      } else if (result.status === 'applied' && command.action !== 'preview-compact' && result.revision !== data.revision) reload('applied')
      else if (result.status === 'unavailable' || result.status === 'cancelled') reload(result.status)
      else reload('changed')
    } catch (error) {
      if (signal.aborted) return
      if (error instanceof ApiError && [401, 403].includes(error.status)) revoke()
      else if (error instanceof ApiError && error.status === 409) reload('changed')
      else if (error instanceof TypeError || (error instanceof Error && error.message.startsWith('Request timed out')) ||
        (error instanceof ApiError && [500, 502, 504].includes(error.status))) setRetry(command)
      else reload('unavailable')
    } finally {
      request.current = null
      if (!signal.aborted) setBusy(false)
      controller.abort()
    }
  }

  function command(action: Action | 'apply-compact') {
    const common = { sessionId: owner.sessionId, requestId: crypto.randomUUID(), expectedRevision: data.revision }
    if (action === 'apply-compact') {
      if (preview && ready) void send({ ...common, action, previewId: preview.previewId })
    } else if (refs.length && selected.every(item => permits(item, action))) {
      if (action === 'unpin' && !confirming && (selected.length > 1 || selected.some(confirmUnpin))) {
        setConfirming(true)
        return
      }
      setConfirming(false)
      void send({ ...common, action, refs })
    }
  }

  return (
    <div className="min-w-0 space-y-3">
      <GroupPager data={data} navigate={navigate} locked={busy || Boolean(retry) || picked.length > 0} />
      <SearchField label={s('find')} placeholder={s('find')} value={query} onChange={setQuery}
        maxLength={256} clearable clearLabel={t('common.clearSearch')} size="sm" />
      <div className="scrollbar-autohide max-h-64 divide-y divide-[var(--color-border)] overflow-auto">
        {!filtered.length && <EmptyState size="sm" title={query ? t('trajectory.search.noResults') : s('noRefs')} />}
        {filtered.map(item => {
          const key = address(item.ref)
          const checked = picked.includes(key)
          return (
            <Checkbox key={key} size="sm" checked={checked} disabled={busy || Boolean(retry) || (!checked && picked.length >= 32)}
              containerClassName="py-2" onChange={() => {
                clearPreview()
                setPicked(checked ? picked.filter(id => id !== key) : [...picked, key])
              }} label={<span className="break-all">{item.kind && <Badge>{s(item.kind)}</Badge>} {item.excerpt || item.ref.unitId}</span>}
              description={<span className="break-all">{item.ref.kind} · {item.ref.unitId} {item.tools?.join(', ')}</span>} />
          )
        })}
      </div>
      {items.length > 0 && <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--color-text-secondary)]">
        <span>{s('selected', { count: selected.length })}</span>
        {picked.length > 0 && <Button size="sm" variant="ghost" disabled={busy || Boolean(retry)} onClick={() => {
          clearPreview()
          setPicked([])
        }}>{s('clearPicks')}</Button>}
      </div>}
      <div className="flex flex-wrap gap-2">
        {data.actions.map(action => action === 'apply-compact' ? null : (
          <Button key={action} size="sm" variant="secondary"
            disabled={busy || Boolean(retry) || !selected.length || !selected.every(item => permits(item, action))}
            onClick={() => command(action)}>{s(action)}</Button>
        ))}
        {busy && <Button variant="ghost" size="sm" onClick={() => {
          request.current?.abort()
          reload('cancelled')
        }}>{t('common.cancel')}</Button>}
      </div>
      {confirming && !busy && <ConfirmDialog open title={s('unpinTitle', { count: selected.length })}
        body={<>{affected && affected > 1 ? <strong>{s('pinsAffected', { count: affected })} </strong> : null}{s('unpinImpact')}</>}
        cancelLabel={t('common.cancel')} confirmLabel={s('unpinGroup')}
        onClose={() => setConfirming(false)} onConfirm={() => command('unpin')} />}
      {retry && <div className="space-y-2">
        <ErrorState title={s('receiptLost')} size="sm"
          onRetry={retry.action !== 'apply-compact' || ready ? () => void send(retry) : undefined} retryLabel={t('common.retry')} />
        <Button size="sm" variant="ghost" onClick={() => reload('cancelled')}>{t('common.cancel')}</Button>
      </div>}
      {preview && (
        <section ref={previewPanel} className="space-y-2 border-t border-[var(--color-border)] pt-3 text-xs">
          <h3 className="font-semibold">{s('preview', { delta: signed(preview.estimatedDeltaTokens, s('unknown')),
            time: new Date(preview.expiresAt).toLocaleTimeString() })}</h3>
          <ul className="max-h-52 space-y-2 overflow-auto">
            {preview.groups.map((group, index) => (
              <li key={index} className="[overflow-wrap:anywhere]">
                <Badge>{s(group.effect)}</Badge>{' '}
                {group.refs.map(ref => excerpts.get(address(ref))).filter(Boolean).join(' · ')}
                <p className="text-[var(--color-text-tertiary)]">{group.refs.map(ref => ref.unitId).join(', ')}</p>
                {group.proposedText && <p className="mt-1 whitespace-pre-wrap">{group.proposedText}</p>}
              </li>
            ))}
          </ul>
          {!ready && <ErrorState size="sm" title={s('previewInvalid')} />}
          {data.actions.includes('apply-compact') && <Button size="sm" variant="primary"
            disabled={!ready || busy || Boolean(retry)} onClick={() => command('apply-compact')}>{s('apply-compact')}</Button>}
          <Button size="sm" variant="ghost" disabled={busy || Boolean(retry)} onClick={clearPreview}>{t('common.cancel')}</Button>
        </section>
      )}
    </div>
  )
}

function Snapshot({ owner, revoke, refresh, revision, reload, navigation }: Props & { reload: Reload; navigation: Navigation }) {
  const t = useTranslation()
  const s = useText()
  const latest = useRef(revision)
  latest.current = revision
  const { page } = navigation
  const load = useCallback(async (signal: AbortSignal) => {
    const snapshot = await readContext(owner, latest.current, signal, page)
    // Validate counts before mounting any controls. A contradictory pair
    // must not become an unconfirmed destructive action in the editor.
    const items = candidates(snapshot)
    if (snapshot.recent) items.reverse()
    return { ...snapshot, items }
  }, [owner, page])
  const { data, error } = useResource(load, revoke)
  if (error) return <ErrorState title={s(error === 'changed' ? 'changed' : 'unavailable')} onRetry={refresh} retryLabel={t('common.retry')} />
  if (!data) return <LoadingState label={t('contextIndicator.loading')} />
  return (
    <>
      {(data.gap || data.incomplete) && <Badge tone="warning">{s('partial')}</Badge>}
      <div className="grid items-start gap-3 @[680px]:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)]">
        <Card className="min-w-0">
          {data.actions.length ? <Editor owner={owner} data={data} reload={reload} revoke={revoke} navigation={navigation} />
            : <div>
                <GroupPager data={data} navigate={navigation.navigate} />
                <EmptyState title={s('readOnly')} description={s('requiresEngine')} />
              </div>}
        </Card>
        <Card className="min-w-0"><Plan data={data} /></Card>
      </div>
    </>
  )
}

export function Management(props: Props) {
  const s = useText()
  const [version, setVersion] = useState(0)
  const [page, setPage] = useState<ExchangePage>()
  const [query, setQuery] = useState('')
  function navigate(destination: ExchangePage) {
    setPage(destination)
    setNotice(undefined)
  }
  const [notice, setNotice] = useState<Notice>()
  const meter = useRef<AbortController | null>(null)
  useEffect(() => () => meter.current?.abort(), [])
  function reload(message: Notice) {
    setNotice(message)
    setPage(undefined)
    setQuery('')
    setVersion(value => value + 1)
    if (message === 'changed' || message === 'applied') {
      meter.current?.abort()
      const controller = connectionRequest()
      meter.current = controller
      void useContextUsageStore.getState().refresh(props.owner.sessionId, props.revision, 'manual', true, false, controller.signal)
        .finally(() => controller.abort())
    }
  }
  return (
    <div className="space-y-3">
      {notice && <p role="status">{s(notice)}</p>}
      {notice !== 'unavailable' && notice !== 'cancelled' && <Snapshot key={version + '/' + (page?.offset ?? 0)}
        {...props} reload={reload} navigation={{ page, navigate, query, setQuery }} />}
    </div>
  )
}
