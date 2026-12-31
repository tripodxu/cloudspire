import { useEffect, useRef, useState } from 'react'
import { Copy, ExternalLink, GitBranch, GitCommitHorizontal, GitMerge } from 'lucide-react'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { CopyButton } from '@/components/ui/CopyButton'
import { EmptyState } from '@/components/ui/EmptyState'
import { ErrorState } from '@/components/ui/ErrorState'
import { LoadingState } from '@/components/ui/LoadingState'
import { Modal } from '@/components/ui/Modal'
import { SearchField } from '@/components/ui/SearchField'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { SelectField } from '@/components/ui/SelectField'
import { useTranslation } from '@/i18n'
import { getDesktopHost } from '@/lib/desktopHost'
import { Pager, Partial, useClock, type PanelProps } from '@/pages/research/github/Activity'
import type { CommitHistory as History, HistoryCommit, Subscription } from '@/pages/research/github/client'
import { commitGraph, type CommitRow } from '@/pages/research/github/commitGraph'
import { useRequest } from '@/pages/research/github/useRequest'

const muted = 'text-xs leading-5 text-[var(--color-text-secondary)]'
const icon = { size: 14, strokeWidth: 1.75, 'aria-hidden': true } as const
const colors = ['var(--color-brand)', 'var(--color-success)', 'var(--color-warning)', 'var(--color-text-secondary)']
const tint = (index: number) => colors[index % colors.length]

export function tracksCommits(sub: Subscription) {
  return ['repository', 'branch', 'project', 'file', 'directory'].includes(sub.target.kind)
}

function Track({ row, width }: { row: CommitRow; width: number }) {
  const step = Math.max(11, Math.min(18, Math.floor(100 / width)))
  const x = (lane: number) => 12 + lane * step
  const size = x(width - 1) + 12
  const point = x(row.lane)
  const merge = (row.commit.parents?.length ?? 0) > 1
  const color = tint(row.color)
  return (
    <svg aria-hidden="true" className="h-full shrink-0" width={size} viewBox={`0 0 ${size} 56`} preserveAspectRatio="none">
      <g fill="none" strokeWidth={1.75}>
        {row.through.map(({ from, to, color }) => (
          <path key={from} stroke={tint(color)} d={`M${x(from)} 0 V28 C${x(from)} 42 ${x(to)} 42 ${x(to)} 56`} />
        ))}
        {row.incoming && <path stroke={color} d={`M${point} 0 V28`} />}
        {row.parents.map(({ to, color }) => (
          <path key={to} stroke={tint(color)} d={`M${point} 28 C${point} 42 ${x(to)} 42 ${x(to)} 56`} />
        ))}
        {row.outside > 0 && <path stroke={color} strokeDasharray="3 3"
          d={`M${point} 28 l${row.parents.length ? 8 : 0} 19`} />}
      </g>
      <circle cx={point} cy={28} r={merge ? 5 : 4} fill={merge || !row.commit.parents ? 'var(--color-surface)' : color}
        stroke={color} strokeWidth={merge ? 2.5 : 1.75} strokeDasharray={row.commit.parents ? undefined : '2 2'} />
      {merge && <circle cx={point} cy={28} r={1.75} fill={color} />}
    </svg>
  )
}

function CopySha({ sha, full = false }: { sha: string; full?: boolean }) {
  const t = useTranslation()
  return (
    <CopyButton text={sha} label={t('research.github.copyCommit', { sha: sha.slice(0, 8) })} copiedLabel={t('common.copied')}
      displayLabel={<><span className="min-w-0 break-all">{full ? sha : sha.slice(0, 8)}</span><Copy {...icon} className="hidden shrink-0 @[400px]:inline" /></>}
      className="flex min-h-7 max-w-full shrink-0 items-center gap-1.5 rounded-[var(--radius-sm)] px-1.5 font-mono text-xs text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-container-high)] focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]" />
  )
}

function Details({ client, sub, commit, rows, select, close }: PanelProps & {
  commit: HistoryCommit; rows: HistoryCommit[]; select(value: HistoryCommit): void; close(): void
}) {
  const t = useTranslation()
  const clock = useClock()
  const [status, setStatus] = useState<'idle' | 'opening' | 'failed'>('idle')
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  async function original() {
    setStatus('opening')
    try {
      const url = await client.commitUrl(sub, commit)
      if (!mounted.current || client.closed) return
      await getDesktopHost().shell.open(url)
      setStatus('idle')
    } catch { setStatus('failed') }
  }
  return (
    <Modal open title={t('research.github.commitDetails')} onClose={close} width={560} typography="interface">
      <div className="@container flex min-w-0 flex-col items-start gap-3">
        <div className={`flex max-w-full flex-wrap items-center gap-x-2 ${muted}`}>
          <span className="break-all">{commit.repo}</span>
          <span className="break-all">{commit.login ? '@' + commit.login : t('research.github.commitAuthor')}</span>
          <time dateTime={new Date(commit.at).toISOString()}>{clock(commit.at)}</time>
        </div>
        <p dir="auto" className="max-h-60 w-full overflow-auto whitespace-pre-wrap break-words text-sm leading-6">{commit.message}</p>
        {commit.truncated && <Badge tone="warning">{t('research.github.label.truncated')}</Badge>}
        <div className="flex w-full flex-wrap items-center gap-x-1 rounded-[var(--radius-md)] bg-[var(--color-surface-container)] p-2">
          <GitCommitHorizontal {...icon} /><div className="min-w-0"><CopySha sha={commit.sha} full /></div>
        </div>
        <div className={`flex max-w-full flex-wrap items-center gap-2 ${muted}`}>
          <span>{t('research.github.parentCommits')}</span>
          {!commit.parents ? <span>{t('research.github.noParents')}</span> : !commit.parents.length
            ? <span>{t('research.github.rootCommit')}</span> : commit.parents.map(sha => {
              const parent = rows.find(row => row.sha === sha)
              return parent
                ? <Button key={sha} size="xs" variant="secondary" title={parent.title}
                    onClick={() => select(parent)}>{sha.slice(0, 8)}</Button>
                : <CopySha key={sha} sha={sha} />
            })}
        </div>
        {status === 'failed' && <p role="alert" className="text-sm text-[var(--color-error)]">{t('research.github.unavailable')}</p>}
        <Button className="self-end" variant="secondary" icon={<ExternalLink {...icon} />}
          loading={status === 'opening'} onClick={() => void original()}>{t('research.github.original')}</Button>
      </div>
    </Modal>
  )
}

function GraphPage({ client, sub, online }: PanelProps & { online: boolean }) {
  const t = useTranslation()
  const clock = useClock()
  const [{ page, head }, turn] = useState<{ page: number; head?: string }>({ page: 1 })
  const [query, filter] = useState('')
  const [selected, select] = useState<HistoryCommit>()
  const [refresh, reload] = useState(0)
  const { value, error, retryAt } = useRequest<History>(client, String(refresh), 'history', {
    subscriptionId: sub.id, generation: sub.generation, online, page, head,
  })
  if (error) return <ErrorState title={t(error)}
    detail={retryAt ? t('research.github.retryAt', { time: clock(retryAt) }) : undefined}
    onRetry={retryAt ? undefined : () => { turn({ page: 1 }); reload(n => n + 1) }}
    retryLabel={t(page === 1 ? 'research.github.retry' : 'research.github.graphStart')} />
  if (!value) return <LoadingState label={t(online ? 'research.github.graphLoading' : 'research.github.loading')} />
  const needle = query.trim().toLowerCase()
  const graph = commitGraph(value.commits.filter(row => !needle ||
    [row.sha, row.message, row.login && '@' + row.login].some(part => part?.toLowerCase().includes(needle))))
  if (!graph) return <ErrorState title={t('research.github.graphInvalid')} />
  function browse(next: number) {
    filter('')
    select(undefined)
    turn({ page: next, head: next > 1 ? value?.head : undefined })
  }
  return <>
    <div className="flex flex-wrap items-center gap-2">
      <SearchField label={t('research.github.graphSearch')} clearLabel={t('research.github.clear')}
        placeholder={t('research.github.graphSearch')} containerClassName="min-w-36 flex-1"
        value={query} onChange={filter} maxLength={256} />
      <span role="status" className={muted}>{t('research.github.graphCount', { page, count: graph.rows.length })}</span>
    </div>
    {value.incomplete && <Partial />}
    {!graph.rows.length ? <EmptyState variant="plain" icon={<GitCommitHorizontal size={20} strokeWidth={1.75} />}
      title={t(needle || online ? 'research.github.graphNoMatch' : 'research.github.graphEmpty')}
      description={needle ? undefined : t('research.github.noEventsHint')} />
      : <div className="scrollbar-autohide overflow-x-auto rounded-[var(--radius-lg)] border border-[var(--color-border)]">
        <ol aria-label={t('research.github.history')} style={{ minWidth: graph.width * 11 + 172 }}>
          {graph.rows.map(row => {
            const item = row.commit
            return <li key={item.sha} className="flex h-14 items-center gap-1 pl-1 pr-2 hover:bg-[var(--color-surface-hover)]">
              <button type="button" onClick={() => select(item)}
                className="flex h-full min-w-0 flex-1 items-center gap-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-border-focus)]">
                <Track row={row} width={graph.width} />
                <span className="min-w-0 flex-1 border-b border-[var(--color-border)] py-1.5">
                  <span className="flex min-w-0 items-center gap-2">
                    {(item.parents?.length ?? 0) > 1 && <span className="sr-only @[360px]:not-sr-only">
                      <Badge icon={<GitMerge {...icon} />} size="sm">{t('research.github.mergeCommit')}</Badge>
                    </span>}
                    <span dir="auto" className="min-w-0 truncate text-[13px] font-medium leading-5" title={item.title}>{item.title}</span>
                  </span>
                  <span className={`mt-0.5 flex min-w-0 items-center gap-2 ${muted}`}>
                    <span className="min-w-0 truncate">{item.login ? '@' + item.login : t('research.github.commitAuthor')}</span>
                    <time className="hidden shrink-0 tabular-nums @[360px]:block" dateTime={new Date(item.at).toISOString()}>{clock(item.at)}</time>
                  </span>
                </span>
              </button>
              <CopySha sha={item.sha} />
            </li>
          })}
        </ol>
      </div>}
    {graph.rows.some(row => row.outside) && <p className={muted}>{t('research.github.graphCut')}</p>}
    {graph.rows.some(row => !row.commit.parents) && <p className={muted}>{t('research.github.graphUnknown')}</p>}
    <Pager prev={page > 1 ? () => browse(page - 1) : undefined} next={value.more && page < 2501 ? () => browse(page + 1) : undefined} />
    {selected && <Details key={selected.sha} client={client} sub={sub} commit={selected} rows={value.commits}
      select={select} close={() => select(undefined)} />}
  </>
}

export function CommitHistory({ client, sub, subscriptions, connected, choose }: PanelProps & {
  subscriptions: Subscription[]; connected: boolean; choose(id: string): void
}) {
  const t = useTranslation()
  const [source, setSource] = useState<'local' | 'remote'>('local')
  const online = connected && !!sub.repoId && source === 'remote'
  const scope = (item: Subscription) => {
    const branch = t('research.github.defaultBranch')
    if (item.target.kind === 'branch') return item.target.detail!
    if (item.target.kind === 'file' || item.target.kind === 'directory') return t('research.github.graphScope', { branch, path: item.target.detail! })
    return branch
  }
  const choices = [sub]
  if (sub.repoId && !['file', 'directory'].includes(sub.target.kind)) {
    for (const item of subscriptions) {
      if (item.id !== sub.id && item.active && !item.frozen && item.repoId === sub.repoId &&
        (item.target.kind === 'branch' || item.target.kind === 'repository' && sub.target.kind === 'branch')) choices.push(item)
    }
  }
  return (
    <section className="@container flex min-w-0 flex-col gap-3" aria-label={t('research.github.history')}>
      <div className="flex flex-wrap items-center gap-2">
        <GitBranch {...icon} />
        {choices.length > 1
          ? <SelectField size="sm" label={t('research.github.graphBranch')} labelHidden value={sub.id} onChange={choose}
              containerClassName="max-w-full" options={choices.map(item => ({ value: item.id, label: scope(item) }))} />
          : <span className="min-w-0 truncate text-[13px] font-medium" title={scope(sub)}>{scope(sub)}</span>}
        {sub.head && <Badge mono title={sub.head}>{sub.head.slice(0, 8)}</Badge>}
        {connected && sub.repoId
          ? <SegmentedControl<'local' | 'remote'> label={t('research.github.graphSources')} size="sm"
              className="ml-auto" onChange={setSource} value={source} items={[
                { value: 'local', label: t('research.github.graphLocal') },
                { value: 'remote', label: t('research.github.graphRemote'), title: t('research.github.graphRemoteHint') },
              ]} />
          : <Badge variant="outline" className="ml-auto">{t('research.github.graphLocal')}</Badge>}
      </div>
      <GraphPage key={JSON.stringify([sub.id, sub.generation, online])} client={client} sub={sub} online={online} />
    </section>
  )
}
