import { useState } from 'react'
import { CircleDot, ExternalLink, FileCode2, GitCommitHorizontal, GitCompare, GitPullRequest, Package, Tag } from 'lucide-react'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { EmptyState } from '@/components/ui/EmptyState'
import { ErrorState } from '@/components/ui/ErrorState'
import { LoadingState } from '@/components/ui/LoadingState'
import { Modal } from '@/components/ui/Modal'
import { SearchField } from '@/components/ui/SearchField'
import { SelectField } from '@/components/ui/SelectField'
import { useTranslation } from '@/i18n'
import { getDesktopHost } from '@/lib/desktopHost'
import { useSettingsStore } from '@/stores/settingsStore'
import type { EventKind, EventSummary, Feed, GitHubClient, Subscription } from '@/pages/research/github/client'
import { useRequest } from '@/pages/research/github/useRequest'

const icons = {
  release: Package, tag: Tag, commit: GitCommitHorizontal, issue: CircleDot,
  pr: GitPullRequest, file: FileCode2, repository: Package, comparison: GitCompare,
}
const kinds = Object.keys(icons) as EventKind[]

export type PanelProps = { client: GitHubClient; sub: Subscription }

export function useClock() {
  const locale = useSettingsStore(s => s.locale)
  const lang = { jp: 'ja', kr: 'ko', zh: 'zh-CN', 'zh-TW': 'zh-TW', en: 'en' }[locale]
  const clock = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' })
  return (time: number) => clock.format(time)
}

export function Partial() {
  const t = useTranslation()
  return <p className="my-2 text-xs leading-5 text-[var(--color-text-secondary)]" role="status">{t('research.github.partial')}</p>
}

export function Pager({ prev, next }: { prev?: () => void; next?: () => void }) {
  const t = useTranslation()
  if (!prev && !next) return null
  return (
    <div className="flex justify-end gap-2 py-3">
      <Button size="sm" variant="secondary" disabled={!prev} onClick={prev}>{t('research.github.prev')}</Button>
      <Button size="sm" variant="secondary" disabled={!next} onClick={next}>{t('research.github.next')}</Button>
    </div>
  )
}

export function Evidence({ client, event }: { client: GitHubClient; event: EventSummary }) {
  const t = useTranslation()
  const clock = useClock()
  const [status, set] = useState<'idle' | 'busy' | 'verified' | 'error'>('idle')
  async function verify(open: boolean) {
    set('busy')
    try {
      if (!await client.verify(event) || client.closed) return set('error')
      if (open) await getDesktopHost().shell.open(event.url)
      set(open ? 'idle' : 'verified')
    } catch { set('error') }
  }
  if (event.labels.includes('unlisted')) return null
  return <>
    <Button variant="link" size="xs" loading={status === 'busy'} onClick={() => void verify(false)}>
      {t('research.github.source')}
    </Button>
    {(status === 'verified' || status === 'error') && (
      <Modal open onClose={() => set('idle')} title={t('research.github.source')} typography="interface">
        {status === 'error' ? <ErrorState title={t('research.github.unavailable')} /> : (
          <div className="flex min-w-0 flex-col gap-3 text-sm">
            <Badge tone="success" className="self-start">{t('research.github.verified')}</Badge>
            <div className="break-all font-medium">{event.title}</div>
            <blockquote dir="auto" className="max-h-56 overflow-auto whitespace-pre-wrap break-words border-l-2 border-[var(--color-border-strong)] pl-3 leading-6">{event.quote}</blockquote>
            <div className="break-all text-xs leading-5 text-[var(--color-text-secondary)]">
              <div>{t('research.github.seen', { time: clock(event.seen) })}</div>
              {event.restoredAfter && <div>{t('research.github.reobserved')}</div>}
              <div>{t('research.github.revision')} <code>{event.revision}</code></div>
              <div>{event.url}</div>
            </div>
            <Button className="self-end" variant="secondary" icon={<ExternalLink size={14} strokeWidth={1.75} />} onClick={() => void verify(true)}>
              {t('research.github.original')}
            </Button>
          </div>
        )}
      </Modal>
    )}
  </>
}

export function EventList({ client, value }: { client: GitHubClient; value: Feed }) {
  const t = useTranslation()
  const clock = useClock()
  return <>
    {value.incomplete && <Partial />}
    {!value.events.length && (
      <EmptyState variant="plain" title={t('research.github.noEvents')} description={t('research.github.noEventsHint')} />
    )}
    <ol className="divide-y divide-[var(--color-border)]">
      {value.events.map(event => {
        const Icon = icons[event.kind]
        const missing = event.labels.includes('unlisted')
        return (
          <li key={event.id} className="flex min-w-0 items-start gap-3 py-4">
            <div className="mt-0.5 shrink-0 rounded-[var(--radius-md)] bg-[var(--color-surface-container)] p-2 text-[var(--color-text-secondary)]">
              <Icon size={16} strokeWidth={1.75} aria-hidden="true" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--color-text-secondary)]">
                <span className="break-all">{event.repo}</span>
                <span>{t(`research.github.kind.${event.kind}`)}</span>
                <time className="ml-auto tabular-nums" dateTime={new Date(event.at).toISOString()}>{clock(event.at)}</time>
              </div>
              <h3 dir="auto" className="mt-1 break-words text-sm font-semibold leading-5">{event.title}</h3>
              {!missing && event.quote !== event.title && (
                <p dir="auto" className="mt-1 line-clamp-3 whitespace-pre-wrap break-words text-[13px] leading-5 text-[var(--color-text-secondary)]">{event.quote}</p>
              )}
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                {event.sha && <Badge mono variant="outline" title={event.sha}>{event.sha.slice(0, 9)}</Badge>}
                {event.labels.map(label => (
                  <Badge key={label} tone={['security', 'breaking', 'unlisted', 'diverged', 'truncated'].includes(label) ? 'warning' : 'neutral'}>
                    {t(`research.github.label.${label}`)}
                  </Badge>
                ))}
                <div className="ml-auto"><Evidence client={client} event={event} /></div>
              </div>
            </div>
          </li>
        )
      })}
    </ol>
  </>
}

type SearchResult = { status: 'ok'; events: EventSummary[]; page: { nextCursor?: string; incomplete: boolean } } | { status: 'unavailable' | 'cancelled' }
export function Activity({ client, sub }: PanelProps) {
  const t = useTranslation()
  const [text, setText] = useState('')
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState<EventKind | 'all'>('all')
  const [offset, setOffset] = useState(0)
  const [cursors, setCursors] = useState<string[]>([])
  const cursor = cursors[cursors.length - 1]
  const subscriptionId = sub.id
  const limit = 20
  const result = useRequest<Feed | SearchResult>(client, subscriptionId + sub.generation, query ? 'search' : 'events',
    query ? { query, sourceIds: [subscriptionId], cursor, limit } : { subscriptionId, offset, limit, kind: kind === 'all' ? undefined : kind })
  const value = result.value
  function search(q: string) { setOffset(0); setQuery(q.trim()); setCursors([]) }
  return <>
    <form className="flex flex-wrap items-center gap-2 pb-3" onSubmit={e => { e.preventDefault(); search(text) }}>
      <div className="min-w-36 flex-1">
        <SearchField label={t('research.github.search')} clearLabel={t('research.github.clear')} placeholder={t('research.github.search')}
          maxLength={256} value={text} onChange={next => { setText(next); if (!next) search('') }} />
      </div>
      {!query && <SelectField<EventKind | 'all'> size="md" labelHidden label={t('research.github.eventKind')} value={kind}
        options={[{ value: 'all', label: t('research.github.all') }, ...kinds.map(k => ({ value: k, label: t(`research.github.kind.${k}`) }))]}
        onChange={next => { setKind(next); setOffset(0) }} />}
      <Button type="submit" size="base" variant="secondary">{t('research.github.go')}</Button>
    </form>
    {result.error ? <ErrorState title={t(result.error)} /> : !value ? <LoadingState label={t('research.github.loading')} />
      : 'status' in value ? value.status !== 'ok' ? <ErrorState title={t('research.github.unavailable')} /> : <>
        <EventList client={client} value={{ events: value.events, incomplete: value.page.incomplete, more: !!value.page.nextCursor }} />
        <Pager prev={cursor ? () => setCursors(cursors.slice(0, -1)) : undefined}
          next={value.page.nextCursor ? () => setCursors([...cursors, value.page.nextCursor!]) : undefined} />
      </> : <>
        <EventList client={client} value={value} />
        <Pager prev={offset ? () => setOffset(offset - limit) : undefined} next={value.more ? () => setOffset(offset + limit) : undefined} />
      </>}
  </>
}
