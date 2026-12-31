import { useEffect, useId, useRef, useState } from 'react'
import { ArrowRight, BookMarked, ChevronLeft, ChevronRight, FileText, ListFilter, NotebookPen, Star, X } from 'lucide-react'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Checkbox } from '@/components/ui/Checkbox'
import { EmptyState } from '@/components/ui/EmptyState'
import { IconButton } from '@/components/ui/IconButton'
import { Input } from '@/components/ui/Input'
import { LoadingState } from '@/components/ui/LoadingState'
import { Modal } from '@/components/ui/Modal'
import { SearchField } from '@/components/ui/SearchField'
import { SelectField } from '@/components/ui/SelectField'
import { useTranslation } from '@/i18n'
import { pickOf, titleOf, type Catalog, type CatalogFilter, type SourceSelection } from './libraryApi'

type Props = {
  catalog?: Catalog
  filter: CatalogFilter
  currentId?: string
  picks: SourceSelection[]
  busy: boolean
  onChange(next: SourceSelection[]): Promise<boolean>
  onFilter(value: CatalogFilter): void
  onFind?(value: CatalogFilter): void
  onOpen(id: string): void
  onImport(): void
}

// An empty filtered page must offer a reset, even when the server reports zero total records.
export function isLibraryEmpty({ catalog, filter, picks, currentId }: Pick<Props, 'catalog' | 'filter' | 'picks' | 'currentId'>) {
  return !currentId && !picks.length && catalog?.total === 0 && !catalog.records.length && !catalog.incomplete &&
    !Object.entries(filter).some(([key, value]) => key !== 'limit' && !!value)
}

export const statuses = ['unread', 'reading', 'read', 'paused'] as const
const textFields = ['folder', 'collection', 'category', 'tag', 'topic', 'author', 'journal', 'conference', 'keyword'] as const

export function CatalogPane({ catalog, filter, currentId, picks, busy, onChange, onFilter, onFind, onOpen, onImport }: Props) {
  const t = useTranslation()
  const [draft, setDraft] = useState<CatalogFilter>()
  const [text, setText] = useState(filter.query ?? '')
  const search = useRef<HTMLInputElement>(null)
  const results = useRef<HTMLUListElement>(null)
  const searchId = useId()
  const hint = t(filter.fullText ? 'research.library.searchText' : 'research.library.searchMeta')
  useEffect(() => { setText(filter.query ?? '') }, [filter.query])
  useEffect(() => {
    function focusSearch(event: KeyboardEvent) {
      const field = search.current
      if (!field || event.defaultPrevented || event.key !== '/' || event.isComposing || event.keyCode === 229 || event.repeat ||
          event.ctrlKey || event.altKey || event.metaKey || event.shiftKey ||
          field.closest('[hidden],[inert],[aria-hidden="true"]') || document.querySelector('[role="dialog"]')) return
      const target = event.target
      if (target instanceof HTMLElement && target !== document.body &&
          (target.closest('input,textarea,select,[contenteditable],[role="textbox"]') ||
            !field.closest('[data-library-workspace]')?.contains(target))) return
      event.preventDefault()
      field.focus()
      field.select()
    }
    document.addEventListener('keydown', focusSearch)
    return () => document.removeEventListener('keydown', focusSearch)
  }, [])
  const applied = [
    ...textFields.map(field => ({ field, value: filter[field] && t(`research.library.${field}`) + ' · ' + filter[field] })),
    { field: 'status', value: filter.status && t(`research.library.${filter.status}`) },
    { field: 'favorite', value: filter.favorite && t('research.library.favorite') },
    { field: 'year', value: filter.year && String(filter.year) },
    ...(['rating', 'importance'] as const).map(field => ({
      field, value: filter[field] !== undefined && t(`research.library.min.${field}`) + ' · ' + filter[field],
    })),
  ].filter(item => item.value)
  const count = applied.length
  const noMatches = !isLibraryEmpty({ catalog, filter, picks, currentId })
  const offset = filter.offset ?? 0
  const prev = catalog?.previous ?? Math.max(0, offset - (filter.limit ?? 50))
  const update = (changes: CatalogFilter) => onFilter({ ...filter, query: text.trim() || undefined, offset: 0, ...changes })

  function apply(value: CatalogFilter) {
    const next = { ...value }
    for (const key of textFields) {
      if (key in next) next[key] = next[key]?.trim() || undefined
    }
    update({ ...next, query: text.trim() || undefined, offset: 0 })
    setDraft(undefined)
  }

  return (
    <>
      <div className="flex min-w-0 shrink-0 flex-col gap-2 border-b border-[var(--color-border)] px-3 py-3">
        <form role="search" aria-description={t('research.library.searchKeys')} className="flex items-center gap-1.5"
          onSubmit={event => { event.preventDefault(); update({}) }}>
          <SearchField id={searchId} ref={search} value={text} onChange={setText} label={t('research.library.search')} maxLength={512}
            aria-keyshortcuts="/" trailing={
              <label htmlFor={searchId} title={t('research.library.searchKeys')} className="pointer-events-auto cursor-text">
                <kbd aria-hidden="true" className="font-mono text-xs">/</kbd>
              </label>
            }
            onNavigate={direction => {
              const rows = results.current?.querySelectorAll<HTMLButtonElement>('li > button')
              if (rows && text.trim() === (filter.query ?? '')) rows[direction === 'down' ? 0 : rows.length - 1]?.focus()
            }}
            onKeyDown={event => {
              const query = text.trim()
              if (event.key !== 'Enter' || event.nativeEvent.isComposing || !query) return
              event.preventDefault()
              if (event.repeat) return
              const first = catalog?.records[0]
              if (query === filter.query && first) onOpen(first.id)
              else (onFind ?? onFilter)({ ...filter, query, offset: 0 })
            }}
            size="md" containerClassName="min-w-0 flex-1" clearLabel={t('common.clearSearch')}
            onClear={() => { setText(''); update({ query: undefined }) }}
            placeholder={hint} title={hint} />
          <IconButton type="submit" size="md" label={t('research.library.search')} icon={<ArrowRight size={15} strokeWidth={1.75} />} bordered />
          <IconButton size="md" pressed={count > 0} label={t('research.library.filters')} icon={<ListFilter size={16} strokeWidth={1.75} />}
            onClick={() => setDraft({ ...filter })} />
        </form>
        <div className="flex items-center justify-between gap-2 text-xs text-[var(--color-text-secondary)]">
          <Checkbox checked={!!filter.fullText} onChange={e => update({ fullText: e.target.checked })}
            size="sm" label={t('research.library.fullText')} />
          {(count || filter.query) && catalog?.records.length ? (
            <Button variant="link" size="xs" onClick={() => { setText(''); onFilter({}) }}>
              {t('research.library.reset')}
            </Button>
          ) : catalog && <span className="tabular-nums">{t('research.library.total', { count: catalog.total })}</span>}
        </div>
        {count > 0 && <div className="scrollbar-autohide flex min-w-0 gap-1.5 overflow-x-auto pb-0.5">
          {applied.map(({ field, value }) => <Button key={field} size="xs" variant="tonal" title={String(value)}
            aria-label={t('research.library.removeFilter', { value: String(value) })} icon={<X size={12} strokeWidth={1.75} />} iconPosition="end"
            onClick={() => onFilter({ ...filter, [field]: undefined, offset: 0 })}>
            <span className="max-w-[140px] truncate">{value}</span>
          </Button>)}
        </div>}
        {catalog && ((!catalog.indexed && filter.fullText && filter.query) || catalog.incomplete) && (
          <p role="status" className="text-xs text-[var(--color-text-secondary)]">
            {!catalog.indexed && filter.fullText && filter.query && t('research.library.noIndex')} {catalog.incomplete && t('research.library.incomplete')}
          </p>
        )}
      </div>
      <div className="scrollbar-autohide min-h-0 flex-1 overflow-y-auto" key={JSON.stringify(filter)}>
        {!catalog ? <LoadingState label={t('common.loading')} />
          : !catalog.records.length ? (
            <EmptyState variant="plain" headingLevel={2} icon={<BookMarked size={20} strokeWidth={1.75} />}
              title={t(noMatches ? 'research.library.noResults' : 'research.library.empty')}
              description={t(noMatches ? 'research.library.noResultsHint' : 'research.library.emptyHint')}
              action={{ label: t(noMatches ? 'research.library.reset' : 'research.library.import'),
                onClick: () => noMatches ? (setText(''), onFilter({})) : onImport() }} />
          ) : (
            <ul ref={results} className="space-y-0.5 p-1.5">
              {catalog.records.map((paper, index) => {
                const name = titleOf(paper) || t('research.library.untitled')
                const files = paper.attachments.filter(a => !a.revoked)
                const picked = picks.some(p => p.id === paper.id && p.revision === paper.revision &&
                  (p.sourceId === p.id || files.some(file => file.sourceId === p.sourceId && file.revision === p.sourceRevision)))
                const { citation: c, labels, match } = paper
                const hit = filter.fullText && filter.query && match
                  ? files.find(file => file.sourceId === match.sourceId && file.revision === match.revision)
                  : undefined
                const active = paper.id === currentId
                const toggle = () => void onChange(picked ? picks.filter(p => p.id !== paper.id)
                  : [...picks.filter(p => p.id !== paper.id), pickOf(paper, files.length === 1 ? files[0] : undefined)])
                const byline = [c.year, c.authors?.join('、'), c.journal || c.conference || (c.title ? c.doi || c.arxiv : '')]
                  .filter(Boolean).join(' · ')
                return (
                  <li key={paper.id} className={`flex items-start gap-0.5 rounded-[var(--radius-md)] p-0.5 pr-1 ${active
                    ? 'bg-[var(--color-brand-soft)] text-[var(--color-on-brand-soft)]'
                    : picked ? 'bg-[var(--color-surface-container)] hover:bg-[var(--color-surface-hover)]'
                      : 'hover:bg-[var(--color-surface-hover)]'}`}>
                    <Checkbox label={t('research.library.selectItem', { name })} labelHidden checked={picked}
                      containerClassName="mt-1 p-2" size="sm" disabled={busy}
                      onChange={toggle} />
                    <button type="button" title={name} aria-current={active || undefined} aria-keyshortcuts="Space" onClick={() => onOpen(paper.id)}
                      onKeyDown={event => {
                        if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || event.nativeEvent.isComposing) return
                        if (event.key === ' ') {
                          event.preventDefault()
                          if (!busy && !event.repeat) toggle()
                          return
                        }
                        const next = event.key === 'ArrowDown' ? index + 1 : event.key === 'ArrowUp' ? index - 1
                          : event.key === 'Home' ? 0 : event.key === 'End' ? catalog.records.length - 1 : undefined
                        if (next === undefined) return
                        event.preventDefault()
                        const rows = event.currentTarget.closest('ul')?.querySelectorAll<HTMLButtonElement>('li > button')
                        rows?.[next]?.focus()
                      }}
                      className="my-0.5 min-w-0 flex-1 rounded-[var(--radius-sm)] py-2 pr-1.5 text-left focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]">
                      <span className="flex items-start gap-1.5">
                        <span dir="auto" className={`line-clamp-2 min-w-0 flex-1 break-words text-[13px] leading-5 ${active ? 'font-semibold' : 'font-medium'}`}>{name}</span>
                        {labels.favorite && <Star className="mt-0.5 shrink-0" aria-label={t('research.library.favorite')} size={14} strokeWidth={1.75} fill="currentColor" />}
                      </span>
                      {byline && <span dir="auto" title={byline} className="mt-0.5 block truncate text-xs text-[var(--color-text-secondary)]">{byline}</span>}
                      <span className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] leading-4 text-[var(--color-text-secondary)]">
                        <Badge size="xs" tone={labels.status === 'read' ? 'success' : labels.status === 'reading' ? 'info' : 'neutral'}>
                          {t(`research.library.${labels.status}`)}
                        </Badge>
                        {files.length === 1 && <FileText size={12} strokeWidth={1.75} aria-hidden="true" />}
                        {!files.length ? t('research.library.metadata') : files.length > 1 ? t('research.library.multiple')
                          : t(`research.library.quality.${files[0]!.quality}`)}
                        {hit && match && (
                          <>
                            <Badge size="xs" tone="info">{t('research.library.matchPage', { page: match.page })}</Badge>
                            {files.length > 1 && <span className="max-w-full truncate" title={hit.name}>{hit.name}</span>}
                          </>
                        )}
                        {!!paper.conflicts && <Badge size="xs" tone="warning">{t('research.library.conflicts')}</Badge>}
                        {paper.noteCount > 0 && <span className="inline-flex items-center gap-1 tabular-nums" aria-label={t('research.library.notes', { count: paper.noteCount })}>
                          <NotebookPen size={12} strokeWidth={1.75} aria-hidden="true" />{paper.noteCount}
                        </span>}
                        {labels.tags[0] && <span className="max-w-[120px] truncate" title={labels.tags[0]}>{labels.tags[0]}</span>}
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
      </div>
      {catalog && (offset > 0 || catalog.next !== undefined) && (
        <div className="flex items-center justify-between border-t border-[var(--color-border)] p-2 text-xs">
          <IconButton icon={<ChevronLeft />} label={t('research.library.previous')} disabled={!offset} onClick={() => onFilter({ ...filter, offset: prev })} />
          {offset + 1}–{offset + catalog.records.length}
          <IconButton icon={<ChevronRight />} label={t('research.library.next')} disabled={catalog.next === undefined}
            onClick={() => onFilter({ ...filter, offset: catalog.next })} />
        </div>
      )}
      {draft && (
        <Modal open title={t('research.library.filters')} onClose={() => setDraft(undefined)} width={540}>
          <form className="grid grid-cols-1 gap-3 sm:grid-cols-2" onSubmit={e => { e.preventDefault(); apply(draft) }}>
            {textFields.map(field => (
              <Input key={field} size="md" label={t(`research.library.${field}`)} value={draft[field] ?? ''} maxLength={512}
                onChange={e => setDraft({ ...draft, [field]: e.target.value || undefined })} />
            ))}
            <Input type="number" min={1} max={9999} label={t('research.library.year')} value={draft.year ?? ''} size="md"
              onChange={e => setDraft({ ...draft, year: Number(e.target.value) || undefined })} />
            {(['rating', 'importance'] as const).map(field => (
              <Input key={field} type="number" min={0} max={5} label={t(`research.library.min.${field}`)} value={draft[field] ?? ''} size="md"
                onChange={e => setDraft({ ...draft, [field]: Number(e.target.value) || undefined })} />
            ))}
            <SelectField label={t('research.library.status')} size="md"
              options={[{ value: '', label: t('research.library.any') }, ...statuses.map(value => ({ value, label: t(`research.library.${value}`) }))]}
              value={draft.status ?? ''} onChange={value => setDraft({ ...draft, status: statuses.find(v => v === value) })} />
            <Checkbox label={t('research.library.favorite')} checked={!!draft.favorite}
              onChange={e => setDraft({ ...draft, favorite: e.target.checked || undefined })} />
            <div className="col-span-full flex flex-wrap justify-end gap-2 pt-3">
              <Button variant="secondary" onClick={() => { setText(''); onFilter({}); setDraft(undefined) }}>{t('research.library.reset')}</Button>
              <Button type="submit">{t('research.library.apply')}</Button>
            </div>
          </form>
        </Modal>
      )}
    </>
  )
}
