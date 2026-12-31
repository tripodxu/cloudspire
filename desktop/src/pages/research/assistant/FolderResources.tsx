import { Badge } from '@/components/ui/Badge'
import { useTranslation } from '@/i18n'
import { formatBytes } from '@/lib/formatBytes'
import type { FolderDiscovery, FolderResource } from './folderDiscovery'
import type { FolderReading } from './folderReading'

type ResourceProps = Pick<FolderDiscovery, 'coverage' | 'resources' | 'more'> & { reading?: FolderReading }
type Excerpt = FolderReading['items'][number]

function ResourceRow({ item, excerpt }: { item: FolderResource, excerpt?: Excerpt }) {
  const t = useTranslation()
  const label = (
    <div className="flex min-w-0 items-start gap-2">
      <Badge size="sm">{t(`research.assistant.resource.${item.kind}`)}</Badge>
      <div className="min-w-0 flex-1">
        {item.title && <p className="font-medium" dir="auto">{item.title}</p>}
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <bdi className={item.title ? 'text-xs text-[var(--color-text-secondary)]' : 'font-medium'}>{item.name}</bdi>
          {excerpt && <span className="text-xs tabular-nums text-[var(--color-text-secondary)]">
            {t('research.assistant.resourceLine', { line: excerpt.line })}
          </span>}
          {excerpt?.truncated && <Badge size="sm" variant="outline">{t('research.assistant.resourcePreviewLimit')}</Badge>}
        </div>
        {item.fallback && (
          <p className="text-xs text-[var(--color-text-secondary)]">{t('research.assistant.resourceFallback')}</p>
        )}
        {!!item.matched.length && (
          <p className="text-xs text-[var(--color-text-secondary)]">
            {t('research.assistant.resourceMatches', { terms: item.matched.join(' · ') })}
          </p>
        )}
      </div>
      <span className="shrink-0 text-xs tabular-nums text-[var(--color-text-secondary)]">{formatBytes(item.size)}</span>
    </div>
  )
  return (
    <li className="min-w-0 py-2">
      {excerpt ? <figure className="space-y-1.5">
        <figcaption>{label}</figcaption>
        <blockquote dir="auto" className="select-text whitespace-pre-wrap border-s-2 border-[var(--color-border-strong)] ps-3 [overflow-wrap:anywhere]">
          {item.kind === 'code' ? <code className="text-xs">{excerpt.text}</code> : excerpt.text}
        </blockquote>
      </figure> : label}
    </li>
  )
}

export function FolderResources({ coverage, resources, more, reading }: ResourceProps) {
  const t = useTranslation()
  const { directories, scanned, skipped, candidates, truncated } = coverage
  // Keep the listing as the source of relative labels. A reading is bound
  // to a selected file, never to a basename shared across directories.
  const excerpts = new Map(reading?.items.map(item => [item.name, item]))
  const located = resources.filter(item => excerpts.has(item.name))
  const remaining = resources.filter(item => !excerpts.has(item.name))
  const rows = [...located, ...remaining].map(item =>
    <ResourceRow key={item.name} item={item} excerpt={excerpts.get(item.name)} />)
  // Do not place a metadata-only result under the last visible excerpt.
  const limit = Math.min(4, located.length || rows.length)
  return (
    <section className="min-w-0 space-y-1">
      <div className="space-y-1 text-xs leading-5 text-[var(--color-text-secondary)]">
        <p>{t('research.assistant.resourceCounts', { directories, scanned, skipped })}</p>
        <p>{rows.length ? t('research.assistant.resourceScope', { shown: rows.length, candidates })
          : t(candidates ? 'research.assistant.resourceNoMatch' : 'research.assistant.resourceEmpty')}</p>
        {truncated && <p>{t('research.assistant.resourceLimit')}</p>}
        {more && resources.some(item => item.kind === 'table' || item.kind === 'dataset') &&
          <p>{t('research.assistant.resourceDataLimit')}</p>}
        {reading?.unmatched && !!rows.length && <p>{t('research.assistant.resourceUnmatched')}</p>}
        {!!reading?.missed && <p>{t('research.assistant.resourceMissed', { count: reading.missed })}</p>}
        {!!reading?.unavailable && <p>{t('research.assistant.resourceUnavailable', { count: reading.unavailable })}</p>}
      </div>
      {!!located.length && <div className="flex flex-wrap items-baseline gap-x-2 pt-1">
        <h3 className="font-semibold">{t('research.assistant.resourceExcerpts', { count: located.length })}</h3>
        <p className="text-xs text-[var(--color-text-secondary)]">{t('research.assistant.resourceExcerptHint')}</p>
      </div>}
      {!!rows.length && <ul className="divide-y divide-[var(--color-border-separator)]">{rows.slice(0, limit)}</ul>}
      {rows.length > limit && <details>
        <summary className="w-fit cursor-pointer rounded-[var(--radius-sm)] px-1 py-1 text-xs text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]">
          {rows.length - limit === 1 ? t('research.assistant.resourceOneMore')
            : t('research.assistant.resourceExpand', { count: rows.length - limit })}
        </summary>
        <ul className="divide-y divide-[var(--color-border-separator)]">{rows.slice(limit)}</ul>
      </details>}
    </section>
  )
}
