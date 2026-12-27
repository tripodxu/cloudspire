import { useEffect, useState } from 'react'
import { ArrowRight, FileCheck2 } from 'lucide-react'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Checkbox } from '@/components/ui/Checkbox'
import { EmptyState } from '@/components/ui/EmptyState'
import { ErrorState } from '@/components/ui/ErrorState'
import { LoadingState } from '@/components/ui/LoadingState'
import { Modal } from '@/components/ui/Modal'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { useTranslation, type TranslationKey } from '@/i18n'
import { sectionLabel } from './PaperReader'
import { libraryError, type LibraryApi, type SourceSelection, type Comparison, type ReferencePage, type EvidenceRef } from './libraryApi'

type Props = {
  api: LibraryApi
  picks: SourceSelection[]
  onClose(): void
  onOriginal(ref: EvidenceRef): void
}
const labels = ['methods', 'datasets', 'experiments', 'repositories', 'topics'] as const
const views = ['timeline', 'network', 'similar', 'gaps'] as const

function CitationNetwork({ api, picks, comparison, name, onOriginal }: Omit<Props, 'onClose'> & {
  comparison: Comparison
  name(sourceId: string): string
}) {
  const t = useTranslation()
  const [history, setHistory] = useState<string[]>([])
  const [retry, setRetry] = useState(0)
  const [page, setPage] = useState<ReferencePage>()
  const [error, setError] = useState<TranslationKey>()
  const cursor = history.at(-1)
  useEffect(() => {
    if (!cursor || api.signal.aborted) return
    const controller = new AbortController()
    const current = () => !controller.signal.aborted && !api.signal.aborted
    async function load() {
      try {
        // Keep the approved order. The displayed timeline is sorted by year.
        const value = await api.post<ReferencePage>('references', {
          sourceIds: picks.map(p => p.sourceId), cursor,
        }, controller.signal)
        if (current()) setPage(value)
      } catch (cause) {
        if (current()) setError(libraryError(cause))
      }
    }
    void load()
    return () => controller.abort()
  }, [api, cursor, picks, retry])

  function move(next: string[]) {
    setPage(undefined)
    setError(undefined)
    setHistory(next)
  }

  const result = cursor ? page : { references: comparison.timeline, nextCursor: comparison.nextCursor }
  const next = result?.nextCursor
  const cites = result?.references.flatMap(paper => paper.citations.map(cite => ({ ...cite, from: paper.sourceId }))) ?? []
  const empty = <EmptyState size="sm" title={t('research.library.noLinks')} description={t('research.library.noLinksHint')} />

  return (
    <>
      {(cursor || next) && (
        <nav aria-label={t('research.library.network')} className="flex items-center justify-between gap-2 text-xs">
          <Button size="sm" variant="secondary" disabled={!cursor} onClick={() => move(history.slice(0, -1))}>
            {t('research.library.previous')}
          </Button>
          <span aria-live="polite">{t('research.library.reader.page')} {history.length + 1}</span>
          <Button size="sm" variant="secondary" disabled={!next} onClick={() => next && move([...history, next])}>
            {t('research.library.next')}
          </Button>
        </nav>
      )}
      {error ? <ErrorState title={t(error)} retryLabel={t('common.retry')}
        onRetry={() => { setError(undefined); setRetry(retry + 1) }} />
        : !result ? <LoadingState label={t('common.loading')} />
        : cites.length ? cites.map(cite => (
          <div key={cite.from + cite.identifier + cite.ref.digest} className="flex flex-wrap items-center gap-2 border-b border-[var(--color-border)] pb-3 text-[13px]">
            <span className="min-w-0 flex-1 break-words">{name(cite.from)}</span>
            <ArrowRight size={15} strokeWidth={1.75} aria-hidden="true" />
            <span className="min-w-0 flex-1 break-words">
              {cite.to ? name(cite.to) : t('research.library.unmatched')}
              <span className="mt-1 block break-all text-xs text-[var(--color-text-secondary)]">{cite.identifier}</span>
            </span>
            {cite.method === 'ocr' && <Badge size="xs" tone="warning">{t('research.library.reader.ocr')}</Badge>}
            <Button size="sm" variant="secondary" onClick={() => onOriginal(cite.ref)}>{t('research.library.verify')}</Button>
          </div>
        )) : empty}
    </>
  )
}

export function ComparisonView({ api, picks, onClose, onOriginal }: Props) {
  const t = useTranslation()
  const [comparison, setComparison] = useState<Comparison>()
  const [error, setError] = useState<TranslationKey>()
  const [embedding, setEmbedding] = useState(false)
  const [view, setView] = useState<typeof views[number]>('timeline')
  useEffect(() => {
    const controller = new AbortController()
    setError(undefined)
    setComparison(undefined)
    const current = () => !controller.signal.aborted && !api.signal.aborted
    async function compare() {
      if (!current()) return
      try {
        const value = await api.post<Comparison>('compare', { sourceIds: picks.map(p => p.sourceId), embedding }, controller.signal)
        if (current()) setComparison(value)
      } catch (cause) {
        if (current()) setError(libraryError(cause))
      }
    }
    void compare()
    return () => controller.abort()
  }, [api, picks, embedding])

  function name(sourceId: string) {
    const record = comparison?.timeline.find(item => item.sourceId === sourceId)
    return record?.title || record?.doi || record?.arxiv || t('research.library.untitled')
  }
  const empty = <EmptyState size="sm" title={t('research.library.noLinks')} description={t('research.library.noLinksHint')} />

  return (
    <Modal open width={880} title={t('research.library.compare')} onClose={onClose}>
      <div className="flex flex-col gap-4">
        <SegmentedControl label={t('research.library.views')} appearance="chip" value={view} onChange={setView}
          items={views.map(value => ({ value, label: t(`research.library.${value}`) }))} />
        <p className="text-xs leading-5 text-[var(--color-text-secondary)]">{t('research.library.compareHint')}</p>
        {view === 'similar' && (
          <Checkbox label={t('research.library.embedding')} description={t('research.library.embeddingHint')}
            checked={embedding} onChange={e => setEmbedding(e.target.checked)} />
        )}
        {error ? <ErrorState title={t(error)} /> : !comparison ? <LoadingState label={t('common.loading')} /> : (
          <>
            {comparison.incomplete && <p role="status" className="text-[13px] text-[var(--color-text-secondary)]">{t('research.library.incomplete')}</p>}
            {view === 'timeline' && (
              <ol className="flex flex-col gap-4">
                {comparison.timeline.map(item => (
                  <li key={item.sourceId} className="grid grid-cols-[56px_1fr] gap-2">
                    <div className="text-[13px] font-semibold tabular-nums">{item.year ?? '–'}</div>
                    <article className="min-w-0 space-y-3 border-l-2 border-[var(--color-border)] pb-3 pl-4">
                      <h3 className="break-words text-sm font-semibold">{name(item.sourceId)}</h3>
                      {item.authors && <p className="break-words text-xs text-[var(--color-text-secondary)]">{item.authors.join(' · ')}</p>}
                      {labels.map(field => item.annotations[field].length > 0 && (
                        <p className="break-words text-[13px]" key={field}>
                          <Badge size="xs">{t(`research.library.${field}`)}</Badge> {item.annotations[field].join(' · ')}
                        </p>
                      ))}
                      {item.extracts.map(extract => (
                        <div key={extract.ref.digest} className="grid items-start gap-x-2 gap-y-1 sm:grid-cols-[116px_1fr]">
                          <Button size="sm" variant="link" className="justify-self-start" icon={<FileCheck2 size={13} strokeWidth={1.75} />}
                            onClick={() => onOriginal(extract.ref)}>
                            {sectionLabel(t, extract.section)} · {extract.page}
                          </Button>
                          <div className="min-w-0 space-y-1">
                            {extract.method === 'ocr' && <Badge size="xs" tone="warning">{t('research.library.reader.ocr')}</Badge>}
                            <blockquote className="whitespace-pre-wrap break-words text-[13px] leading-6">{extract.quote}</blockquote>
                          </div>
                        </div>
                      ))}
                      {item.missing.length > 0 && <p className="text-xs text-[var(--color-text-secondary)]">
                        {t('research.library.missing', { list: item.missing.map(s => sectionLabel(t, s)).join(' · ') })}
                      </p>}
                    </article>
                  </li>
                ))}
              </ol>
            )}
            {view === 'network' && (
              <CitationNetwork api={api} picks={picks} comparison={comparison} name={name} onOriginal={onOriginal} />
            )}
            {view === 'similar' && (comparison.similar.length ? comparison.similar.map(pair => (
              <div key={pair.from + pair.to} className="flex gap-4 border-b border-[var(--color-border)] pb-3 text-[13px]">
                <span className="tabular-nums text-[var(--color-text-secondary)]">{(pair.score * 100).toFixed(1)}%</span>
                <div className="min-w-0 space-y-2 break-words">
                  <p>{name(pair.from)} · {name(pair.to)}</p>
                  <div className="flex flex-wrap gap-1">{pair.common.map(token => <Badge size="xs" key={token}>{token}</Badge>)}</div>
                </div>
              </div>
            )) : empty)}
            {view === 'gaps' && (comparison.gaps.length ? comparison.gaps.map(gap => (
              <div key={gap.sourceId + gap.question} className="space-y-1 break-words">
                <Badge size="xs" tone="warning">{t('research.library.kind.hypothesis')}</Badge>
                <p className="text-sm">{gap.question}</p>
                <p className="text-xs text-[var(--color-text-secondary)]">{name(gap.sourceId)}</p>
              </div>
            )) : empty)}
          </>
        )}
      </div>
    </Modal>
  )
}
