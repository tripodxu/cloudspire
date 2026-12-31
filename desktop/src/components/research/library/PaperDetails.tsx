import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { BookOpen, Link2, NotebookPen, Pencil, Star, Trash2 } from 'lucide-react'
import { ApiError } from '@/api/client'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { ErrorState } from '@/components/ui/ErrorState'
import { IconButton } from '@/components/ui/IconButton'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { SelectField } from '@/components/ui/SelectField'
import { useTranslation, type TranslationKey } from '@/i18n'
import { useUIStore } from '@/stores/uiStore'
import { statuses } from './CatalogPane'
import { PaperAttachments } from './PaperAttachments'
import { PaperEditor } from './PaperEditor'
import { NoteByline, NoteSourceLink, PaperNotes } from './PaperNotes'
import { PaperReader, type ReaderHistory } from './PaperReader'
import { usePaperHistory } from './usePaperHistory'
import {
  assertNoteReceipt, assertPaperReceipt, libraryError, pickOf, requestId, titleOf, type Attachment, type Detail, type Entry, type EvidenceRef,
  type CatalogFilter, type LibraryApi, type SourceSelection, type Verified,
} from './libraryApi'

type Props = {
  paper: Detail
  openView?: { tab: 'overview' | 'notes'; pick: SourceSelection }
  match?: NonNullable<Entry['match']> & { query: string }
  api: LibraryApi
  busy: boolean
  picks: SourceSelection[]
  onChange(next: SourceSelection[]): Promise<boolean>
  onFilter?(next: CatalogFilter): void
  onUpdated(): void
  onNavigate(id: string): void
  onAttach(relinkSourceId?: string): void
  onOriginal(sourceId: string, ref?: EvidenceRef): void
  onRemove(): void
}

type Confirmation = { title: string; body: string; run(): Promise<unknown>; danger?: boolean; removing?: boolean }
const typeFields = ['authors', 'year', 'journal', 'conference', 'doi', 'arxiv', 'url', 'keywords', 'volume', 'issue', 'pages', 'publisher', 'isbn', 'issn'] as const
const historyFields = ['title', ...typeFields, 'abstract', 'kind', 'citeKey', 'source'] as const
const groups = ['folder', 'collections', 'categories', 'topics', 'methods', 'datasets', 'experiments', 'repositories', 'questions', 'review'] as const
type Tab = 'overview' | 'read' | 'notes' | 'edit'

export function PaperDetails({ paper, openView, match, api, picks, busy, onChange, onUpdated, onNavigate, onAttach, onOriginal, onRemove, onFilter }: Props) {
  const t = useTranslation()
  function fieldLabel(key: typeof historyFields[number] | 'edition') {
    if (key === 'title') return t('research.library.citationTitle')
    if (key === 'abstract' || key === 'edition') return t(`research.library.${key}`)
    return t(`research.library.field.${key}`)
  }
  function sourceLabel(origin: string) {
    switch (origin) {
      case 'identifier': case 'user': case 'previous': case 'legacy':
        return t(`research.library.source.${origin}`)
      case 'crossref': return 'Crossref'
      case 'arxiv': return 'arXiv'
      case 'zotero': return 'Zotero'
      case 'bibtex': return 'BibTeX'
      case 'ris': return 'RIS'
      case 'pdf': return 'PDF'
      default: return origin
    }
  }
  const toast = useUIStore(s => s.addToast)
  const [tab, setTab] = useState<Tab>('overview')
  const [mark, setMark] = useState<Verified>()
  const history = usePaperHistory(api, paper, 'alternatives')
  const [saving, setSaving] = useState(false)
  const [confirm, setConfirm] = useState<Confirmation>()
  const [error, setError] = useState<TranslationKey>()
  const { id, citation, labels, revision } = paper
  const title = titleOf(paper) || t('research.library.untitled')
  const abstractSource = paper.provenance.abstract ?? citation.source
  const recent = tab === 'overview' && !api.signal.aborted
    ? paper.notes.slice(-20).reverse().filter(note => note.links.length).slice(0, 3) : []
  const byline = [citation.authors?.join('、'), citation.year, citation.journal || citation.conference].filter(Boolean).join(' · ')
  // A chat import can select several files for the same edition. Reading one
  // must not change that selection or silently switch PDFs if it is removed.
  const [reading, setReading] = useState<SourceSelection>()
  useLayoutEffect(() => {
    if (!openView || api.signal.aborted || !picks.includes(openView.pick)) return
    const { pick, tab } = openView
    if (pick.id !== id || pick.revision !== revision) return
    setReading(pick.sourceRevision ? pick : undefined)
    setTab(tab)
  }, [openView, api.signal, id, revision, picks])
  const available = paper.attachments.filter(a => !a.revoked)
  const selected = available.filter(a => picks.some(p => p.id === id && p.revision === revision &&
    p.sourceId === a.sourceId && p.sourceRevision === a.revision))
  const file = reading ? selected.find(a => reading.id === id && reading.revision === revision &&
    reading.sourceId === a.sourceId && reading.sourceRevision === a.revision) : selected[0]
  const direct = !picks.some(p => p.id === id) && available.length === 1 ? available[0] : undefined
  const readable = file ?? direct
  const hit = match && paper.attachments.find(a => !a.revoked && a.sourceId === match.sourceId &&
    a.revision === match.revision && match.page > 0 && match.page <= a.pageCount)
  // Keep submitted requests across tab changes. Never retain a quote, PDF
  // or grant in the history, and discard it on loss of the reviewed file.
  const [resume, setResume] = useState<{ key: string; scope: string; signal: AbortSignal; history: ReaderHistory }>()
  const readerKey = file && JSON.stringify([id, revision, file.sourceId, file.revision])
  // A search cursor is bound to the entire selection, even for one PDF.
  const scope = JSON.stringify(picks)
  const historyForFile = resume && readerKey === resume.key && resume.signal === api.signal && !api.signal.aborted
    ? resume.history : undefined
  const restart = historyForFile?.some(entry => entry.cursor) && scope !== resume?.scope
  const currentHistory = restart ? historyForFile?.slice(0, 1) : historyForFile
  const activeMark = !api.signal.aborted && file && mark?.ref.sourceId === file.sourceId &&
    mark.ref.revision === file.revision ? mark : undefined
  useEffect(() => {
    if (resume && !currentHistory) setResume(undefined)
    else if (resume && restart && currentHistory) setResume({ ...resume, scope, history: currentHistory })
    if (mark && !activeMark) setMark(undefined)
    if (reading && !file) setReading(undefined)
    if (tab === 'read' && !file) setTab('overview')
  }, [mark, activeMark, tab, file, reading, resume, currentHistory, restart, scope])
  // Choosing a file can outlive this tab or edition while the catalog stays open.
  const view = useRef(0)
  useLayoutEffect(() => () => { view.current++ }, [api, id, revision, tab])
  const disabled = busy || saving || api.signal.aborted
  const intent = () => ({ requestId: requestId(), expectedRevision: revision })

  async function commit(run: Confirmation['run'], removing = false) {
    if (disabled) return false
    setSaving(true)
    setError(undefined)
    try {
      const result = await run()
      if (api.signal.aborted) return false
      if (result && typeof result === 'object' && 'conflict' in result && result.conflict) {
        toast({ type: 'info', message: t('research.library.lookupConflict') })
      } else {
        toast({ type: 'success', message: t('research.library.saved') })
      }
      if (removing) onRemove()
      else onUpdated()
      return true
    } catch (cause) {
      if (api.signal.aborted) return false
      if (cause instanceof ApiError && cause.status === 429) {
        const delay = Number((cause.body as { retryAfterMs?: unknown } | null)?.retryAfterMs)
        if (delay > 0) toast({ type: 'error', message: t('research.library.retryIn', { seconds: Math.ceil(delay / 1000) }) })
      }
      setError(libraryError(cause))
      return false
    } finally {
      setSaving(false)
      setConfirm(undefined)
    }
  }

  function savePaper(body: unknown) {
    return commit(async () => assertPaperReceipt(await api.update(id, body), id))
  }

  function commitNote(run: Confirmation['run'], noteId?: string) {
    return commit(async () => assertNoteReceipt(await run(), id, noteId))
  }

  async function read(attachment: Attachment, pdf: boolean, ref?: EvidenceRef) {
    const requestedView = view.current
    if (!selected.includes(attachment) && !await onChange([...picks.filter(p => p.id !== id), pickOf(paper, attachment)])) return
    if (api.signal.aborted || requestedView !== view.current) return
    if (pdf) onOriginal(attachment.sourceId, ref)
    else {
      setReading(pickOf(paper, attachment))
      setTab('read')
    }
  }

  function verify(ref: EvidenceRef) {
    const match = paper.attachments.find(a => !a.revoked && a.sourceId === ref.sourceId)
    if (match && match !== file && match.revision === ref.revision) {
      void read(match, true, ref)
      return
    }
    onOriginal(ref.sourceId, ref)
  }

  function enrich(provider: 'crossref' | 'arxiv') {
    const remote = provider === 'crossref' ? 'Crossref' : 'arXiv'
    const value = provider === 'crossref' ? citation.doi : citation.arxiv
    if (!value) return
    setConfirm({
      title: t('research.library.enrich', { remote }),
      body: t('research.library.networkConsent', { remote, value }),
      async run() {
        const result = await api.post<{ status: string; conflict?: boolean }>(id + '/enrich', { ...intent(), provider, network: true })
        if (result.status !== 'ok') throw new ApiError(result.status === 'not-found' ? 404 : 503, 'Unavailable')
        return result
      },
    })
  }

  return (
    <>
      <div className="flex shrink-0 flex-col gap-2 border-b border-[var(--color-border)] px-5 pt-4">
        <div className="flex items-start gap-1">
          <div className="min-w-0 flex-1 pr-2">
            <h2 dir="auto" title={title} className="line-clamp-2 select-text text-[18px] font-semibold leading-6 [overflow-wrap:anywhere]">{title}</h2>
            {byline && <p dir="auto" title={byline} className="mt-1 truncate select-text text-xs leading-5 text-[var(--color-text-secondary)]">{byline}</p>}
          </div>
          <IconButton label={t('research.library.favorite')} pressed={labels.favorite} disabled={disabled || tab === 'edit'}
            icon={<Star size={16} strokeWidth={1.75} fill={labels.favorite ? 'currentColor' : 'none'} />} onClick={() => {
              void savePaper({ ...intent(), labels: { favorite: !labels.favorite } })
            }} />
          <IconButton icon={<Trash2 size={16} strokeWidth={1.75} />} label={t('research.library.delete')} hoverTone="danger" disabled={disabled}
            onClick={() => setConfirm({
              title: t('research.library.delete'), body: t('research.library.deleteHint'), danger: true, removing: true,
              run: () => api.remove(id, intent()),
            })} />
        </div>
        {tab !== 'read' && <div className="scrollbar-autohide flex items-center gap-1.5 overflow-x-auto text-xs text-[var(--color-text-secondary)] [&>*]:shrink-0">
          <Badge size="xs">{t(`research.library.${paper.edition}`)}</Badge>
          {tab === 'overview' ? <SelectField size="sm" labelHidden label={t('research.library.status')} disabled={disabled}
            value={labels.status} options={statuses.map(value => ({ value, label: t(`research.library.${value}`) }))}
            onChange={status => {
              if (status !== labels.status) void savePaper({ ...intent(), labels: { status } })
            }} /> : <Badge tone={labels.status === 'read' ? 'success' : labels.status === 'reading' ? 'info' : 'neutral'} size="xs">
            {t(`research.library.${labels.status}`)}
          </Badge>}
          {labels.tags.slice(0, 6).map(tag => onFilter && tab === 'overview'
            ? <Button key={tag} size="xs" variant="tonal" title={tag} disabled={disabled}
              aria-label={t('research.library.filterBy', { field: t('research.library.tag'), value: tag })}
              onClick={() => onFilter({ tag })}><span className="max-w-[144px] truncate">{tag}</span></Button>
            : <Badge size="xs" key={tag} className="max-w-[160px] truncate">{tag}</Badge>)}
        </div>}
        <div className="scrollbar-autohide overflow-x-auto">
          <SegmentedControl<Tab> label={t('research.library.views')} appearance="underline" value={tab} size="sm" onChange={next => {
            if (next === 'read' && readable) void read(readable, false)
            else setTab(next)
          }}
            items={[
              { value: 'overview', label: t('research.library.details') },
              { value: 'read', label: t(direct ? 'research.library.selectRead' : 'research.library.readingTab'), icon: <BookOpen size={14} strokeWidth={1.75} />,
                disabled: !!direct && disabled || !readable?.count && readable?.quality !== 'scan' },
              { value: 'notes', label: t('research.library.notes', { count: paper.noteCount ?? paper.notes.length }), icon: <NotebookPen size={14} strokeWidth={1.75} /> },
              { value: 'edit', label: t('research.library.edit'), icon: <Pencil size={13} strokeWidth={1.75} /> },
            ]} />
        </div>
      </div>
      {error && <ErrorState size="sm" title={t(error)} />}
      {tab === 'read' && file && readerKey ? (
        <PaperReader key={readerKey + scope} api={api} file={file} initialQuery={file === hit ? match?.query : undefined}
          history={currentHistory} onHistory={history => setResume({ key: readerKey, scope, signal: api.signal, history })}
          onAnnotate={value => { setMark(value); setTab('notes') }}
          onOpen={ref => onOriginal(file.sourceId, ref)} />
      ) : (
        <div key={tab} className="scrollbar-autohide min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {tab === 'edit' ? (
            <PaperEditor paper={paper} signal={api.signal} busy={disabled} onSave={savePaper}
              onCancel={() => { setError(undefined); setTab('overview') }} />
          ) : tab === 'notes' ? (
            <PaperNotes key={id} paper={paper} selected={file?.sourceId} picks={picks} api={api}
              busy={disabled} mark={activeMark} onClear={() => setMark(previous => previous === activeMark ? undefined : previous)} onVerify={verify}
              onResetError={() => setError(undefined)}
              onSave={body => commitNote(() => api.post(id + '/notes', body))}
              onEdit={(noteId, body) => commitNote(() => api.update(id + '/notes/' + noteId, body), noteId)}
              onRemove={noteId => setConfirm({
                title: t('research.library.removeNote'), body: t('research.library.removeNoteHint'), danger: true,
                run: () => api.post(id + '/notes/' + noteId, intent()),
              })} />
          ) : (
            <div className="mx-auto flex min-w-0 max-w-[800px] flex-col gap-5">
              {citation.abstract && <section className="space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-[13px] font-semibold">{t('research.library.abstract')}</h3>
                  {(abstractSource === 'crossref' || abstractSource === 'arxiv') && <>
                    <Badge size="xs">{sourceLabel(abstractSource)}</Badge>
                    <span className="text-xs text-[var(--color-text-secondary)]">{t('research.library.abstractLead')}</span>
                  </>}
                </div>
                <p dir="auto" className="select-text whitespace-pre-wrap text-sm leading-6 [overflow-wrap:anywhere]">{citation.abstract}</p>
              </section>}
              <PaperAttachments api={api} error={error} files={paper.attachments} onAdd={onAttach} selected={selected.map(a => a.sourceId)} busy={disabled}
                match={hit && match ? { file: hit, page: match.page } : undefined}
                onRead={(a, pdf) => void read(a, pdf)}
                onReparse={(a, options) => commit(() => api.post('reparse', { ...intent(), sourceId: a.sourceId, options }))}
                onRevoke={a => setConfirm({
                  title: t('research.library.revoke'), body: t('research.library.revokeHint'), danger: true,
                  run: () => api.post(id + '/revoke/' + a.sourceId, intent()),
                })} />
              {!!recent.length && <section aria-label={t('research.library.linkedNotes')} className="border-t border-[var(--color-border)] pt-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-[13px] font-semibold">{t('research.library.linkedNotes')}</h3>
                  <Button size="sm" variant="link" icon={<NotebookPen size={14} strokeWidth={1.75} />} onClick={() => setTab('notes')}>
                    {t('research.library.openNotes')}
                  </Button>
                </div>
                <ul className="divide-y divide-[var(--color-border)]">
                  {recent.map(note => <li key={note.id} className="space-y-2 py-2.5">
                    <div className="flex items-center gap-2 text-xs text-[var(--color-text-secondary)]">
                      <NoteByline note={note} />
                    </div>
                    <p dir="auto" className="line-clamp-3 select-text whitespace-pre-wrap text-[13px] leading-5 [overflow-wrap:anywhere]">{note.text}</p>
                    <div className="flex flex-wrap gap-1.5">
                      {note.links.slice(0, 3).map((link, index) => (
                        <NoteSourceLink key={link.ref.digest + index} link={link} paper={paper} selected={file?.sourceId} busy={disabled} onVerify={verify} />
                      ))}
                    </div>
                  </li>)}
                </ul>
              </section>}
              <section className="flex flex-col gap-2 border-t border-[var(--color-border)] pt-4">
                <h3 className="text-[13px] font-semibold">{t('research.library.bibliography')}</h3>
                <dl className="grid select-text grid-cols-[minmax(72px,22%)_minmax(0,1fr)] gap-x-3 gap-y-2 text-[13px] leading-5">
                  {typeFields.map(key => citation[key] != null && (
                    <div className="contents" key={key}>
                      <dt className="text-[var(--color-text-secondary)]">{t(`research.library.field.${key}`)}</dt>
                      <dd className="min-w-0 break-words [overflow-wrap:anywhere]">
                        {Array.isArray(citation[key]) ? citation[key].join(' · ') : citation[key]}
                      </dd>
                    </div>
                  ))}
                </dl>
                <div className="flex flex-wrap gap-2">
                  {citation.doi && <Button size="sm" variant="secondary" disabled={disabled} onClick={() => enrich('crossref')}>{t('research.library.enrich', { remote: 'Crossref' })}</Button>}
                  {citation.arxiv && <Button size="sm" variant="secondary" disabled={disabled} onClick={() => enrich('arxiv')}>{t('research.library.enrich', { remote: 'arXiv' })}</Button>}
                </div>
                <details className="text-xs text-[var(--color-text-secondary)]">
                  <summary className="cursor-pointer rounded-[var(--radius-xs)] py-1 focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]">
                    {t('research.library.provenance', { count: history.total })}
                  </summary>
                  <div className="mt-2 space-y-2">
                    {[...historyFields, 'edition' as const].map(key => paper.provenance[key] && (
                      <div className="break-words" key={key}>{fieldLabel(key)} · {sourceLabel(paper.provenance[key]!)}</div>
                    ))}
                    {history.items.map((other, i) => (
                      <div className="border-t border-[var(--color-border)] py-2" key={history.total - i}>
                        <div>{sourceLabel(other.origin)} · {new Date(other.at).toLocaleString()}</div>
                        {historyFields.map(key => {
                          const value = other.citation[key]
                          return value != null && (
                            <div key={key} className="break-words">{fieldLabel(key)} · {Array.isArray(value) ? value.join(' · ') : value}</div>
                          )
                        })}
                      </div>
                    ))}
                    {history.error && <ErrorState size="sm" title={t(history.error)} />}
                    {history.more && (
                      <Button size="sm" variant="secondary" loading={history.loading} disabled={disabled} onClick={history.more}>
                        {t(history.error ? 'common.retry' : 'research.library.more')}
                      </Button>
                    )}
                  </div>
                </details>
              </section>
              <section className="flex flex-col gap-2 border-t border-[var(--color-border)] pt-4 text-[13px] leading-5">
                <h3 className="font-semibold">{t('research.library.classification')}</h3>
                <p>{t('research.library.scores', { rating: labels.rating, importance: labels.importance })}</p>
                {groups.map(key => {
                  const value = labels[key]
                  return value.length ? <p key={key} className="whitespace-pre-wrap break-words">
                    <span className="text-[var(--color-text-secondary)]">{t(`research.library.${key}`)} · </span>
                    {Array.isArray(value) ? value.join(' · ') : value}
                  </p> : null
                })}
              </section>
              {!!(paper.versions.length || paper.merges.length) && (
                <section className="flex flex-col gap-2 text-xs">
                  <h3 className="text-[13px] font-semibold">{t('research.library.versions')}</h3>
                  {paper.versions.map(v => (
                    <div key={v.id} className="flex flex-wrap items-center gap-1">
                      <Badge tone={v.sameWork ? 'info' : 'warning'} size="xs">{t(v.sameWork ? 'research.library.sameWork' : 'research.library.candidate')}</Badge>
                      <Button className="max-w-full" size="sm" variant="link" onClick={() => onNavigate(v.id)}>
                        <span className="truncate">{v.doi || v.arxiv || v.title || v.id}</span>
                      </Button>
                      {!v.sameWork && <Button size="sm" variant="secondary" icon={<Link2 size={13} strokeWidth={1.75} />}
                        disabled={disabled} onClick={() => setConfirm({
                          title: t('research.library.merge'), body: t('research.library.mergeHint'),
                          run: () => api.post('merge', { ...intent(), id, targetId: v.id, targetRevision: v.revision }),
                        })}>{t('research.library.merge')}</Button>}
                    </div>
                  ))}
                  {paper.merges.map(m => (
                    <div className="flex items-center gap-2" key={m.id}>
                      {new Date(m.at).toLocaleString()}
                      {m.undone ? t('research.library.undone') : <Button size="sm" disabled={disabled} variant="secondary"
                        onClick={() => void commit(() => api.post('undo', { mergeId: m.id, requestId: requestId() }))}>{t('common.undo')}</Button>}
                    </div>
                  ))}
                </section>
              )}
            </div>
          )}
        </div>
      )}
      {confirm && <ConfirmDialog open title={confirm.title} body={confirm.body} loading={saving}
        confirmLabel={confirm.title} cancelLabel={t('common.cancel')} confirmVariant={confirm.danger ? 'danger' : 'primary'}
        onClose={() => setConfirm(undefined)} onConfirm={() => { void commit(confirm.run, confirm.removing) }} />}
    </>
  )
}
