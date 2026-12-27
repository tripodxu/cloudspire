import { useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { EmptyState } from '@/components/ui/EmptyState'
import { ErrorState } from '@/components/ui/ErrorState'
import { Input } from '@/components/ui/Input'
import { LoadingState } from '@/components/ui/LoadingState'
import { SelectField } from '@/components/ui/SelectField'
import { useTranslation } from '@/i18n'
import { Evidence, EventList, Pager, Partial, useClock, type PanelProps } from '@/pages/research/github/Activity'
import type { Comparison, Detail, EventSummary, Feed, Ranked, Subscription } from '@/pages/research/github/client'
import { useRequest } from '@/pages/research/github/useRequest'

const muted = 'text-xs leading-5 text-[var(--color-text-secondary)]'
const list = 'divide-y divide-[var(--color-border)]'
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-border-focus)]'

export function Overview({ client, sub }: PanelProps) {
  const t = useTranslation()
  const clock = useClock()
  const { value, error } = useRequest<Detail>(client, sub.id + sub.generation, 'detail', { subscriptionId: sub.id })
  if (error) return <ErrorState title={t(error)} />
  if (!value) return <LoadingState label={t('research.github.loading')} />
  const { trend } = value
  const { stats } = trend
  return (
    <div className="flex flex-col gap-3">
      {stats && <div className="flex flex-wrap items-center gap-2 text-[13px]">
        {stats.language && <Badge>{stats.language}</Badge>}
        {stats.topics.map(topic => <Badge key={topic} variant="outline">{topic}</Badge>)}
        {stats.pushed && <span className={muted}>{t('research.github.pushed')} · {clock(stats.pushed)}</span>}
      </div>}
      <h3 className="text-sm font-semibold">{t('research.github.trend')}</h3>
      <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-border)]">
        {(['stars', 'forks', 'commits', 'contributors', 'releases', 'closed'] as const).map(key => {
          const snapshot = key === 'stars' || key === 'forks'
          const primary = snapshot ? stats?.[key] : trend[key]
          const delta = trend[key]
          const secondary = snapshot ? delta === null ? t('research.github.unknown') : (delta > 0 ? '+' : '') + delta : trend.previous[key]
          return (
            <div className="bg-[var(--color-surface)] px-4 py-3" key={key}>
              <dt className={muted}>{t(`research.github.${key}`)}</dt>
              <dd className="mt-1 flex flex-wrap items-baseline gap-2 tabular-nums">
                <span className="text-[18px] font-semibold">{primary ?? '—'}</span>
                <span className={muted}>{secondary}</span>
              </dd>
            </div>
          )
        })}
      </dl>
      <div className={muted}>
        <p>{t('research.github.trendHint')}</p>
        {trend.baseline !== null && <p>{t('research.github.baseline', { time: clock(trend.baseline) })}</p>}
        {trend.incomplete && <Partial />}
      </div>
    </div>
  )
}

function BriefEvents({ client, sub, period }: PanelProps & { period: string }) {
  const t = useTranslation()
  const [offset, setOffset] = useState(0)
  const { value, error } = useRequest<Feed>(client, sub.id + sub.generation, 'brief', { subscriptionId: sub.id, period, offset })
  if (error) return <ErrorState title={t(error)} />
  if (!value) return <LoadingState label={t('research.github.loading')} />
  return <>
    <EventList client={client} value={value} />
    <Pager prev={offset ? () => setOffset(offset - 24) : undefined} next={value.more ? () => setOffset(offset + 24) : undefined} />
  </>
}

export function Briefs({ client, sub }: PanelProps) {
  const t = useTranslation()
  const [offset, setOffset] = useState(0)
  const [period, setPeriod] = useState('')
  const { value, error } = useRequest<Detail>(client, sub.id + sub.generation, 'detail', { subscriptionId: sub.id, offset })
  if (error) return <ErrorState title={t(error)} />
  if (!value) return <LoadingState label={t('research.github.loading')} />
  const format = (p: string) => p.endsWith('/7') ? t('research.github.period', { date: p.slice(0, 10) }) : p
  if (period) return <>
    <div className="flex items-center gap-3">
      <Button variant="secondary" size="sm" onClick={() => setPeriod('')}>{t('research.github.back')}</Button>
      <h3 className="text-sm font-semibold">{format(period)}</h3>
    </div>
    <BriefEvents client={client} sub={sub} period={period} />
  </>
  return <>
    {!value.briefs.length && <EmptyState variant="plain" title={t('research.github.noBriefs')} />}
    <ul className={list}>
      {value.briefs.map(d => (
        <li key={d.id}>
          <button type="button" className={`flex w-full flex-wrap items-center gap-3 px-2 py-3 text-left hover:bg-[var(--color-surface-hover)] ${focus}`}
            onClick={() => setPeriod(d.period)}>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium">{format(d.period)}</span>
              <span className={muted}>{t('research.github.summary', { count: d.count, important: d.important })}</span>
            </span>
            <Badge tone={d.delivery === 'unconfirmed' ? 'warning' : 'neutral'}>{t(`research.github.delivery.${d.delivery}`)}</Badge>
            <ChevronRight size={15} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </li>
      ))}
    </ul>
    <Pager prev={offset ? () => setOffset(offset - 20) : undefined} next={value.briefs.length === 20 ? () => setOffset(offset + 20) : undefined} />
  </>
}

export function Compare({ client, sub }: PanelProps) {
  const t = useTranslation()
  const clock = useClock()
  const [kind, setKind] = useState<'file' | 'release'>(['file', 'directory'].includes(sub.target.kind) ? 'file' : 'release')
  const [left, setLeft] = useState('')
  const [right, setRight] = useState('')
  const [offset, setOffset] = useState(0)
  const [pair, setPair] = useState<{ left: string; right: string }>()
  const subscriptionId = sub.id
  const key = sub.id + sub.generation
  const versions = useRequest<Feed>(client, key, 'events', { subscriptionId, kind, limit: 100, offset })
  const { value, error } = useRequest<Comparison>(client, key, pair ? 'compare' : undefined, { subscriptionId, ...pair })
  const available = versions.value?.events.filter(e => !e.labels.includes('unlisted') && !e.labels.includes('binary')) ?? []
  // The API restricts comparisons to the same repository, path and format.
  // Do not offer a patch against a snapshot, or silently switch files.
  const group = (e: EventSummary) => JSON.stringify([e.repoId, e.kind, e.path, e.fileFormat])
  const grouped = new Map<string, EventSummary[]>()
  for (const e of available) {
    const key = group(e)
    if (!grouped.has(key)) grouped.set(key, [])
    grouped.get(key)!.push(e)
  }
  const choices = available.filter(e => grouped.get(group(e))!.length > 1)
  const selected = choices.find(e => e.id === right) ?? choices[0]
  const second = selected?.id ?? ''
  const earlier = selected ? grouped.get(group(selected))!.filter(e => e.id !== second) : []
  const first = earlier.some(e => e.id === left) ? left : earlier[0]?.id ?? ''
  const option = (e: EventSummary) => ({
    value: e.id,
    label: [e.title, e.fileFormat && t(`research.github.format.${e.fileFormat}`),
      e.sha?.slice(0, 8) ?? e.revision.slice(0, 8), clock(e.at)].filter(Boolean).join(' · '),
  })
  function reset() { setLeft(''); setRight(''); setPair(undefined) }
  return (
    <div className="flex flex-col gap-3">
      <SelectField<'release' | 'file'> label={t('research.github.eventKind')} value={kind}
        options={(['release', 'file'] as const).map(k => ({ value: k, label: t(`research.github.kind.${k}`) }))}
        onChange={k => { reset(); setOffset(0); setKind(k) }} />
      {versions.error ? <ErrorState title={t(versions.error)} /> : !versions.value ? <LoadingState label={t('research.github.loading')} />
        : !choices.length ? <EmptyState variant="plain" title={t('research.github.noCompare')} /> : <>
          <SelectField label={t('research.github.before')} options={earlier.map(option)} value={first} onChange={v => { setLeft(v); setPair(undefined) }} />
          <SelectField label={t('research.github.after')} options={choices.map(option)} value={second} onChange={v => { setRight(v); setPair(undefined) }} />
          <Button size="base" className="self-start" disabled={!first || !second || first === second}
            onClick={() => setPair({ left: first, right: second })}>{t('research.github.compare')}</Button>
        </>}
      <Pager prev={offset ? () => { reset(); setOffset(offset - 100) } : undefined}
        next={versions.value?.more ? () => { reset(); setOffset(offset + 100) } : undefined} />
      {error && <ErrorState title={t(error)} />}
      {pair && !value && !error && <LoadingState label={t('research.github.loading')} />}
      {value && <>
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          {[value.left, value.right].map(e => <div key={e.id}>{e.revision.slice(0, 8)} <Evidence event={e} client={client} /></div>)}
        </div>
        {value.truncated && <p className={muted}>{t('research.github.diffPartial')}</p>}
        {!!value.lines.length && (
          <pre className="overflow-auto rounded-[var(--radius-md)] border border-[var(--color-border)] py-2 font-mono text-xs leading-5">
            {value.lines.map((line, i) => (
              <code key={i} className={line.kind === 'added' ? 'block bg-[var(--color-success-container)] px-3 text-[var(--color-on-success-container)]'
                : line.kind === 'removed' ? 'block bg-[var(--color-error-container)] px-3 text-[var(--color-on-error-container)]' : 'block px-3'}>
                {line.kind === 'added' ? '+ ' : line.kind === 'removed' ? '- ' : '  '}{line.text.replace(/\r?\n$/, '')}
              </code>
            ))}
          </pre>
        )}
      </>}
    </div>
  )
}

export function Discover({ client, sub, subscriptions }: PanelProps & { subscriptions: Subscription[] }) {
  const t = useTranslation()
  const [query, setQuery] = useState('')
  const [paper, setPaper] = useState(sub.target.kind === 'project' ? sub.target.detail ?? '' : '')
  const [terms, setTerms] = useState<{ query?: string; paper?: string }>()
  const enabled = subscriptions.filter(s => s.active && !s.frozen)
  const { value, error } = useRequest<Ranked>(client, enabled.map(s => s.generation).join('.'), terms ? 'recommend' : undefined,
    { sourceIds: enabled.map(s => s.id), ...terms })
  return <>
    <form className="flex flex-col items-start gap-3" onSubmit={e => {
      e.preventDefault()
      setTerms({ query: query.trim() || undefined, paper: paper.trim() || undefined })
    }}>
      <p className={muted}>{t('research.github.discoverHint')}</p>
      <div className="grid w-full gap-3 sm:grid-cols-2">
        <Input label={t('research.github.keyword')} maxLength={128} value={query} onChange={e => setQuery(e.target.value)} />
        <Input label={t('research.github.paper')} maxLength={160} value={paper} onChange={e => setPaper(e.target.value)} />
      </div>
      <Button size="base" type="submit" loading={!!terms && !error && !value}>{t('research.github.discover')}</Button>
    </form>
    {error && <ErrorState title={t(error)} />}
    {value && <>
      <p className={`mt-4 ${muted}`}>{t('research.github.sample', { count: value.sampled })}</p>
      {value.incomplete && <Partial />}
      {!value.results.length && <EmptyState variant="plain" title={t('research.github.noEvents')} />}
      <ol className={list}>
        {value.results.map(row => (
          <li key={row.repo} className="space-y-2 py-3">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="break-all font-semibold">{row.repo}</span>
              <Badge tone="brand">{t('research.github.score', { score: row.score })}</Badge>
              <div className="ml-auto"><Evidence client={client} event={row.evidence} /></div>
            </div>
            <p dir="auto" className={`line-clamp-2 break-words ${muted}`}>{row.evidence.quote}</p>
            <div className="flex flex-wrap gap-1">
              {Object.entries(row.reasons).map(([reason, points]) => (
                <Badge variant="outline" key={reason}>{t(`research.github.reason.${reason as keyof typeof row.reasons}`)} {points > 0 ? '+' : ''}{points}</Badge>
              ))}
            </div>
          </li>
        ))}
      </ol>
    </>}
  </>
}
