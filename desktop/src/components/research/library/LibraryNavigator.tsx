import { useEffect, useState } from 'react'
import {
  Archive, BookCheck, BookOpen, Library as LibraryIcon, ChevronDown, Circle, Folder, Hash, Layers,
  ListFilter, Pause, Star, Tag, type LucideIcon,
} from 'lucide-react'
import { ErrorState } from '@/components/ui/ErrorState'
import { LoadingState } from '@/components/ui/LoadingState'
import { useTranslation, type TranslationKey } from '@/i18n'
import { libraryError, type CatalogFilter, type LibraryApi, type LibraryNavigation } from './libraryApi'
import { statuses } from './CatalogPane'

type Props = {
  api: LibraryApi
  filter: CatalogFilter
  revision: number
  onFilter(next: CatalogFilter): void
}

const icons = {
  unread: Circle, reading: BookOpen, read: BookCheck, paused: Pause,
  folder: Folder, collection: Layers, category: Archive, topic: Hash, tag: Tag,
}

function Shelf({ title, icon: Icon, count, active, depth = 0, onClick }: {
  title: string; icon: LucideIcon; count: number; active: boolean; depth?: number; onClick(): void
}) {
  return (
    <button type="button" title={title} aria-pressed={active} onClick={onClick}
      style={depth ? { paddingInlineStart: 10 + Math.min(depth, 3) * 12 } : undefined}
      className={`flex min-h-8 w-full min-w-0 items-center gap-2 rounded-[var(--radius-md)] px-2.5 py-1 text-left text-[13px] focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] ${active
        ? 'bg-[var(--color-brand-soft)] font-medium text-[var(--color-on-brand-soft)]'
        : 'text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)]'}`}>
      <Icon size={14} strokeWidth={1.75} className="shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate" dir="auto">{depth ? title.split('/').at(-1) || title : title}</span>
      <span className="text-[11px] tabular-nums text-[var(--color-text-secondary)]">{count}</span>
    </button>
  )
}

export function LibraryNavigator({ api, filter, revision, onFilter }: Props) {
  const t = useTranslation()
  const [data, setData] = useState<LibraryNavigation>()
  const [failed, setFailed] = useState<TranslationKey>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setFailed(undefined)
    setData(undefined)
    void api.get<LibraryNavigation>('navigation', signal).then(result => {
      if (!signal.aborted && !api.signal.aborted) setData(result)
    }, error => {
      if (!signal.aborted && !api.signal.aborted) setFailed(libraryError(error))
    })
    return () => controller.abort()
  }, [api, revision, attempt])

  if (failed) return <ErrorState title={t(failed)} size="sm" onRetry={() => setAttempt(n => n + 1)} retryLabel={t('common.retry')} />
  if (!data) return <LoadingState label={t('common.loading')} />
  const root = !Object.entries(filter).some(([key, value]) => !['offset', 'limit', 'fullText'].includes(key) && !!value)
  const update = (change: CatalogFilter) => onFilter({ ...filter, ...change, offset: 0 })
  return (
    <nav aria-label={t('research.library.navigator')} className="min-w-0">
      <Shelf icon={LibraryIcon} title={t('research.library.allPapers')} count={data.total} active={root}
        onClick={() => onFilter({})} />
      <Shelf icon={Star} title={t('research.library.favorite')} count={data.counts.favorite} active={!!filter.favorite}
        onClick={() => update({ favorite: filter.favorite ? undefined : true })} />
      <h2 className="mb-1 mt-4 px-2.5 text-xs font-medium leading-5 text-[var(--color-text-secondary)]">{t('research.library.status')}</h2>
      {statuses.map(status => <Shelf key={status} icon={icons[status]} title={t(`research.library.${status}`)}
        count={data.counts[status]} active={filter.status === status}
        onClick={() => update({ status: filter.status === status ? undefined : status })} />)}
      {data.groups.map(({ field, items }) => items.length > 0 && (
        <details key={field} open={!!filter[field] || items.length <= 8 || field === 'folder'} className="group mt-3 min-w-0">
          <summary className="mb-1 flex cursor-pointer list-none items-center gap-1 rounded-[var(--radius-sm)] py-1 pl-1 pr-2 text-xs font-medium text-[var(--color-text-secondary)] focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] [&::-webkit-details-marker]:hidden">
            <ChevronDown size={13} strokeWidth={1.75} aria-hidden="true" className="-rotate-90 group-open:rotate-0" />
            {t(`research.library.${field}`)}
          </summary>
          {items.map(({ name, count }) => {
            const picked = field === 'folder' ? filter.folder === name : filter[field]?.toLowerCase() === name.toLowerCase()
            return <Shelf key={name} icon={icons[field]} title={name} count={count} active={picked}
              depth={field === 'folder' ? name.split('/').length - 1 : 0}
              onClick={() => update({ [field]: picked ? undefined : name })} />
          })}
        </details>
      ))}
      {data.incomplete && <p role="status" className="mt-3 flex gap-2 px-2 text-xs leading-5 text-[var(--color-text-secondary)]">
        <ListFilter size={14} strokeWidth={1.75} className="mt-0.5 shrink-0" aria-hidden="true" />
        {t('research.library.navigationLimited', { count: data.scanned })}
      </p>}
    </nav>
  )
}
