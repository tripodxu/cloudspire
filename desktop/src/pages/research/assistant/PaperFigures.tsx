import { Button } from '@/components/ui/Button'
import type { EvidenceRef } from '@/components/research/library/libraryApi'
import { useTranslation } from '@/i18n'
import type { PaperFigureItem, PaperFigureResult, PaperFigureSpan } from './paperFigureEvidence'

type Translator = ReturnType<typeof useTranslation>
type Props = { result: PaperFigureResult; onOpen(ref: EvidenceRef): void; t?: Translator }

// The service interleaves rows from different works. A printed number or
// title can recur across editions and even on different pages of one PDF.
function groupFigures(items: PaperFigureItem[]) {
  const groups = new Map<string, PaperFigureItem[]>()
  for (const item of items) {
    const ref = item.label.ref
    const key = JSON.stringify([ref.scopeId, ref.sourceId, ref.revision, ref.unitId, ref.digest, item.panel,
      item.columns?.map(column => column.heading.ref.digest)])
    const group = groups.get(key)
    if (group) group.push(item)
    else groups.set(key, [item])
  }
  return groups
}

function Caption({ caption, panelText }: PaperFigureItem) {
  if (!panelText) return <p dir="auto">{caption.quote}</p>
  // Keep the shared legend visible alongside the selected panel. Do not
  // look up its wording again, which could mark a repeated phrase.
  const start = panelText.ref.start - caption.ref.start
  const end = panelText.ref.end - caption.ref.start
  if (panelText.ref.unitId !== caption.ref.unitId || start < 0 || caption.quote.slice(start, end) !== panelText.quote) {
    return <><p dir="auto">{caption.quote}</p><p dir="auto">{panelText.quote}</p></>
  }
  return <p dir="auto">
    {caption.quote.slice(0, start)}
    <mark className="bg-[var(--color-search-highlight)] text-[var(--color-text-primary)]">{panelText.quote}</mark>
    {caption.quote.slice(end)}
  </p>
}

type TableProps = { rows: PaperFigureItem[]; onOpen: Props['onOpen']; t: Translator }

function TextComparison({ rows, onOpen, t }: TableProps) {
  const differences = rows.flatMap(row => {
    if (row.kind !== 'table' || !row.textComparison || row.columns?.length !== 2) return []
    const { condition, value } = row.textComparison
    const [left, right] = row.columns
    if (!left || !right) return []
    const source = row.label.ref
    const sameEdition = [left.value, right.value, condition, value].every(({ ref }) =>
      ref.scopeId === source.scopeId && ref.sourceId === source.sourceId && ref.revision === source.revision)
    return sameEdition ? [{ condition, printed: right.value, value }] : []
  })
  if (!differences.length) return null

  function link(label: string, span: PaperFigureSpan) {
    return <Button variant="link" size="sm" title={t('research.library.verify')} onClick={() => onOpen(span.ref)}>
      {label} <bdi>{span.quote}</bdi> · {t('research.library.jumpPage', { page: span.page })}
    </Button>
  }
  const title = t('research.assistant.figureDifference')
  return <div role="note" aria-label={title} className="space-y-1 rounded-[var(--radius-control)] bg-[var(--color-surface-hover)] px-3 py-2">
    <p className="font-medium">{title}</p>
    {differences.map(({ condition, printed, value }) => (
      <div key={printed.ref.digest} className="flex flex-wrap gap-x-4 gap-y-1 tabular-nums">
        {link(t('research.assistant.figureCondition'), condition)}
        {link(t('research.assistant.figureTable'), printed)}
        {link(t('research.library.reader.body'), value)}
      </div>
    ))}
    <p className="text-xs text-[var(--color-text-secondary)]">{t('research.assistant.figureCheck')}</p>
  </div>
}

function PrintedRows({ rows, onOpen, t }: TableProps) {
  const first = rows[0]!
  if (!first.columns?.length) return null
  const layout = { gridTemplateColumns: `repeat(${first.columns.length}, minmax(0, 1fr))` }
  // Headings and values include their printed units. Preserve the exact text
  // and let each wrapping cell open its own anchor, including the row label.
  function cell(span: PaperFigureSpan, heading: boolean) {
    return <div key={span.ref.digest} role={heading ? 'columnheader' : 'cell'} className="min-w-0">
      <button type="button" title={t('research.library.verify')} onClick={() => onOpen(span.ref)}
        className="w-full cursor-pointer whitespace-pre-wrap rounded-[var(--radius-sm)] px-2 py-1 text-start hover:bg-[var(--color-surface-hover)] hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-border-focus)]">
        <bdi>{span.quote}</bdi>
      </button>
    </div>
  }
  return <div className="min-w-0 overflow-x-auto">
    <div role="table" aria-label={first.title + ' · ' + first.label.quote}
      className="divide-y divide-[var(--color-border)] tabular-nums" style={{ minWidth: first.columns.length * 112 }}>
      <div role="row" style={layout} className="grid bg-[var(--color-surface-hover)] font-medium">
        {first.columns.map(column => cell(column.heading, true))}
      </div>
      {rows.map(row => <div role="row" key={row.columns![0]!.value.ref.digest} className="grid" style={layout}>
        {row.columns!.map(column => cell(column.value, false))}
      </div>)}
    </div>
  </div>
}

function ReviewLines({ lines, onOpen, t }: {
  lines: NonNullable<PaperFigureItem['reviewLines']>; onOpen: Props['onOpen']; t: Translator
}) {
  // Keep only line order. Aligning fragments across lines would imply
  // column relationships that have not been verified on the original page.
  return <details className="min-w-0 space-y-1.5">
    <summary className="cursor-pointer rounded-[var(--radius-sm)] text-xs text-[var(--color-text-secondary)] focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]">
      {t('research.assistant.figureReviewLines', { count: lines.length })}
    </summary>
    <p className="text-xs text-[var(--color-text-secondary)]">{t('research.assistant.figureReviewHint')}</p>
    <ol className="space-y-1">
      {lines.map(line => <li key={line[0]!.ref.digest} className="flex flex-wrap gap-1">
        {line.map(({ ref, quote }) => <button key={ref.digest} type="button" title={t('research.library.verify')}
          onClick={() => onOpen(ref)}
          className="min-w-0 max-w-full cursor-pointer whitespace-pre-wrap rounded-[var(--radius-sm)] bg-[var(--color-surface-hover)] px-2 py-1 text-start [overflow-wrap:anywhere] hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-border-focus)]">
          <bdi>{quote}</bdi>
        </button>)}
      </li>)}
    </ol>
  </details>
}

export function PaperFigures({ result, onOpen, t: requested }: Props) {
  const locale = useTranslation()
  const t = requested ?? locale
  const groups = groupFigures(result.items)
  const partial = result.incomplete || result.checked < result.files
  return <section className="min-w-0 space-y-3 text-[13px] leading-5 [overflow-wrap:anywhere]">
    <header className="space-y-1">
      <h3 className="font-semibold">{t('research.assistant.figureCoverage', { checked: result.checked, files: result.files })}</h3>
      <p className="text-xs text-[var(--color-text-secondary)]">{t('research.assistant.figureText')}</p>
      {partial && <p>{t('research.assistant.figurePartial')}</p>}
      {!partial && !groups.size && <p>{t('research.assistant.figureEmpty')}</p>}
    </header>
    {Array.from(groups, ([key, rows]) => {
      const item = rows[0]!
      const { label, caption, mentions, panelText } = item
      const page = t('research.library.jumpPage', { page: caption.page })
      return <figure key={key} className="min-w-0 space-y-1.5 border-s-2 border-[var(--color-border-strong)] ps-3">
        <figcaption className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--color-text-secondary)]">
          <bdi className="min-w-0 font-medium text-[var(--color-text-primary)]">{item.title}</bdi>
          <span title={label.ref.revision}>{t('research.library.revision')} · {label.ref.revision.slice(0, 10)}</span>
          <Button variant="link" size="sm" title={t('research.library.verify')} onClick={() => onOpen(caption.ref)}>
            <bdi>{label.quote}{panelText && item.panel && ` (${item.panel})`}</bdi> · {page}
          </Button>
          {rows.some(row => row.evidence === 'review') && <span
            className="rounded-[var(--radius-sm)] bg-[var(--color-warning-container)] px-1.5 py-0.5 text-[var(--color-on-warning-container)]">
            {t('research.brainstorm.disputed')}
          </span>}
        </figcaption>
        <blockquote className="whitespace-pre-wrap">
          <Caption {...item} />
          {item.continuations?.map(part => <p key={part.ref.digest} dir="auto">{part.quote}</p>)}
        </blockquote>
        {item.columns && <>
          <PrintedRows rows={rows} onOpen={onOpen} t={t} />
          <TextComparison rows={rows} onOpen={onOpen} t={t} />
        </>}
        {item.reviewLines && <ReviewLines lines={item.reviewLines} onOpen={onOpen} t={t} />}
        {!!mentions.length && <details className="space-y-1.5">
          <summary className="cursor-pointer rounded-[var(--radius-sm)] text-xs text-[var(--color-text-secondary)] focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]">
            {t('research.assistant.figureMentions', { count: mentions.length })}
          </summary>
          {mentions.map(mention => <div key={mention.ref.digest}>
            <Button variant="link" size="sm" title={t('research.library.verify')} onClick={() => onOpen(mention.ref)}>
              {t('research.library.jumpPage', { page: mention.page })}
            </Button>
            <blockquote dir="auto" className="whitespace-pre-wrap">{mention.quote}</blockquote>
          </div>)}
        </details>}
      </figure>
    })}
  </section>
}
