import { originalRange, PAPER_READER_PAGE_SIZE } from '../../../../../src/server/services/research/library/textMatch'
import { MAX_EVIDENCE_CHARS } from '../../../../../src/shared/research'
import { BookOpen, FileText, PencilLine, TextSearch } from 'lucide-react'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import {
  libraryError, type Anchor, type Attachment, type EvidenceRef, type Extract, type LibraryApi, type Located, type Verified,
} from '@/components/research/library/libraryApi'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { EmptyState } from '@/components/ui/EmptyState'
import { ErrorState } from '@/components/ui/ErrorState'
import { Input } from '@/components/ui/Input'
import { LoadingState } from '@/components/ui/LoadingState'
import { ScrollArea } from '@/components/ui/ScrollArea'
import { SearchField } from '@/components/ui/SearchField'
import { SelectField } from '@/components/ui/SelectField'
import { getElementForNode } from '@/components/workspace/surfaces/textSelection'
import { useTranslation, type TranslationKey } from '@/i18n'

type ReaderProps = {
  api: LibraryApi
  file: Attachment
  initialQuery?: string
  history?: ReaderHistory
  onHistory?(history: ReaderHistory): void
  onAnnotate(mark: Verified): void
  onOpen(ref?: EvidenceRef): void
}

type Passage = Extract & Pick<Anchor, 'paragraph'> & { truncated?: boolean }
type Request = {
  section?: string
  page?: number
  offset?: number
  unitId?: string
  charOffset?: number
  query?: string
  cursor?: string
  context?: Pick<EvidenceRef, 'scopeId' | 'unitId' | 'start' | 'end'> & { paragraph: number; term: string }
}
export type ReaderHistory = Request[]
type Page = { records: Passage[]; incomplete: boolean; next?: Request }
type SearchResult = { status: 'ok'; page: { refs: EvidenceRef[]; nextCursor?: string; incomplete: boolean } }
  | { status: 'unavailable' | 'cancelled' }
type LocatedPage = { status: 'verified'; records: Verified[] } | Exclude<Located, Verified>
type Selection = { digest: string; start: number; end: number }

function ocrScore(t: ReturnType<typeof useTranslation>, score?: number) {
  return score !== undefined && score >= 0 && score <= 100
    ? t('research.library.reader.ocrScore', { score: Math.floor(score) }) : undefined
}

export function anchorLabel(t: ReturnType<typeof useTranslation>, { page, paragraph, method, minOcrConfidence }: Anchor): string {
  if (method === 'ocr') {
    return [t('research.library.reader.location', { page, paragraph }), t('research.library.reader.ocr'), ocrScore(t, minOcrConfidence)]
      .filter(Boolean).join(' · ')
  }
  return t('research.library.verified', { page, paragraph })
}

export function sectionLabel(t: ReturnType<typeof useTranslation>, section: string): string {
  switch (section) {
    case 'abstract': return t('research.library.reader.abstract')
    case 'introduction': return t('research.library.reader.introduction')
    case 'related-work': return t('research.library.reader.related')
    case 'methods': return t('research.library.reader.methods')
    case 'experiments': return t('research.library.reader.experiments')
    case 'results': return t('research.library.reader.results')
    case 'discussion': return t('research.library.reader.discussion')
    case 'conclusion': return t('research.library.reader.conclusion')
    case 'references': return t('research.library.reader.references')
    case 'appendix': return t('research.library.reader.appendix')
    case 'figure': return t('research.library.reader.figure')
    case 'table': return t('research.library.reader.table')
    case 'formula': return t('research.library.reader.formula')
    default: return t('research.library.reader.body')
  }
}

class Unverified extends Error {}

function check(condition: unknown): asserts condition {
  if (!condition) throw new Unverified()
}

function message(error: unknown): TranslationKey {
  return error instanceof Unverified ? 'research.library.reader.failed' : libraryError(error)
}

function aroundHit({ page, paragraph, ref }: Passage, term: string): Request {
  const { start, end, scopeId, unitId } = ref
  const context = { scopeId, unitId, start, end, paragraph, term }
  // For a long paragraph, start at the verified excerpt's first character.
  // Arbitrary offsets can split a surrogate pair or miss the actual hit.
  return end > MAX_EVIDENCE_CHARS
    ? { page, offset: paragraph - 1, charOffset: start, context }
    : { page, offset: Math.max(0, paragraph - 2), context }
}

async function loadPage(
  api: LibraryApi, file: Attachment, request: Request, signal: AbortSignal,
): Promise<Page> {
  const { sourceId, revision } = file
  const { query, cursor, section, page, offset = 0, charOffset, unitId } = request
  function current(ref: EvidenceRef) {
    return ref.kind === 'paper' && ref.sourceId === sourceId && ref.revision === revision
  }
  function validLocation(anchor: Pick<Anchor, 'page' | 'paragraph'>) {
    return Number.isSafeInteger(anchor.page) && anchor.page > 0 && anchor.page <= file.pageCount &&
      Number.isSafeInteger(anchor.paragraph) && anchor.paragraph > 0
  }
  if (query) {
    const result = await api.post<SearchResult>('search', {
      query, sourceIds: [sourceId], limit: PAPER_READER_PAGE_SIZE, cursor,
    }, signal)
    check(result.status === 'ok' && !signal.aborted && !api.signal.aborted)
    const { refs } = result.page
    check(Array.isArray(refs) && refs.length <= PAPER_READER_PAGE_SIZE &&
      refs.every(ref => current(ref) && ref.scopeId === refs[0]!.scopeId))
    // Verify one bounded page with the current grant. Render nothing if the
    // response omits a passage, reorders hits or returns a stale reference.
    const hits: Located[] = []
    if (refs.length === 1) hits.push(await api.locate(refs[0]!, signal))
    else if (refs.length) {
      const batch = await api.post<LocatedPage>('locate', { refs }, signal)
      check(batch.status === 'verified' && Array.isArray(batch.records) && batch.records.length === refs.length)
      hits.push(...batch.records)
    }
    check(!signal.aborted && !api.signal.aborted)
    const records: Passage[] = []
    for (const [index, ref] of refs.entries()) {
      const hit = hits[index]
      check(hit?.status === 'verified' && current(hit.ref) && hit.ref.digest === ref.digest &&
        hit.ref.scopeId === ref.scopeId && hit.ref.unitId === ref.unitId &&
        hit.ref.start === ref.start && hit.ref.end === ref.end && hit.quote.length === ref.end - ref.start)
      const { page, paragraph, section, method, minOcrConfidence } = hit.anchor
      check(validLocation(hit.anchor))
      records.push({ ref, quote: hit.quote, page, paragraph, section, method, minOcrConfidence })
    }
    const { nextCursor, incomplete } = result.page
    return { records, incomplete, next: nextCursor ? { query, cursor: nextCursor } : undefined }
  }

  const result = await api.post<{ records: Passage[]; incomplete: boolean; next?: number }>('read', {
    sourceId, section, page, offset, limit: charOffset === undefined ? 12 : 1, charOffset,
  }, signal)
  if (unitId) check(result.records.length === 1 && result.records[0]!.ref.unitId === unitId)
  const { context } = request
  if (context) check(result.records.some(row => row.ref.unitId === context.unitId &&
    row.paragraph === context.paragraph && row.ref.start <= context.start && row.ref.end >= context.end))
  for (const row of result.records) {
    check(current(row.ref) && validLocation(row) && (!page || row.page === page) && (!section || row.section === section) &&
      (!context || row.ref.scopeId === context.scopeId) &&
      row.ref.start === (charOffset ?? 0) && row.quote.length === row.ref.end - row.ref.start)
  }
  const { records, incomplete, next } = result
  return { records, incomplete, next: next === undefined ? undefined : { section, page, offset: next } }
}

// Use a DOM prefix range, not indexOf: the same phrase may appear twice, and
// search highlighting can split a single quote into several text nodes.
function selectionIn(root: HTMLElement | null): Selection | null {
  const selection = root?.ownerDocument.getSelection()
  if (!root || !selection || selection.rangeCount !== 1 || selection.isCollapsed) return null
  const range = selection.getRangeAt(0)
  const quote = getElementForNode(range.startContainer)?.closest<HTMLElement>('[data-paper-quote]')
  if (!quote || !root.contains(quote) || !quote.contains(range.endContainer)) return null
  const text = range.toString()
  if (!text.trim() || /[\uD800-\uDFFF]/u.test(text)) return null
  const prefix = range.cloneRange()
  prefix.selectNodeContents(quote)
  prefix.setEnd(range.startContainer, range.startOffset)
  const start = prefix.toString().length
  return { digest: quote.dataset.paperQuote!, start, end: start + text.length }
}

function highlighted(quote: string, query?: string) {
  if (!query) return quote
  const match = originalRange(quote, query)
  if (!match) return quote
  const [at, end] = match
  return (
    <>
      {quote.slice(0, at)}
      <mark className="bg-[var(--color-search-highlight)] text-[var(--color-text-primary)]">{quote.slice(at, end)}</mark>
      {quote.slice(end)}
    </>
  )
}

function Passages({ api, file, onOpen, onAnnotate, request, previous, restart, advance }: ReaderProps & {
  request: Request
  previous?: () => void
  restart?: () => void
  advance(next: Request): void
}) {
  const t = useTranslation()
  const { sourceId, revision } = file
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<Page | TranslationKey | null>(null)
  const [selection, setSelection] = useState<Selection | null>(null)
  const [marking, setMarking] = useState<string>()
  const root = useRef<HTMLDivElement>(null)
  const active = useRef<AbortController | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    active.current = controller
    const { signal } = controller
    setResult(null)
    setMarking(undefined)
    setSelection(null)
    void loadPage(api, file, request, signal).then(page => {
      if (!signal.aborted && !api.signal.aborted) setResult(page)
    }, error => {
      if (!signal.aborted && !api.signal.aborted) setResult(message(error))
    })
    return () => controller.abort()
  }, [api, file, request, attempt])

  const capture = () => setSelection(selectionIn(root.current))
  useEffect(() => {
    const document = root.current?.ownerDocument
    document?.addEventListener('selectionchange', capture)
    return () => document?.removeEventListener('selectionchange', capture)
  }, [result])

  const annotate = async (row: Passage, range?: Selection) => {
    const signal = active.current?.signal
    if (!signal || signal.aborted || api.signal.aborted || marking) return
    const { ref, quote } = row
    const start = ref.start + (range?.start ?? 0)
    const end = ref.start + (range?.end ?? quote.length)
    setMarking(ref.digest)
    try {
      const mark = await api.post<Located>('annotate', { sourceId, unitId: ref.unitId, start, end }, signal)
      if (signal.aborted || api.signal.aborted) return
      check(mark.status === 'verified' && mark.ref.kind === 'paper' && mark.ref.sourceId === sourceId &&
        mark.ref.scopeId === ref.scopeId && mark.ref.revision === revision && mark.ref.unitId === ref.unitId &&
        mark.ref.start === start && mark.ref.end === end && mark.quote === quote.slice(start - ref.start, end - ref.start) &&
        mark.anchor.page === row.page && mark.anchor.paragraph === row.paragraph)
      onAnnotate(mark)
    } catch (error) {
      if (!signal.aborted && !api.signal.aborted) setResult(message(error))
    } finally {
      if (!signal.aborted && !api.signal.aborted) setMarking(undefined)
    }
  }

  if (!result) return <LoadingState label={t('common.loading')} />
  if (typeof result === 'string') {
    return (
      <>
        <ErrorState title={t(result)} onRetry={restart ?? (() => setAttempt(attempt + 1))}
          retryLabel={t(restart ? 'research.library.reader.restart' : 'common.retry')} />
        {request.context && previous && <Button size="sm" variant="secondary" onClick={previous}>
          {t('research.library.reader.backToMatches')}
        </Button>}
      </>
    )
  }

  const next = result.next
  return (
    <>
      <ScrollArea ref={root} onPointerUp={capture} onKeyUp={capture} className="min-h-0 flex-1">
        {result.incomplete && (
          <p role="status" className="mb-2 text-xs text-[var(--color-text-secondary)]">{t('research.library.reader.incomplete')}</p>
        )}
        {!result.records.length ? (
          <EmptyState title={t('research.library.reader.empty')} size="sm" />
        ) : (
          <p className="text-xs text-[var(--color-text-tertiary)]">{t('research.library.reader.help')}</p>
        )}
        <div className="divide-y divide-[var(--color-border)]">
          {result.records.map((row, index) => {
            const { ref, page, paragraph } = row
            const chosen = selection?.digest === ref.digest ? selection : undefined
            const excerpt = !!request.query || row.truncated || ref.start > 0
            return (
              <article key={ref.digest} className="space-y-2.5 py-4">
                <header className="flex flex-wrap items-center gap-2 text-xs text-[var(--color-text-secondary)]">
                  <Badge size="xs">{sectionLabel(t, row.section)}</Badge>
                  <span>{t('research.library.reader.location', { page, paragraph })}</span>
                  {row.method === 'ocr' && (
                    <>
                      <Badge tone="warning">{t('research.library.reader.ocr')}</Badge>
                      {ocrScore(t, row.minOcrConfidence)}
                    </>
                  )}
                </header>
                <p data-paper-quote={ref.digest} dir="auto"
                  className="select-text whitespace-pre-wrap [overflow-wrap:anywhere] text-[15px] leading-7 text-[var(--color-text-primary)]"
                >{highlighted(row.quote, request.query ?? request.context?.term)}</p>
                <div className="flex flex-wrap items-center gap-2">
                  <Button size="xs" variant="ghost" icon={<FileText size={13} strokeWidth={1.75} />} onClick={() => onOpen(ref)}>
                    {t('research.library.reader.verify')}
                  </Button>
                  {request.query && <Button size="xs" variant="tonal" icon={<TextSearch size={13} strokeWidth={1.75} />}
                    onClick={() => advance(aroundHit(row, request.query!))}>
                    {t('research.library.reader.context')}
                  </Button>}
                  <Button size="xs" variant="ghost" icon={<PencilLine size={13} strokeWidth={1.75} />}
                    disabled={!!marking} loading={!chosen && marking === ref.digest} onClick={() => void annotate(row)}>
                    {excerpt ? t('research.library.reader.excerpt') : t('research.library.reader.annotate')}
                  </Button>
                  {chosen && (
                    <Button size="xs" disabled={!!marking} loading={marking === ref.digest}
                      onPointerDown={event => event.preventDefault()} onClick={() => void annotate(row, chosen)}>
                      {t('research.library.reader.selection')}
                    </Button>
                  )}
                  {row.truncated && (
                    <Button size="xs" variant="link" onClick={() => advance({
                      ...request, context: undefined, offset: (request.offset ?? 0) + index, charOffset: ref.end, unitId: ref.unitId,
                    })}>{t('research.library.reader.nextPart')}</Button>
                  )}
                </div>
              </article>
            )
          })}
        </div>
      </ScrollArea>
      {(previous || next) && (
        <div className="flex shrink-0 items-center justify-between gap-2">
          <Button size="sm" variant="secondary" disabled={!previous} onClick={previous}>
            {t(request.context ? 'research.library.reader.backToMatches' : 'research.library.reader.previous')}
          </Button>
          <Button size="sm" variant="secondary" disabled={!next} onClick={() => next && advance(next)}>{t('research.library.reader.next')}</Button>
        </div>
      )}
    </>
  )
}

function ReaderSession(props: ReaderProps) {
  const t = useTranslation()
  const { file, onOpen } = props
  const [history, updateHistory] = useState<ReaderHistory>(() =>
    props.history ?? [props.initialQuery ? { query: props.initialQuery } : {}])
  const request = history[history.length - 1]!
  const [section, setSection] = useState(request.section ?? '')
  const [page, setPage] = useState(request.page?.toString() ?? '')
  const [query, setQuery] = useState(request.query ?? '')
  function setHistory(next: ReaderHistory) {
    const destination = next.at(-1)!
    setSection(destination.section ?? '')
    setPage(destination.page?.toString() ?? '')
    setQuery(destination.query ?? '')
    updateHistory(next)
    props.onHistory?.(next)
  }
  const filter = () => setHistory([{ section: section || undefined, page: page ? Number(page) : undefined }])
  const clear = () => setHistory([{}])
  const pageHint = t('research.library.reader.pageHint', { pages: file.pageCount })
  const readable = file.count > 0 && (file.quality === 'text' || file.quality === 'partial')

  return (
    <div className="@container mx-auto flex min-h-0 w-full min-w-0 max-w-[820px] flex-1 flex-col gap-2.5 px-5 py-3">
      <div className="flex items-center gap-2">
        <h3 className="min-w-0 flex-1 truncate text-sm font-medium text-[var(--color-text-primary)]" title={file.name}>
          {file.name}
        </h3>
        <span className="shrink-0 text-xs tabular-nums text-[var(--color-text-secondary)]">
          {t('research.library.pages', { count: file.pageCount })}
        </span>
        <Button size="sm" variant="secondary" icon={<FileText size={14} strokeWidth={1.75} />} onClick={() => onOpen()}>
          {t('research.library.reader.fullPdf')}
        </Button>
      </div>
      {!!file.failedPages.length && (
        <details className="text-xs text-[var(--color-text-secondary)]">
          <summary className="cursor-pointer focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]">
            {t('research.library.reader.missing', { count: file.failedPages.length })}
          </summary>
          <ScrollArea className="mt-1 max-h-20 tabular-nums">{file.failedPages.join(', ')}</ScrollArea>
        </details>
      )}
      {!readable ? (
        <EmptyState
          icon={<BookOpen size={18} strokeWidth={1.75} />}
          title={file.quality === 'scan' ? t('research.library.reader.scan') : t('research.library.reader.noText')}
        />
      ) : (
        <>
          <div className="grid min-w-0 gap-2 @[680px]:grid-cols-2">
            <form role="search" className="flex min-w-0 flex-wrap items-center gap-2" onSubmit={event => {
              event.preventDefault()
              if (query.trim()) setHistory([{ query: query.trim() }])
              else filter()
            }}>
              <SearchField
                size="sm" containerClassName="min-w-0 flex-1" value={query} maxLength={512}
                label={t('research.library.reader.query')} placeholder={t('research.library.reader.query')}
                clearLabel={t('common.clearSearch')}
                onChange={value => {
                  setQuery(value)
                  if (!value && request.query) filter()
                }}
              />
              <Button size="sm" type="submit" variant="secondary" disabled={!query.trim()}>{t('research.library.reader.search')}</Button>
              <Button size="sm" variant="ghost" onClick={clear}>{t('research.library.reader.clear')}</Button>
            </form>
            {request.query ? (
              <p role="status" className="self-center truncate text-xs text-[var(--color-text-secondary)]">
                {t('research.library.reader.resultsFor', { query: request.query })}
              </p>
            ) : (
              <form className="flex min-w-0 flex-wrap items-center gap-2" onSubmit={event => { event.preventDefault(); filter() }}>
                <SelectField
                  label={t('research.library.reader.section')} labelHidden size="sm"
                  containerClassName="min-w-0 flex-1" value={section} onChange={setSection}
                  options={[
                    { value: '', label: t('research.library.reader.allSections') },
                    ...file.sections.map(value => ({ value, label: sectionLabel(t, value) })),
                  ]}
                />
                <Input
                  aria-label={t('research.library.reader.page')} placeholder={pageHint} title={pageHint}
                  containerClassName="w-24" size="sm" type="number" min={1} max={file.pageCount} step={1}
                  value={page} onChange={event => setPage(event.target.value)}
                />
                <Button size="sm" type="submit" variant="secondary">{t('research.library.reader.apply')}</Button>
              </form>
            )}
          </div>
          <Passages
            key={JSON.stringify(request)} {...props} request={request}
            previous={history.length > 1 ? () => setHistory(history.slice(0, -1)) : undefined}
            restart={request.query && request.cursor ? () => setHistory([{ query: request.query }]) : undefined}
            advance={next => setHistory([...history, next])}
          />
        </>
      )}
    </div>
  )
}

export function PaperReader(props: ReaderProps) {
  const t = useTranslation()
  const { api: { signal }, file } = props
  const aborted = useSyncExternalStore(callback => {
    signal.addEventListener('abort', callback)
    return () => signal.removeEventListener('abort', callback)
  }, () => signal.aborted)
  if (aborted || file.revoked) return <ErrorState title={t('research.library.unavailable')} />
  return <ReaderSession key={file.sourceId + ':' + file.revision} {...props} />
}
