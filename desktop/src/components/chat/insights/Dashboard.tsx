import { useCallback, useMemo, useState } from 'react'
import { insightsApi, type InsightStats, type Selection } from '@/api/insights'
import { CompositionRing, PricingSource, TotalsLine, usageKeys } from '@/components/chat/insights/Metrics'
import { useResource } from '@/components/chat/insights/useResource'
import { number, useText } from '@/components/chat/insights/viewModel'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { EmptyState } from '@/components/ui/EmptyState'
import { ErrorState } from '@/components/ui/ErrorState'
import { LoadingState } from '@/components/ui/LoadingState'
import { SearchField } from '@/components/ui/SearchField'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { TokenHeatmap } from '@/features/tokenUsage/TokenHeatmap'
import { TokenStreamChart } from '@/features/tokenUsage/TokenStreamChart'
import { addDays, localDateKey } from '@/features/tokenUsage/heatmapModel'
import {
  buildDailyModelSeries, formatModelName, formatShare, OTHER_MODELS_ID, SERIES_COUNT,
  topModelSeries, type ChartModel,
} from '@/features/tokenUsage/usageModel'
import { useTranslation } from '@/i18n'
import { formatCompactTokens } from '@/lib/sessionUsageMetrics'
import { useSessionStore } from '@/stores/sessionStore'
import { useSettingsStore } from '@/stores/settingsStore'

type Props = { owner: Selection; revoke: () => void; refresh: () => void; onOpenSession?: (id: string) => void }
type Ranking = 'sessions' | 'projects' | 'models'
const PAGE_SIZE = 10
const ranges = ['7', '30', '90'] as const
type Range = typeof ranges[number]

function initialRange(days: InsightStats['days']): Range {
  const today = new Date()
  return ranges.find(range => {
    const start = localDateKey(addDays(today, 1 - Number(range)))
    return days.every(day => day.date >= start)
  }) ?? '90'
}

function chartData(days: InsightStats['days'], length: number, other: string, unknown: string) {
  const today = new Date()
  const start = localDateKey(addDays(today, 1 - length))
  const totals = new Map<string, number>()
  const heatmap = { dailyActivity: days, dailyModelTokens: days }
  // The rankings cover 30 days. A model last used 31–90 days ago still
  // belongs in the chart and may even be one of its four largest series.
  for (const day of days) {
    if (day.date < start) continue
    for (const [id, tokens] of Object.entries(day.tokensByModel)) {
      totals.set(id, (totals.get(id) ?? 0) + tokens)
    }
  }
  const { ranked, tail } = topModelSeries(heatmap, Array.from(totals, ([id, total]) => ({
    id, total, label: id === 'unknown' ? unknown : formatModelName(id),
  })))
  const models: ChartModel[] = [...ranked]
  if (tail.length) models.push({ id: OTHER_MODELS_ID, label: other, series: SERIES_COUNT })
  return {
    heatmap, models, series: buildDailyModelSeries(heatmap, models, length, today),
    activity: new Map(days.map(day => [day.date, day])),
  }
}

function Charts({ data }: { data: InsightStats }) {
  const [mode, setMode] = useState<'trend' | 'heatmap'>('trend')
  const [range, setRange] = useState<Range>(() => initialRange(data.days))
  const t = useTranslation()
  const s = useText()
  const locale = useSettingsStore(state => state.locale)
  const other = t('settings.activity.otherModels')
  const unknown = s('unknown')
  const chart = useMemo(() => chartData(data.days, Number(range), other, unknown), [data.days, range, other, unknown])
  const label = (value: Range) => s('days', { count: Number(value) })
  return (
    <section className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SegmentedControl appearance="chip" size="sm" label={t('settings.activity.tokenActivity')}
          value={mode} onChange={setMode} items={[
            { value: 'trend', label: s('dailyModels') },
            { value: 'heatmap', label: t('settings.activity.heatmapLabel') },
          ]} />
        {mode === 'trend' && (
          <SegmentedControl appearance="chip" size="sm" label={s('dailyModels')} value={range} onChange={setRange}
            items={ranges.map(value => ({ value, label: label(value) }))} />
        )}
      </div>
      {mode === 'heatmap'
        ? <TokenHeatmap locale={locale} stats={chart.heatmap} missingLabel={unknown} />
        : chart.models.length
          ? <TokenStreamChart key={range} locale={locale} days={chart.series} models={chart.models}
              ariaLabel={s('dailyModels') + ' · ' + label(range)}
              activity={chart.activity} missingLabel={unknown} className="min-w-0 pt-2 [overflow-wrap:anywhere]" />
          : <EmptyState size="sm" title={unknown} />}
    </section>
  )
}

function Rankings({ data, onOpenSession }: { data: InsightStats } & Pick<Props, 'onOpenSession'>) {
  const t = useTranslation()
  const s = useText()
  const locale = useSettingsStore(state => state.locale)
  const [group, setGroup] = useState<Ranking>('sessions')
  const [limit, setLimit] = useState(PAGE_SIZE)
  const [query, setQuery] = useState('')
  const sessions = useSessionStore(state => state.sessions)
  const available = useMemo(() => new Set(sessions.filter(row => !row.archived).map(row => row.id)), [sessions])
  const term = query.trim().toLowerCase()
  const rows = data[group].filter(row => (row.requests > 0 || row.saved !== null) &&
    (!term || row.name.toLowerCase().includes(term) || row.id.toLowerCase().includes(term)))
  const total = data.periods[2].tokens
  const period = t('sidebar.timeGroup.last30days')
  return (
    <section className="space-y-2 border-t border-[var(--color-border)] pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[13px] font-semibold">{period}</h3>
        <SegmentedControl<Ranking> appearance="chip" size="sm" label={t('workspace.review.sourceLabel')}
          value={group} onChange={value => {
            setGroup(value)
            setQuery('')
            setLimit(PAGE_SIZE)
          }} items={[
            { value: 'sessions', label: s('costRank') },
            { value: 'projects', label: t('sidebar.projects') },
            { value: 'models', label: t('settings.activity.modelUsage') },
          ]} />
      </div>
      <SearchField size="sm" label={s('searchRanking')} placeholder={s('searchRanking')}
        clearLabel={t('common.clearSearch')} value={query} onChange={value => {
          setQuery(value)
          setLimit(PAGE_SIZE)
        }} />
      {!rows.length && <EmptyState size="sm" title={term ? t('trajectory.search.noResults') : s('unknown')} />}
      <ol className="grid gap-2 @[780px]:grid-cols-2">
        {rows.slice(0, limit).map(row => (
          <Card as="li" key={row.id} padding="sm" className="min-w-0 space-y-2">
            <div className="flex min-w-0 flex-wrap items-center gap-1 break-all">
              <span className="font-medium">{group === 'models' && row.id === 'unknown' ? s('unknown') : row.name}</span>
              {group !== 'models' && row.name !== row.id && (
                <span className="ml-1 font-mono text-[11px] text-[var(--color-text-tertiary)]" title={row.id}>
                  {row.id.slice(0, 8)}
                </span>
              )}
              {group === 'models' && row.tokens !== null && total !== null && total > 0 && (
                <span className="ml-2 text-xs tabular-nums text-[var(--color-text-secondary)]">
                  {formatShare(row.tokens, total, locale)}
                </span>
              )}
              {group === 'sessions' && onOpenSession && available.has(row.id) && (
                <Button size="sm" variant="ghost" className="ml-auto"
                  aria-label={t('tasks.openSession') + ' · ' + row.name} onClick={() => onOpenSession(row.id)}>
                  {t('tasks.openSession')}
                </Button>
              )}
            </div>
            <TotalsLine totals={row} savings={group !== 'models'} />
          </Card>
        ))}
      </ol>
      {limit < rows.length && (
        <Button size="sm" variant="secondary" onClick={() => setLimit(value => value + PAGE_SIZE)}>
          {t('market.loadMore')} · {limit}/{rows.length}
        </Button>
      )}
    </section>
  )
}

export function Dashboard({ owner, revoke, refresh, onOpenSession }: Props) {
  const t = useTranslation()
  const s = useText()
  const load = useCallback((signal: AbortSignal) => insightsApi.stats(owner, signal), [owner])
  const { data, error } = useResource(load, revoke)
  if (error) return <ErrorState title={s(error)} onRetry={refresh} retryLabel={t('common.retry')} />
  if (!data) return <LoadingState label={t('settings.activity.tokenActivity')} />
  const periods = [t('settings.activity.metric.today'), t('sidebar.timeGroup.last7days'), t('sidebar.timeGroup.last30days')]
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--color-text-tertiary)]">
        {s('sampleScope', { count: data.sampled, zone: data.timeZone })}
        {data.incomplete && <Badge tone="warning" wrap>{s('partial')}</Badge>}
        <PricingSource source={data.priceSource} />
      </div>
      {data.sampled === 0 ? <EmptyState size="sm" title={data.incomplete ? s('unknown') : t('settings.activity.emptyTitle')} /> : <>
        <dl className="grid gap-3 @[660px]:grid-cols-3">
          {data.periods.map((totals, index) => {
            const values = totals.breakdown && usageKeys.map(key => totals.breakdown![key])
            const label = number(totals.tokens, s('unknown'))
            return (
              <Card key={index} className="min-w-0 space-y-2">
                <dt className="text-[13px] font-semibold">{periods[index]}</dt>
                <dd className="m-0 space-y-2">
                  {totals.tokens && values && values.reduce((a, b) => a + b) === totals.tokens
                    ? <CompositionRing values={values} total={totals.tokens} caption={formatCompactTokens(totals.tokens)}
                        label={periods[index] + ' · ' + s('tokenParts', { count: label })} />
                    : totals.tokens !== null && <span className="text-[18px] font-semibold tabular-nums">{label}</span>}
                  <TotalsLine totals={totals} />
                </dd>
              </Card>
            )
          })}
        </dl>
        <Card><Charts data={data} /></Card>
        <Rankings data={data} onOpenSession={onOpenSession} />
      </>}
    </div>
  )
}
