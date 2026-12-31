import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, BookOpen, Database, FilePlus2, FolderInput, GitCompareArrows, LibraryBig, ListChecks, Maximize2, MessageSquareText, Minimize2, PanelLeft, Power, RefreshCw, X } from 'lucide-react'
import { sessionsApi } from '@/api/sessions'
import { ResearchHeader } from '@/components/research/ResearchHeader'
import { researchSessionLabel } from '@/components/research/researchSession'
import { Button } from '@/components/ui/Button'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { EmptyState } from '@/components/ui/EmptyState'
import { ErrorState } from '@/components/ui/ErrorState'
import { IconButton } from '@/components/ui/IconButton'
import { LoadingState } from '@/components/ui/LoadingState'
import { Modal } from '@/components/ui/Modal'
import { useElementSize } from '@/hooks/useElementSize'
import { useTranslation, type TranslationKey } from '@/i18n'
import { useSessionStore } from '@/stores/sessionStore'
import { useUIStore } from '@/stores/uiStore'
import { CatalogPane, isLibraryEmpty } from '@/components/research/library/CatalogPane'
import { LibraryNavigator } from '@/components/research/library/LibraryNavigator'
import { PaperImport } from '@/components/research/library/PaperImport'
import { PaperDetails } from '@/components/research/library/PaperDetails'
import { LibraryTransfer } from '@/components/research/library/LibraryTransfer'
import { ComparisonView } from '@/components/research/library/ComparisonView'
import { OrganizePapers } from '@/components/research/library/OrganizePapers'
import { OriginalView } from '@/components/research/library/OriginalView'
import { usePaperDrop } from '@/components/research/library/usePaperDrop'
import type { LibraryLease } from '@/components/research/library/libraryLease'
import {
  libraryError, type LibraryApi, type CatalogFilter, type Catalog, type Detail,
  type Selection, type SourceSelection, type EvidenceRef,
} from '@/components/research/library/libraryApi'

type Props = {
  api: LibraryApi
  workDir: string
  onDisable?(): void
  onBack?(): void
  onChat?(selection: Selection): void
  onUseSelection?(selection: Selection): void
  onSelection?(selection: Selection): void
  subscribe?: LibraryLease['subscribe']
}

type Review = Pick<Selection, 'sessionId' | 'revision' | 'chatId' | 'picks'> & { api: LibraryApi; names: string[] }

function matches(value: Selection, review: Review | Selection) {
  return value.sessionId === review.sessionId && value.revision === review.revision &&
    value.picks.length === review.picks.length && value.picks.every((pick, i) => {
      const reviewed = review.picks[i]!
      return pick.id === reviewed.id && pick.sourceId === reviewed.sourceId &&
        pick.revision === reviewed.revision && pick.sourceRevision === reviewed.sourceRevision
    })
}

export function LibraryWorkspace({ api, workDir, onDisable, onBack, onChat, onSelection, onUseSelection, subscribe }: Props) {
  const t = useTranslation()
  const toast = useUIStore(s => s.addToast)
  const [measure, size] = useElementSize<HTMLDivElement>()
  const narrow = !!size && size.width < 760
  const showNavigator = !!size && size.width >= 1020
  const automatic = !onDisable
  const [state, setState] = useState<Selection>()
  const [page, setPage] = useState<Catalog>()
  const [filter, setFilter] = useState<CatalogFilter>({})
  const openResult = useRef<CatalogFilter>()
  const [jump, setJump] = useState<{ owner: Selection; pick: SourceSelection; tab: 'overview' | 'notes' }>()
  const [id, setId] = useState<string>()
  const [expanded, setExpanded] = useState(false)
  const readerOnly = !!id && !narrow && expanded
  const [dropped, setDropped] = useState<File[]>()
  const [labelsRevision, setLabelsRevision] = useState(0)
  const backButton = useRef<HTMLButtonElement>(null)
  const returnButton = useRef<HTMLButtonElement | null>(null)
  useLayoutEffect(() => {
    if (!narrow) returnButton.current = null
    else if (returnButton.current) {
      if (id) backButton.current?.focus()
      else {
        returnButton.current.focus()
        returnButton.current = null
      }
    }
  }, [narrow, id])
  const focusedId = useRef(id)
  useLayoutEffect(() => { focusedId.current = id }, [id])
  const [detail, setDetail] = useState<Detail>()
  const [revision, setRevision] = useState(0)
  const [error, setError] = useState<TranslationKey>()
  const [loadFailed, setLoadFailed] = useState<TranslationKey>()
  useLayoutEffect(() => {
    if (jump && (jump.owner !== state || jump.pick.id !== id || detail?.id === id || loadFailed)) setJump(undefined)
  }, [jump, state, id, detail, loadFailed])
  const [panel, setPanel] = useState<'import' | 'attach' | 'data' | 'chat' | 'comparison' | 'organize' | 'navigation' | 'selection'>()
  useEffect(() => {
    if (showNavigator && panel === 'navigation') setPanel(undefined)
  }, [showNavigator, panel])
  const [target, setTarget] = useState<Detail & { relinkSourceId?: string }>()
  const [original, setOriginal] = useState<{ sourceId: string; revision?: string; ref?: EvidenceRef }>()
  const [reviewed, setReviewed] = useState<Review>()
  const sharing = state && reviewed?.api === api && reviewed.sessionId === state.sessionId &&
    reviewed.revision === state.revision ? reviewed : undefined
  const [changing, setChanging] = useState(false)
  const [decide, setDecide] = useState<(approved: boolean) => void>()
  const pendingChat = useRef<Awaited<ReturnType<typeof sessionsApi.create>>>()
  const selectionEpoch = useRef(0)
  const mounted = useRef(true)
  const changingRef = useRef(false)
  const picks = state?.picks ?? []
  const activeRevision = state?.revision
  const query = filter.fullText && filter.query?.trim()
  const match = query && detail && page?.records.find(item => item.id === detail.id && item.revision === detail.revision)?.match
  const originalAllowed = !!original?.revision && picks.some(p =>
    p.sourceId === original.sourceId && p.sourceRevision === original.revision)

  const notify = useRef(onSelection)
  useLayoutEffect(() => { notify.current = onSelection }, [onSelection])
  useEffect(() => {
    if (state && !api.signal.aborted) notify.current?.(state)
  }, [state, api])

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  function closeReview() {
    setPanel(undefined)
    setReviewed(undefined)
  }

  useEffect(() => {
    api.signal.addEventListener('abort', closeReview, { once: true })
    return () => api.signal.removeEventListener('abort', closeReview)
  }, [api])

  // A new receipt or leaving this workspace invalidates an open decision.
  useEffect(() => () => decide?.(false), [decide, state])

  const refresh = useCallback((focus?: string) => {
    setPage(undefined)
    if (focus) setId(focus)
    setError(undefined)
    setLoadFailed(undefined)
    setRevision(r => r + 1)
  }, [])

  useEffect(() => subscribe?.(() => {
    // Another reader changed the selection. Withdraw stale file access before
    // fetching the latest catalog, even when the old request completes later.
    acknowledge(undefined)
    setId(undefined)
    setDetail(undefined)
    setOriginal(undefined)
    closeReview()
    refresh()
  }), [refresh, subscribe])

  function afterEdit(changedId: string) {
    if (focusedId.current === changedId) return refresh()
    // Refresh the catalog and selection without resetting another paper's editor.
    setLabelsRevision(n => n + 1)
    setFilter(current => ({ ...current }))
  }

  function filterCatalog(next: CatalogFilter) {
    openResult.current = undefined
    setExpanded(false)
    setId(undefined)
    setPage(undefined)
    setFilter(next)
  }

  // On a wide display use the reading pane immediately. Previewing an
  // edition never modifies the selection or grants access to the model.
  useEffect(() => {
    if (!size || narrow || id || !page?.records.length) return
    const selected = page.records.find(row => picks.some(p => p.id === row.id && p.revision === row.revision))
    // A duplicate import can select an older paper without moving it to page one.
    const fromChat = automatic && !Object.keys(filter).length ? picks[0]?.id : undefined
    setId(selected?.id ?? fromChat ?? page.records[0]!.id)
  }, [size, narrow, id, page, picks, automatic, filter])

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    const epoch = selectionEpoch.current
    setPage(undefined)
    setError(undefined)
    void Promise.all([api.state(), api.post<Catalog>('catalog', filter, signal)]).then(([next, catalog]) => {
      if (signal.aborted || api.signal.aborted) return
      if (selectionEpoch.current === epoch) acknowledge(next)
      if (!catalog.records.length && filter.offset && !catalog.incomplete) {
        setFilter({ ...filter, offset: 0 })
        return
      }
      setPage(catalog)
      if (openResult.current === filter) {
        openResult.current = undefined
        setId(catalog.records[0]?.id)
      }
    }).catch(cause => {
      if (signal.aborted || api.signal.aborted) return
      setError(libraryError(cause))
      if (epoch !== selectionEpoch.current) return
      acknowledge(undefined)
      setDetail(undefined)
      setOriginal(undefined)
      setPanel(undefined)
    })
    return () => controller.abort()
  }, [api, revision, filter])

  useEffect(() => {
    setDetail(undefined)
    setLoadFailed(undefined)
    if (!id || !activeRevision) return
    const controller = new AbortController()
    void api.get<Detail>(id, controller.signal).then(result => {
      if (!controller.signal.aborted) setDetail(result)
    }).catch(cause => {
      if (!controller.signal.aborted) setLoadFailed(libraryError(cause))
    })
    return () => controller.abort()
  }, [api, id, revision, activeRevision]) // A pick change alone should not reset a draft.

  function acknowledge(selection: Selection | undefined) {
    selectionEpoch.current++
    setState(selection)
  }

  async function change(next: SourceSelection[]) {
    if (changingRef.current || !state) return false
    if (next.length > 64) {
      toast({ type: 'error', message: t('research.library.selectionLimit') })
      return false
    }
    changingRef.current = true
    setChanging(true)
    try {
      if (state.chatId) {
        const approved = await new Promise<boolean>(resolve => setDecide(() => resolve))
        if (!mounted.current || api.signal.aborted) return false
        setDecide(undefined)
        if (!approved) return false
      }
      const epoch = selectionEpoch.current
      const selection = await api.choose(next)
      if (!mounted.current || api.signal.aborted) return false
      if (epoch !== selectionEpoch.current) {
        // A simultaneous import may have changed the live selection. A late
        // response cannot establish which write won or authorize a PDF.
        refresh()
        return false
      }
      acknowledge(selection)
      return true
    } catch (cause) {
      if (mounted.current) {
        toast({ type: 'error', message: t(libraryError(cause)) })
        refresh()
      }
      return false
    } finally {
      changingRef.current = false
      if (mounted.current) setChanging(false)
    }
  }

  async function reviewSelection(action: 'chat' | 'organize' | 'selection' | 'research') {
    if (!state || changingRef.current || !picks.length || api.signal.aborted) return
    changingRef.current = true
    setChanging(true)
    try {
      if (action === 'chat' && state.chatId) {
        // Stopping or deleting the chat leaves its library open. Never reopen
        // that tab from a cached pairing, or supersede a newer catalog receipt.
        const epoch = selectionEpoch.current
        const current = await api.state()
        if (!mounted.current || api.signal.aborted || epoch !== selectionEpoch.current) return
        acknowledge(current)
        if (current.chatId === state.chatId && matches(current, state)) onChat?.(current)
        else toast({ type: 'error', message: t('research.library.changed') })
        return
      }
      // Fetch only the labels for this exact grant, including off-page items.
      // Avoid presenting UUIDs as a substitute for reviewable document names.
      const epoch = selectionEpoch.current
      const review = await api.post<{ sourceId: string; title?: string; file?: string }[]>('review', { expectedPicks: picks })
      if (!mounted.current || api.signal.aborted || epoch !== selectionEpoch.current) return
      if (review.length !== picks.length || review.some((r, i) => r.sourceId !== picks[i]?.sourceId)) {
        toast({ type: 'error', message: t('research.library.changed') })
        refresh()
        return
      }
      if (action === 'research') {
        const current = await api.state()
        if (!mounted.current || api.signal.aborted || epoch !== selectionEpoch.current) return
        acknowledge(current)
        if (!current.chatId && matches(current, state)) onUseSelection?.(current)
        else toast({ type: 'error', message: t('research.library.changed') })
        return
      }
      const names = review.map(({ title, file }, i) => {
        const pick = picks[i]!
        const revision = (pick.sourceRevision ?? pick.revision).slice(0, 10)
        return [title, file || t('research.library.metadata'), revision].filter(Boolean).join(' · ')
      })
      setReviewed({ api, sessionId: state.sessionId, revision: state.revision, chatId: state.chatId, picks, names })
      setPanel(action)
    } catch (cause) {
      if (!mounted.current || api.signal.aborted) return
      toast({ type: 'error', message: t(libraryError(cause)) })
      refresh()
    } finally {
      changingRef.current = false
      if (mounted.current) setChanging(false)
    }
  }

  async function chat() {
    if (!onChat || !state || !sharing || changingRef.current) return
    changingRef.current = true
    setChanging(true)
    try {
      if (state.chatId || !matches(state, sharing)) {
        toast({ type: 'error', message: t('research.library.changed') })
        return
      }
      // Creation must not activate the target before the server binds it.
      // Check the grant again on explicit retries, including lost receipts.
      const active = () => mounted.current && !api.signal.aborted
      let selection = await api.state()
      if (!active()) return
      if (!matches(selection, sharing) || selection.chatId && selection.chatId !== pendingChat.current?.sessionId) {
        acknowledge(selection)
        toast({ type: 'error', message: t('research.library.changed') })
        return
      }

      const target = pendingChat.current ?? await sessionsApi.create({ workDir, agentProfile: 'standard', permissionMode: 'default' }, { signal: api.signal, pinServer: true })
      if (!active()) return
      pendingChat.current = target
      if (!selection.chatId) {
        try {
          selection = await api.chat(target.sessionId, sharing.picks)
        } catch (cause) {
          if (!active()) return
          // The request might have committed. Never create another chat or
          // discard a potentially live one based on a transport error.
          selection = await api.state()
          if (!active()) return
          if (!selection.chatId) {
            acknowledge(selection)
            throw cause
          }
        }
      }
      if (!active()) return
      acknowledge(selection)
      if (selection.chatId !== target.sessionId || !matches(selection, sharing)) {
        toast({ type: 'error', message: t('research.library.changed') })
        return
      }
      pendingChat.current = undefined
      const now = new Date().toISOString()
      const directory = target.workDir ?? workDir
      useSessionStore.getState().hydrateHistoricalSessions([{
        id: target.sessionId, title: t('research.library.chat'), createdAt: now, modifiedAt: now, messageCount: 0,
        workDir: directory, projectRoot: directory, workDirExists: true, projectPath: '',
        agentProfile: 'standard', permissionMode: 'default',
      }])
      onChat(selection)
    } catch (cause) {
      if (mounted.current && !api.signal.aborted) toast({ type: 'error', message: t(libraryError(cause)) })
    } finally {
      changingRef.current = false
      if (mounted.current) {
        setChanging(false)
        closeReview()
      }
    }
  }

  function organized({ total, changedIds }: { total: number; changedIds: string[] }) {
    if (!sharing || api.signal.aborted) return
    closeReview()
    const changed = new Set(changedIds)
    if (changed.size) {
      // Stop offering the revoked chat and editions while the catalog reloads.
      selectionEpoch.current++
      setState(current => current && matches(current, sharing)
        ? { ...current, chatId: undefined, picks: current.picks.filter(p => !changed.has(p.id)) }
        : current)
    }
    toast({ type: 'success', message: t('research.library.organized', { changed: changed.size, count: total }) })
    if (focusedId.current && changed.has(focusedId.current)) refresh()
    else {
      setLabelsRevision(n => n + 1)
      setFilter(previous => ({ ...previous }))
    }
  }

  function showImport(attach?: Detail & { relinkSourceId?: string }, files?: File[]) {
    setTarget(attach)
    setDropped(files)
    setPanel(attach ? 'attach' : 'import')
  }

  const selectionReady = !!state && !changing
  const empty = isLibraryEmpty({ catalog: page, filter, picks, currentId: id })
  const hideCatalog = (narrow && !!id) || readerOnly
  const canDrop = selectionReady && !panel && !original && !decide && !api.signal.aborted
  const drop = usePaperDrop(canDrop, files => showImport(undefined, files))
  const showDetail = !!id || (!narrow && (!page || !!page.records.length))
  const navigator = <LibraryNavigator api={api} filter={filter} revision={revision + labelsRevision} onFilter={next => {
    setPanel(undefined)
    filterCatalog(next)
  }} />
  const back = onBack && (
    <Button variant={empty ? 'primary' : 'secondary'} size={empty ? 'md' : 'base'} onClick={onBack}
      icon={<ArrowLeft size={15} strokeWidth={1.75} aria-hidden="true" />}>
      {t('research.library.backToResearch')}
    </Button>
  )
  const useSelection = onUseSelection && !!picks.length && (
    <Button size="sm" variant="inverse" disabled={changing || !!state?.chatId}
      onClick={() => void reviewSelection('research')} icon={<MessageSquareText size={14} strokeWidth={1.75} />}>
      {t('research.library.useSelection')}
    </Button>
  )
  const disable = onDisable && <IconButton size="md" label={t('research.library.disable')}
    icon={<Power size={16} strokeWidth={1.75} />} hoverTone="danger" onClick={onDisable} />
  const importButton = (
    <Button size={empty ? 'md' : 'base'} variant={automatic ? 'secondary' : 'primary'} disabled={!selectionReady} onClick={() => showImport()}
      icon={<FilePlus2 size={16} strokeWidth={1.75} aria-hidden="true" />}>{t('research.library.import')}</Button>
  )
  return (
    <div {...drop.events} data-library-workspace="" className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      {drop.dragging && <div className="pointer-events-none absolute inset-2 z-[var(--z-raised)] flex items-center justify-center gap-3 rounded-[var(--radius-xl)] border border-dashed border-[var(--color-brand)] bg-[var(--color-brand-soft)] p-6 text-center text-sm font-medium text-[var(--color-on-brand-soft)]">
        <FilePlus2 size={22} strokeWidth={1.75} aria-hidden="true" />
        {t('research.library.ingest.drop')}
      </div>}
      {narrow && id ? (
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--color-border)] px-3 py-2">
          <Button ref={backButton} size="base" variant="ghost" onClick={() => setId(undefined)}
            icon={<ArrowLeft size={14} strokeWidth={1.75} />}>{t('research.library.back')}</Button>
          {useSelection || back || disable}
        </header>
      ) : <ResearchHeader icon={LibraryBig} title={t('research.library.title')}
        scope={automatic ? t('research.library.projectLibrary', { path: workDir }) : state ? researchSessionLabel(state.sessionId, workDir) : workDir}>
        {!empty && <>
          {back}
          {readerOnly && useSelection}
          {!showNavigator && !readerOnly && <IconButton size="md" label={t('research.library.navigator')} icon={<PanelLeft size={16} strokeWidth={1.75} />}
            onClick={() => setPanel('navigation')} disabled={!selectionReady} />}
          {id && !narrow && <IconButton size="md" pressed={readerOnly}
            label={t(readerOnly ? 'research.library.showList' : 'research.library.expand')}
            icon={readerOnly ? <Minimize2 size={16} strokeWidth={1.75} /> : <Maximize2 size={16} strokeWidth={1.75} />}
            onClick={() => setExpanded(!readerOnly)} />}
          {importButton}
          <IconButton size="md" label={t('research.library.data')} icon={<Database size={16} strokeWidth={1.75} />}
            onClick={() => setPanel('data')} disabled={!selectionReady} />
        </>}
        <IconButton size="md" label={t('research.library.refresh')} icon={<RefreshCw size={16} strokeWidth={1.75} />} onClick={() => refresh()} />
        {disable}
      </ResearchHeader>}
      {!hideCatalog && state && picks.length > 0 && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-[var(--color-border)] bg-[var(--color-surface-container-low)] px-4 py-2">
          <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
            <Button size="sm" variant="ghost" icon={<ListChecks size={15} strokeWidth={1.75} />} disabled={changing}
              onClick={() => void reviewSelection('selection')}>
              <span aria-live="polite" className="tabular-nums">{t('research.library.selected', { count: picks.length })}</span>
            </Button>
            <IconButton size="sm" icon={<X size={14} strokeWidth={1.75} />} label={t('research.library.clearSelection')}
              onClick={() => void change([])} disabled={changing} />
            {state.chatId && <span className="max-w-[36ch] text-xs leading-4 text-[var(--color-text-secondary)]">{t('research.library.linked')}</span>}
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <Button size="sm" variant="secondary" disabled={changing} onClick={() => void reviewSelection('organize')}
              icon={<FolderInput size={14} strokeWidth={1.75} />}>{t('research.library.organize')}</Button>
            <Button size="sm" variant="secondary" disabled={changing} onClick={() => setPanel('comparison')}
              icon={<GitCompareArrows size={14} strokeWidth={1.75} />}>{t('research.library.compare')}</Button>
            {useSelection}
            {onChat && <Button size="sm" variant="inverse" disabled={changing} onClick={() => void reviewSelection('chat')}
              icon={<MessageSquareText size={14} strokeWidth={1.75} />}>
              {t(state.chatId ? 'research.library.return' : 'research.library.chat')}
            </Button>}
          </div>
        </div>
      )}
      {error ? (
        <div className="flex flex-col items-start gap-2 p-3">
          <ErrorState title={t(error)} onRetry={() => refresh()} retryLabel={t('common.retry')} />
          {!!Object.keys(filter).length && (
            <Button variant="secondary" size="sm" onClick={() => { setId(undefined); setFilter({}) }}>
              {t('research.library.reset')}
            </Button>
          )}
        </div>
      ) : !state ? <LoadingState label={t('common.loading')} />
        : empty ? (
          <div className="scrollbar-autohide flex min-h-0 flex-1 overflow-auto">
            <EmptyState className="m-auto w-full max-w-[480px]" variant="plain" size="lg" headingLevel={2}
              icon={<LibraryBig size={22} strokeWidth={1.75} />} title={t('research.library.empty')}
              description={t(automatic ? 'research.library.researchHint' : 'research.library.emptyHint')}>
              <div className="mt-2 flex flex-wrap justify-center gap-2">
                {back}
                {importButton}
                <Button variant="secondary" size="md" icon={<Database size={16} strokeWidth={1.75} aria-hidden="true" />}
                  disabled={!selectionReady} onClick={() => setPanel('data')}>{t('research.library.data')}</Button>
              </div>
            </EmptyState>
          </div>
        ) : (
          <div ref={measure} className="flex min-h-0 min-w-0 flex-1">
            {showNavigator && <aside hidden={readerOnly} className="scrollbar-autohide w-[18%] min-w-[168px] max-w-[232px] shrink-0 overflow-y-auto border-r border-[var(--color-border)] bg-[var(--color-surface-container-low)] p-2">
              {navigator}
            </aside>}
            {/* Retain the catalog scroll position and keyboard target in the single-pane layout. */}
            <div hidden={hideCatalog} className={hideCatalog ? 'hidden' : showDetail
              ? 'flex min-h-0 w-[32%] min-w-[288px] max-w-[412px] flex-col border-r border-[var(--color-border)]'
              : 'flex min-h-0 min-w-0 flex-1 flex-col'}>
              <CatalogPane filter={filter} catalog={page} picks={picks} currentId={id} busy={changing}
                onFilter={filterCatalog}
                onFind={next => {
                  filterCatalog(next)
                  openResult.current = next
                }}
                onOpen={paperId => {
                  if (narrow && document.activeElement instanceof HTMLButtonElement) returnButton.current = document.activeElement
                  setId(paperId)
                }}
                onChange={change} onImport={() => showImport()} />
            </div>
            {showDetail && (
              <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                {!id && !page ? <LoadingState label={t('common.loading')} /> : !id ? (
                  <EmptyState className="m-auto max-w-[380px]" variant="plain" headingLevel={2} icon={<BookOpen size={20} strokeWidth={1.75} />}
                    title={t('research.library.chooseItem')} description={t('research.library.chooseHint')} />
                ) : loadFailed ? <ErrorState title={t(loadFailed)} onRetry={() => refresh()} retryLabel={t('common.retry')} />
                  : !detail || detail.id !== id ? <LoadingState label={t('common.loading')} />
                  : (
                    <PaperDetails key={detail.id} api={api} paper={detail} picks={picks} busy={changing} onChange={change} onFilter={filterCatalog}
                      openView={jump && jump.owner === state && jump.pick.id === detail.id && jump.pick.revision === detail.revision ? jump : undefined}
                      match={match && query ? { ...match, query } : undefined}
                      onAttach={relinkSourceId => showImport(relinkSourceId ? { ...detail, relinkSourceId } : detail)}
                      onUpdated={() => afterEdit(detail.id)} onNavigate={setId}
                      onRemove={() => { setId(undefined); setExpanded(false); refresh() }}
                      onOriginal={(sourceId, ref) => setOriginal({
                        sourceId, ref, revision: ref?.revision ?? detail.attachments.find(a => a.sourceId === sourceId)?.revision,
                      })} />
                  )}
              </div>
            )}
          </div>
        )}
      {panel === 'navigation' && !showNavigator &&
        <Modal open width={420} title={t('research.library.navigator')} onClose={() => setPanel(undefined)}>{navigator}</Modal>}
      {panel === 'selection' && sharing && state && (
        <Modal open title={t('research.library.selected', { count: sharing.picks.length })} onClose={closeReview}>
          {!matches(state, sharing) ? <ErrorState title={t('research.library.changed')} /> :
            <div className="flex flex-col gap-1">
              {sharing.picks.map((pick, index) => (
                <div key={pick.sourceId} className="flex min-w-0 items-center gap-2">
                  <button type="button" className="min-w-0 flex-1 rounded-[var(--radius-md)] p-2 text-left text-[13px] leading-5 [overflow-wrap:anywhere] hover:bg-[var(--color-surface-hover)] focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]"
                    onClick={() => { closeReview(); setId(pick.id) }}>{sharing.names[index]}</button>
                  <IconButton size="sm" icon={<X size={14} strokeWidth={1.75} />}
                    label={t('research.library.unselectItem', { name: sharing.names[index]! })} disabled={changing}
                    onClick={() => { closeReview(); void change(picks.filter(p => p.sourceId !== pick.sourceId)) }} />
                </div>
              ))}
            </div>}
        </Modal>
      )}
      {(panel === 'import' || panel === 'attach') &&
        <PaperImport api={api} target={target} initialFiles={dropped} onClose={() => { setPanel(undefined); setDropped(undefined) }}
          onImported={paperId => { setFilter({}); refresh(paperId ?? target?.id) }} />}
      {panel === 'data' &&
        <LibraryTransfer api={api} picks={picks} total={page?.total} onClose={() => setPanel(undefined)}
          onInspect={entry => { setPanel(undefined); setId(entry) }} onUpdated={() => refresh()} />}
      {panel === 'comparison' &&
        <ComparisonView api={api} picks={picks} onClose={() => setPanel(undefined)}
          onOpen={(pick, tab) => {
            if (!state || changing || api.signal.aborted || !state.picks.includes(pick)) return
            setPanel(undefined)
            setJump({ owner: state, pick, tab })
            setId(pick.id)
          }}
          onOriginal={ref => setOriginal({ ref, sourceId: ref.sourceId, revision: ref.revision })} />}
      <ConfirmDialog open={!!decide} onClose={() => decide?.(false)} onConfirm={() => decide?.(true)}
        title={t('research.library.endSharingTitle')} body={t('research.library.endSharingBody')}
        cancelLabel={t('common.cancel')} confirmLabel={t('research.library.endSharing')} />
      {panel === 'organize' && sharing && state &&
        <OrganizePapers api={api} picks={sharing.picks} names={sharing.names} linked={!!sharing.chatId}
          current={matches(state, sharing) && state.chatId === sharing.chatId}
          onClose={closeReview} onApplied={organized} />}
      <ConfirmDialog open={panel === 'chat' && !!sharing} onClose={closeReview} onConfirm={chat}
        title={t('research.library.chat')} body={(
          <>
            {t('research.library.chatConsent', { count: sharing?.picks.length ?? 0 })}
            <span className="scrollbar-autohide mt-3 block max-h-48 overflow-auto">
              {sharing?.picks.map((pick, index) => (
                <span className="block break-words py-0.5 text-xs" key={pick.sourceId}>{sharing.names[index]}</span>
              ))}
            </span>
          </>
        )}
        cancelLabel={t('common.cancel')} confirmLabel={t('research.library.newChat')} confirmVariant="primary" loading={changing} />
      {original && <OriginalView api={api} authorized={originalAllowed} sourceId={original.sourceId} evidence={original.ref} onClose={() => setOriginal(undefined)} />}
    </div>
  )
}
