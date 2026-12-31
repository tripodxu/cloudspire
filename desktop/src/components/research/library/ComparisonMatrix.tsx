import type { ReactNode } from 'react'
import { BookOpen, FileCheck2, NotebookPen } from 'lucide-react'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { useTranslation } from '@/i18n'
import type { Comparison, EvidenceRef, Extract, SourceSelection } from './libraryApi'
import { sectionLabel } from './PaperReader'

export type OpenComparisonPaper = (pick: SourceSelection, tab: 'overview' | 'notes') => void
type Work = Comparison['timeline'][number]
type ShowOriginal = (ref: EvidenceRef) => void

function SourceExcerpt({ extract, onOriginal }: { extract: Extract; onOriginal: ShowOriginal }) {
  const t = useTranslation()
  return (
    <div className="@container min-w-0">
      <div className="grid items-start gap-x-2 gap-y-1 @[420px]:grid-cols-[116px_1fr]">
        <Button size="sm" variant="link" className="justify-self-start" icon={<FileCheck2 size={13} strokeWidth={1.75} />}
          onClick={() => onOriginal(extract.ref)}>
          {sectionLabel(t, extract.section)} · {extract.page}
        </Button>
        <div className="min-w-0 space-y-1">
          {extract.method === 'ocr' && <Badge size="xs" tone="warning">{t('research.library.reader.ocr')}</Badge>}
          <blockquote className="select-text whitespace-pre-wrap text-[13px] leading-6 [overflow-wrap:anywhere]">{extract.quote}</blockquote>
        </div>
      </div>
    </div>
  )
}

export function SourceExcerpts({ work, onOriginal }: { work: Work; onOriginal: ShowOriginal }) {
  const t = useTranslation()
  return (
    <>
      {work.extracts.map(extract => <SourceExcerpt key={extract.ref.digest} extract={extract} onOriginal={onOriginal} />)}
      {work.missing.length > 0 && <p className="text-xs text-[var(--color-text-secondary)]">
        {t('research.library.missing', { list: work.missing.map(s => sectionLabel(t, s)).join(' · ') })}
      </p>}
    </>
  )
}

export function ComparisonMatrix({ comparison, picks, name, onOpen, onOriginal }: {
  comparison: Comparison
  picks: SourceSelection[]
  name(sourceId: string): string
  onOpen?: OpenComparisonPaper
  onOriginal: ShowOriginal
}) {
  const t = useTranslation()
  // Keep the approved source order, including multiple editions of the
  // same work. A missing row must not shift another paper into its column.
  const columns = picks.map(pick => ({ pick, work: comparison.timeline.find(item => item.sourceId === pick.sourceId) }))
  const grid = { gridTemplateColumns: '104px repeat(' + columns.length + ', minmax(228px, 1fr))' }
  function row(label: string, render: (work: Work) => ReactNode) {
    const values = columns.map(column => column.work && render(column.work))
    if (!values.some(Boolean)) return null
    return (
      <div key={label} role="row" className="grid border-t border-[var(--color-border)]" style={grid}>
        <div role="rowheader" className="sticky left-0 bg-[var(--color-surface-container-low)] px-3 py-2.5 text-xs font-medium text-[var(--color-text-secondary)]">{label}</div>
        {values.map((value, i) => (
          <div key={columns[i]!.pick.sourceId} role="cell" dir="auto"
            className="min-w-0 select-text space-y-3 border-l border-[var(--color-border)] px-3 py-2.5 [overflow-wrap:anywhere]">
            {value || <span className="text-[var(--color-text-tertiary)]">—</span>}
          </div>
        ))}
      </div>
    )
  }
  return (
    <div role="table" aria-label={t('research.library.matrix')} tabIndex={0}
      className="scrollbar-autohide max-h-[56vh] overflow-auto rounded-[var(--radius-lg)] border border-[var(--color-border)] text-[13px] leading-5">
      <div className="min-w-min">
        <div role="row" className="sticky top-0 z-[var(--z-raised)] grid bg-[var(--color-surface-container-low)]" style={grid}>
          <div role="columnheader" className="sticky left-0 bg-[var(--color-surface-container-low)] px-3 py-3 text-xs text-[var(--color-text-secondary)]">
            {t('research.library.details')}
          </div>
          {columns.map(({ pick, work }) => (
            <div key={pick.sourceId} role="columnheader" className="min-w-0 border-l border-[var(--color-border)] px-3 py-3">
              <div dir="auto" title={name(pick.sourceId)} className="line-clamp-3 select-text font-semibold [overflow-wrap:anywhere]">{name(pick.sourceId)}</div>
              {work && onOpen && <div className="mt-2 flex flex-wrap gap-2">
                <Button size="xs" variant="secondary" icon={<BookOpen size={13} strokeWidth={1.75} />}
                  onClick={() => onOpen(pick, 'overview')}>{t('research.library.openPaper')}</Button>
                <Button size="xs" variant="ghost" icon={<NotebookPen size={13} strokeWidth={1.75} />}
                  onClick={() => onOpen(pick, 'notes')}>{t('research.library.openNotes')}</Button>
              </div>}
            </div>
          ))}
        </div>
        {row(t('research.library.field.year'), work => work.year)}
        {row(t('research.library.field.authors'), work => work.authors?.join(' · '))}
        {row(t('research.library.field.doi'), work => work.doi)}
        {row(t('research.library.field.arxiv'), work => work.arxiv)}
        {(['methods', 'datasets', 'experiments', 'repositories', 'topics', 'questions'] as const).map(key =>
          row(t(`research.library.${key}`), work => work.annotations[key].join(' · ')))}
        {row(t('research.library.sourceExcerpts'), work => (work.extracts.length > 0 || work.missing.length > 0) &&
          <SourceExcerpts work={work} onOriginal={onOriginal} />)}
      </div>
    </div>
  )
}
