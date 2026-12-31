import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { ApiError } from '@/api/client'
import { connectionRequest } from '@/api/connectionScope'
import { canManage, insightsApi, promptTokens, totalTokens, type EventPage, type ResearchContextEvent, type Selection } from '@/api/insights'
import { trajectoryApi } from '@/api/trajectory'
import { readContext } from '@/components/chat/insights/contextActions'
import { ContextHistory, RequestChange } from '@/components/chat/insights/Management'
import { Metrics } from '@/components/chat/insights/Metrics'
import { failure, useResource, type Resource } from '@/components/chat/insights/useResource'
import { isResultRow, mergeEvents, number, signed, useText } from '@/components/chat/insights/viewModel'
import { contextLabel, userLabel } from '@/components/trajectory/trajectoryLabels'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { EmptyState } from '@/components/ui/EmptyState'
import { ErrorState } from '@/components/ui/ErrorState'
import { LoadingState } from '@/components/ui/LoadingState'
import { SearchField } from '@/components/ui/SearchField'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { seriesColor } from '@/features/tokenUsage/usageModel'
import { useTranslation } from '@/i18n'
import { formatCompactTokens } from '@/lib/sessionUsageMetrics'
import type { ChatNavigationTarget } from '@/lib/trajectory/chatTarget'
import { attachmentText, extractDetailContent } from '@/lib/trajectory/detailContent'
import { useFixedRowWindow } from '@/lib/trajectory/useFixedRowWindow'
import { matchesQuery, queryTerms } from '@/lib/trajectory/viewModel'
import { useChatStore } from '@/stores/chatStore'
import type { ContextUsageRevision } from '@/stores/contextUsageStore'
import type { TrajectoryRow } from '@/types/trajectory'

type Props = {
  owner: Selection; revoke: () => void; refresh: () => void; agentId?: string
  revision?: ContextUsageRevision; contextEvents?: ResearchContextEvent[]
  onLocate?: (target: ChatNavigationTarget) => void
}
type Row = ReturnType<typeof mergeEvents>[number]
const ROW_HEIGHT = 64
const MAX_EVENTS = 1000
const canAppend = (page: EventPage) => page.events.length <= MAX_EVENTS - 100
const MAX_TEXT = 65536

// Indexes refer to the filtered, virtualized event list. Draw a bounded block
// containing the selection, in chronological order. Deltas are computed by
// mergeEvents *before* filtering, never between arbitrary search results.
const BARS = 40
const parts = [{ key: 'read', color: 3 }, { key: 'write', color: 4 }, { key: 'input', color: 1 }] as const
function RequestChart({ rows, active, move }: { rows: Row[]; active: number; move: (index: number) => void }) {
  const s = useText()
  const [mode, setMode] = useState<'absolute' | 'delta'>('absolute')
  const requests = useMemo(() => rows.flatMap((row, index) => row.kind === 'request' || row.kind === 'trace'
    ? [{ row, index, input: row.usage && promptTokens(row.usage) }] : []), [rows])
  if (requests.length < 2 || !requests.some(point => point.input !== null)) return null
  const selected = requests.findIndex(point => point.index >= active)
  const target = selected < 0 ? requests.length - 1 : selected
  const start = Math.floor(target / BARS) * BARS
  const points = requests.slice(start, start + BARS).reverse()
  const hasDelta = requests.some(point => point.row.promptDelta !== null)
  const delta = hasDelta && mode === 'delta'
  const peak = Math.max(1, ...points.map(point => Math.abs((delta ? point.row.promptDelta : point.input) ?? 0)))
  const unknown = s('unknown')
  return (
    <Card padding="sm" className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[13px] font-semibold">{s('growth')}</h3>
        {hasDelta && <SegmentedControl size="sm" appearance="chip" label={s('growth')} value={mode} onChange={setMode}
          items={[{ value: 'absolute', label: s('absolute') }, { value: 'delta', label: s('delta') }]} />}
      </div>
      <div className="flex min-w-0 gap-2">
        <div aria-hidden className="flex flex-col justify-between text-[11px] tabular-nums text-[var(--color-text-tertiary)]">
          <span>{formatCompactTokens(peak)}</span>
          <span>{delta ? '−' + formatCompactTokens(peak) : 0}</span>
        </div>
        <div role="group" aria-label={s('growth')} className="relative flex h-24 min-w-0 flex-1 items-stretch gap-px">
          <div aria-hidden className={'absolute inset-x-0 border-t border-[var(--color-border)] ' + (delta ? 'top-1/2' : 'bottom-0')} />
          {points.map(({ row, index, input }, position) => {
            const value = delta ? row.promptDelta : input
            const label = (row.requestId ?? row.trace?.id ?? row.rowId ?? row.key) + ' · ' +
              s('change', { total: number(input, unknown), prompt: signed(row.promptDelta, unknown), cache: signed(row.cacheDelta, unknown) })
            return (
              <button key={row.key} type="button" aria-label={label} title={label} aria-pressed={index === active}
                tabIndex={requests[target]?.index === index ? 0 : -1}
                onClick={() => move(index)}
                onKeyDown={event => {
                  const next = { ArrowLeft: position - 1, ArrowRight: position + 1, Home: 0, End: points.length - 1 }[event.key]
                  if (next === undefined) return
                  event.preventDefault()
                  const point = points[next]
                  if (!point) return
                  move(point.index)
                  event.currentTarget.parentElement?.querySelectorAll('button')[next]?.focus()
                }}
                className="relative min-w-0 flex-1 cursor-pointer rounded-[var(--radius-xs)] hover:bg-[var(--color-surface-hover)] focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] aria-pressed:bg-[var(--color-surface-selected)] aria-pressed:ring-1 aria-pressed:ring-[var(--color-border-focus)]">
                {value === null ? (
                  <span aria-hidden className="absolute inset-x-0 top-1/2 -translate-y-1/2 text-[11px] text-[var(--color-text-tertiary)]">·</span>
                ) : delta ? (
                  <span aria-hidden className="absolute inset-x-0 mx-auto min-h-px max-w-10" style={{
                    [value < 0 ? 'top' : 'bottom']: '50%', height: Math.abs(value) / peak * 50 + '%',
                    backgroundColor: seriesColor(value < 0 ? 4 : 1),
                  }} />
                ) : (
                  <span aria-hidden className="absolute inset-x-0 bottom-0 mx-auto flex h-full max-w-10 flex-col-reverse">
                    {parts.map(({ key, color }) => (
                      <span key={key} style={{ height: row.usage![key]! / peak * 100 + '%', backgroundColor: seriesColor(color) }} />
                    ))}
                  </span>
                )}
              </button>
            )
          })}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--color-text-secondary)]">
        {!delta && parts.map(({ key, color }) => (
          <span key={key} className="inline-flex items-center gap-1.5">
            <span aria-hidden className="size-2 rounded-[var(--radius-xs)]" style={{ backgroundColor: seriesColor(color) }} />
            {s(key)}
          </span>
        ))}
        <span className="ml-auto">{s('growthWindow', { count: points.length, total: requests.length })}</span>
      </div>
    </Card>
  )
}

function trajectorySource(row: Row): TrajectoryRow {
  return {
    id: row.rowId ?? row.key, ts: row.timestamp ?? '', turn: null, loc: row.loc, preview: row.preview,
    label: row.label ?? undefined, kind: row.kind === 'user' ? 'user' : row.kind === 'request' ? 'assistant' : 'context',
  }
}

function eventLabel(row: Row, t: ReturnType<typeof useTranslation>) {
  if (!row.label || row.label === 'tool_interrupted') return null
  if (row.kind === 'user') return userLabel(trajectorySource(row), t) ?? row.label
  if (row.kind === 'context' || row.kind === 'error') return contextLabel(trajectorySource(row), t)
  return row.label
}

function failureBadge(t: ReturnType<typeof useTranslation>, interrupted?: boolean, size?: 'xs') {
  return <Badge tone={interrupted ? 'warning' : 'danger'} size={size}>
    {t(interrupted ? 'trajectory.context.interrupted' : 'trajectory.status.error')}
  </Badge>
}

function Original({ owner, row, agentId, revoke, onLocate, sourceRevision }: Omit<Props, 'refresh'> & { row: Row; sourceRevision: string }) {
  const t = useTranslation()
  const s = useText()
  const load = useCallback(async (signal: AbortSignal) => {
    const verify = async () => {
      signal.throwIfAborted()
      const current = await insightsApi.snapshot(owner, signal, agentId)
      signal.throwIfAborted()
      if (current !== sourceRevision) throw new ApiError(409, null)
    }
    await verify()
    const id = row.rowId!
    const detail = await trajectoryApi.getRow(owner.sessionId, id, row.loc, agentId, { signal })
    if (detail.rowId !== id) throw new ApiError(409, null)
    await verify()
    const source = trajectorySource(row)
    const content = extractDetailContent(source, detail.entries)
    const blocks = [content.text, attachmentText(content.attachment)]
    for (const call of content.toolUses) blocks.push(call.name, JSON.stringify(call.input, null, 2))
    if (isResultRow(row)) {
      for (const tool of row.tools) {
        const result = extractDetailContent({ ...source, kind: 'tool', toolUseId: tool.id }, detail.entries)
        if (result.toolResult !== undefined) blocks.push(tool.id + '\n' + result.toolResult)
      }
    }
    const text = blocks.filter(Boolean).join('\n\n')
    const uuids = detail.entries.map(entry => entry.uuid).filter((id): id is string =>
      typeof id === 'string' && id.length > 0 && id.length <= 240)
    return { uuids, text: text.slice(0, MAX_TEXT), truncated: detail.truncated || text.length > MAX_TEXT || row.truncated }
  }, [agentId, owner, row, sourceRevision])
  const { data, error } = useResource(load, revoke)
  if (error) return <ErrorState size="sm" title={s(error)} />
  if (!data) return <LoadingState size="sm" label={t('trajectory.loading')} />
  return (
    <>
      {data.truncated && <Badge tone="warning">{t('trajectory.detail.truncated')}</Badge>}
      <pre tabIndex={0} className="max-h-60 overflow-auto rounded-[var(--radius-sm)] bg-[var(--color-surface-hover)] p-3 text-xs leading-5 break-words whitespace-pre-wrap focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]">
        {data.text || t('trajectory.detail.notLoaded')}
      </pre>
      {!agentId && onLocate && data.uuids.length > 0 && (row.kind === 'user' || row.kind === 'request') &&
        <Button size="sm" variant="ghost" onClick={() => onLocate({ uuids: data.uuids })}>
          {t('trajectory.detail.locateInChat')}
        </Button>}
    </>
  )
}

function EventDetails({ row, priceSource, sourceRevision, change, ...props }: Props & {
  row: Row; priceSource: string; sourceRevision?: string; change?: ResearchContextEvent
}) {
  const s = useText()
  const t = useTranslation()
  const [open, setOpen] = useState(false)
  const unknown = s('unknown')
  const { usage, trace } = row
  const messages = useChatStore(state => props.onLocate && !props.agentId && row.toolTargets.length
    ? state.sessions[props.owner.sessionId]?.messages : undefined)
  const visibleTools = useMemo(() => {
    // The chat locator takes the first match, including original IDs after
    // remapping. Offer a jump only when both views resolve it uniquely.
    const counts = new Map(row.toolTargets.map(id => [id, 0]))
    function mark(id?: string) {
      if (!id) return
      const count = counts.get(id)
      if (count !== undefined) counts.set(id, count + 1)
    }
    for (const message of messages ?? []) {
      if (message.type !== 'tool_use') continue
      mark(message.toolUseId)
      if (message.originalToolUseId !== message.toolUseId) mark(message.originalToolUseId)
    }
    return counts
  }, [messages, row.toolTargets])
  const measured = usage && (usage.input !== null || usage.output !== null || usage.read !== null || usage.write !== null)
  return (
    <section className="@container min-w-0 space-y-3 break-words" aria-label={t('trajectory.detail.label')}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold">{row.model || eventLabel(row, t) || s(row.kind)}</h3>
        {row.error && row.label !== 'api_retry' && failureBadge(t, row.interrupted)}
        {row.truncated && <Badge tone="warning">{s('partial')}</Badge>}
        {row.attempt !== null && <Badge tone={row.label === 'api_retry' ? 'warning' : 'neutral'}>{s('attempt', { count: row.attempt })}</Badge>}
        {measured && (trace?.measurement === 'upstream'
          ? <Badge tone="success">{s('reported')}</Badge>
          : <Badge variant="outline">{s('recorded')}</Badge>)}
        {row.kind === 'request' && row.promptDelta !== null && row.promptDelta > 0 &&
          row.cacheDelta !== null && row.cacheDelta < 0 && <Badge tone="warning">{s('cacheDrop')}</Badge>}
      </div>
      <div className="text-xs leading-5 text-[var(--color-text-tertiary)]">
        {row.timestamp && <time dateTime={row.timestamp}>{new Date(row.timestamp).toLocaleString()}</time>}
        {row.requestId && <p className="break-all">{s('request')} · {row.requestId}</p>}
        {(row.kind === 'request' || row.kind === 'trace') && !row.requestId && <p>{s('request')} · {unknown}</p>}
      </div>
      {row.kind === 'request' && row.prompt && <p className="line-clamp-3">{s('turn')} · {row.prompt}</p>}
      {(row.kind === 'request' || row.kind === 'user') && row.turn && row.turn.count > 0 && <p className="text-xs leading-5">
        {s('turnUsage', { count: row.turn.count, measured: row.turn.measured, tokens: number(row.turn.tokens, unknown),
          change: signed(row.turn.change, unknown) })}
      </p>}
      {trace && <>
        <p className="text-xs">{trace.source} · {trace.agentId ?? unknown} · {s(trace.status)}</p>
        <p>{s('traceSize', { size: number(trace.bytes, unknown), time: number(trace.durationMs, unknown) })}</p>
      </>}
      {usage ? <>
        <Metrics usage={usage} source={priceSource} />
        {row.kind === 'request' && (
          <p className="text-xs leading-5">{s('change', {
            total: number(promptTokens(usage), unknown), prompt: signed(row.promptDelta, unknown), cache: signed(row.cacheDelta, unknown),
          })}</p>
        )}
      </> : (trace || row.kind === 'request') && <p>{t('trajectory.detail.tokens')} · {unknown}</p>}
      {!!row.advisors?.length && (
        <details className="space-y-2 text-xs">
          <summary className="cursor-pointer py-1 focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]">
            {s('advisors', { count: row.advisors.length })}
          </summary>
          {row.advisors.map((entry, index) => (
            <div key={index} className="space-y-2 border-t border-[var(--color-border)] pt-2">
              <p className="break-all font-medium">{entry.model ?? unknown}</p>
              <Metrics usage={entry.usage} source={priceSource} />
            </div>
          ))}
        </details>
      )}
      {change && <RequestChange event={change} />}
      {row.kind === 'compact' && <p>{s('compactSize', { before: number(row.before, unknown), after: number(row.after, unknown) })}</p>}
      {row.tools.map(tool => (
        <div key={tool.id} className="space-y-1 border-t border-[var(--color-border)] pt-2 text-xs">
          <span className="font-semibold">{tool.name || t('trajectory.kind.tool')}</span> · {tool.id}
          {tool.error && failureBadge(t, tool.interrupted)}
          <p>{s('toolSize', { input: number(tool.inputBytes, unknown), result: number(tool.resultBytes, unknown), time: number(tool.durationMs, unknown) })}</p>
          {props.onLocate && visibleTools.get(tool.id) === 1 && <Button size="sm" variant="ghost"
            aria-label={t('trajectory.detail.locateInChat') + ' · ' + (tool.name || t('trajectory.kind.tool')) + ' · ' + tool.id}
            onClick={() => props.onLocate?.({ toolUseId: tool.id })}>
            {t('trajectory.detail.locateInChat')}
          </Button>}
        </div>
      ))}
      {row.preview && <p className="text-xs leading-5 text-[var(--color-text-secondary)]">{row.preview}</p>}
      {sourceRevision && row.rowId && row.loc.length > 0 && row.kind !== 'error' && <>
        <Button size="sm" variant="secondary" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? t('common.close') : s('original')}
        </Button>
        {open && <Original {...props} row={row} sourceRevision={sourceRevision} />}
      </>}
    </section>
  )
}

function EventList({ page, more, loading, ...props }: Props & { page: EventPage; more: () => void; loading: boolean }) {
  const s = useText()
  const t = useTranslation()
  const id = useId()
  const [selected, setSelected] = useState<string>()
  const [query, setQuery] = useState('')
  const list = useRef<HTMLDivElement>(null)
  const events = useMemo(() => mergeEvents(page.events), [page.events])
  const rows = useMemo(() => {
    const terms = queryTerms(query)
    return terms.length ? events.filter(row => matchesQuery([
      row.requestId, row.preview, row.label, eventLabel(row, t), row.model, row.trace?.id, row.trace?.agentId,
      row.interrupted && t('trajectory.context.interrupted'),
      ...row.advisors?.map(item => item.model) ?? [],
      ...row.tools.flatMap(tool => [tool.id, tool.name]),
    ].filter(Boolean).join('\n').toLowerCase(), terms)) : events
  }, [events, query, t])
  const window = useFixedRowWindow(list, { count: rows.length, rowHeight: ROW_HEIGHT, overscan: 5 })
  const active = Math.max(0, rows.findIndex(row => row.key === selected))
  const current = rows[active]
  // Engine IDs can be local. Only a unique, explicit request ID on both
  // sides of a main-session read is evidence for an inline attribution.
  const change = useMemo(() => {
    const id = current?.requestId
    if (!props.contextEvents || current?.kind !== 'request' || !id || props.agentId) return
    if (events.filter(row => row.requestId === id).length !== 1) return
    const matches = props.contextEvents.filter(event => !event.agentId && event.requestId === id &&
      ['recall', 'offload', 'fallback'].includes(event.action))
    return matches.length === 1 ? matches[0] : undefined
  }, [current, events, props.agentId, props.contextEvents])
  function move(index: number) {
    const target = Math.max(0, Math.min(rows.length - 1, index))
    setSelected(rows[target]?.key)
    window.scrollToIndex(target)
  }
  return (
    <div className="space-y-3">
      {page.trace && <p className="text-xs text-[var(--color-text-tertiary)]">{s('traceNote')}</p>}
      {page.incomplete && <Badge tone="warning">{s('partial')}</Badge>}
      <RequestChart rows={rows} active={active} move={move} />
      <div className="grid gap-5 @[640px]:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
        <div className="min-w-0 space-y-2">
          <SearchField value={query} clearable clearLabel={t('common.clearSearch')} label={s('search')} placeholder={s('search')}
            size="sm" maxLength={256} onNavigate={dir => move(active + (dir === 'up' ? -1 : 1))}
            onChange={value => { setQuery(value); setSelected(undefined); window.scrollToIndex(0) }} />
          <div ref={list} tabIndex={0} role="listbox" aria-label={s('timeline')}
            aria-activedescendant={current && active >= window.start && active < window.end ? id + active : undefined}
            onKeyDown={event => {
              const next = { ArrowDown: active + 1, ArrowUp: active - 1, Home: 0, End: rows.length - 1,
                PageDown: active + 5, PageUp: active - 5 }[event.key]
              if (next !== undefined) { event.preventDefault(); move(next) }
            }}
            className="scrollbar-autohide max-h-[min(42vh,420px)] overflow-y-auto rounded-[var(--radius-control)] focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]">
            <div className="relative" style={{ height: ROW_HEIGHT * rows.length }}>
              {rows.slice(window.start, window.end).map((row, offset) => {
                const index = offset + window.start
                const tokens = row.usage && totalTokens(row.usage)
                const label = eventLabel(row, t)
                return (
                  <div key={row.key} id={id + index} role="option" aria-selected={index === active} aria-setsize={rows.length}
                    aria-posinset={index + 1} onClick={() => { setSelected(row.key); list.current?.focus() }}
                    style={{ height: ROW_HEIGHT, top: index * ROW_HEIGHT }}
                    className="absolute inset-x-0 cursor-pointer space-y-1.5 rounded-[var(--radius-control)] px-3 py-2.5 hover:bg-[var(--color-surface-hover)] aria-selected:bg-[var(--color-surface-selected)]">
                    <div className="flex items-center gap-2 text-xs">
                      <span className="truncate font-semibold">{row.kind === 'error' && label ? label : s(row.kind)}</span>
                      {row.error && row.label !== 'api_retry' && failureBadge(t, row.interrupted, 'xs')}
                      <span className="ml-auto shrink-0 tabular-nums">{tokens === null ? '' : t('settings.activity.tokenValue', { tokens: number(tokens, '') })}</span>
                    </div>
                    <div className="truncate text-xs text-[var(--color-text-secondary)]">
                      {row.timestamp && <span className="mr-1.5 tabular-nums">{new Date(row.timestamp).toLocaleTimeString()}</span>}
                      {row.kind === 'error' && row.attempt !== null ? s('attempt', { count: row.attempt })
                        : row.preview || row.model || row.tools[0]?.name || label || row.requestId || s('unknown')}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
          {!current && <EmptyState size="sm" title={query ? t('trajectory.search.noResults') : t('trajectory.empty.title')}
            description={page.cursor ? t('trajectory.search.noResultsPartial') : undefined} />}
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--color-text-tertiary)]">
            <span role="status">{s('loaded', { count: rows.length, total: events.length })}</span>
            {page.cursor && <Button size="sm" variant="secondary" disabled={loading} onClick={more}>
              {loading ? t('common.loading') : s(canAppend(page) ? 'older' : 'olderBlock')}
            </Button>}
          </div>
        </div>
        {current && <EventDetails key={current.key} {...props} row={current} change={change} priceSource={page.priceSource} sourceRevision={page.sourceRevision} />}
      </div>
    </div>
  )
}

function Pages({ view, ...props }: Props & { view: 'timeline' | 'trace' }) {
  const { owner, revoke, refresh, agentId } = props
  const t = useTranslation()
  const s = useText()
  const [pages, setPages] = useState<Resource<EventPage>>({})
  const [loading, setLoading] = useState(false)
  const [block, setBlock] = useState(0)
  const request = useRef<AbortController | null>(null)
  const read = useCallback(async (previous?: EventPage) => {
    request.current?.abort()
    const controller = connectionRequest()
    request.current = controller
    const { signal } = controller
    setLoading(true)
    try {
      const data = await insightsApi.events(owner, signal, view, previous?.cursor ?? undefined, agentId)
      if (signal.aborted) return
      if (data.cursor && data.cursor === previous?.cursor) throw new ApiError(409, null)
      if (previous && previous.sourceRevision !== data.sourceRevision) throw new ApiError(409, null)
      if (previous && canAppend(previous)) {
        data.events = [...previous.events, ...data.events]
        data.incomplete ||= previous.incomplete
      } else if (previous) setBlock(value => value + 1)
      setPages({ data })
    } catch (error) {
      if (signal.aborted) return
      if (error instanceof ApiError && [401, 403].includes(error.status)) revoke()
      else setPages({ error: failure(error) })
    } finally {
      if (!signal.aborted) setLoading(false)
    }
  }, [owner, agentId, view, revoke])
  useEffect(() => {
    void read()
    return () => request.current?.abort()
  }, [read])
  const { data, error } = pages
  if (error) return <ErrorState title={s(error)} onRetry={refresh} retryLabel={t('common.retry')} />
  if (!data) return <LoadingState label={t('trajectory.loading')} />
  if (data.trace && data.trace !== 'available') return <EmptyState title={s('noTrace')} description={s('traceNote')} />
  return <EventList {...props} key={block} page={data} more={() => void read(data)} loading={loading} />
}

function ContextTimeline({ revision, ...props }: Props & { revision: ContextUsageRevision }) {
  const { owner, revoke } = props
  const s = useText()
  const latest = useRef(revision)
  latest.current = revision
  const load = useCallback((signal: AbortSignal) => readContext(owner, latest.current, signal), [owner])
  const { data, error } = useResource(load, revoke)
  return (
    <>
      {error && <p role="status" className="text-xs">{s(error === 'changed' ? 'changed' : 'unavailable')}</p>}
      {(data?.gap || data?.incomplete) && <Badge tone="warning">{s('partial')}</Badge>}
      {data && <ContextHistory events={data.events} />}
      <Pages {...props} view="timeline" contextEvents={data?.events} />
    </>
  )
}

export function Timeline(props: Props) {
  const t = useTranslation()
  const s = useText()
  const [view, setView] = useState<'timeline' | 'trace'>('timeline')
  return (
    <div className="space-y-3">
      {!props.agentId && <SegmentedControl size="sm" label={t('trajectory.detail.source')} value={view}
        items={[{ value: 'timeline', label: t('trajectory.table.label') }, { value: 'trace', label: s('trace') }]}
        onChange={setView} />}
      {view === 'timeline' && !props.agentId && props.revision && canManage(props.owner)
        ? <ContextTimeline {...props} revision={props.revision} />
        : <Pages {...props} key={view + '/' + (props.agentId ?? '')} view={view} />}
    </div>
  )
}
