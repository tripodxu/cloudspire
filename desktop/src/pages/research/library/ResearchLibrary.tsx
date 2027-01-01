import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, BookOpenCheck, Files, LibraryBig, NotebookPen } from 'lucide-react'
import { ResearchStart } from '@/components/research/ResearchHeader'
import { researchSessionLabel } from '@/components/research/researchSession'
import { isSideChatSession } from '@/lib/sideChatSessions'
import { DirectoryPicker } from '@/components/composite/DirectoryPicker'
import { Button } from '@/components/ui/Button'
import { ErrorState } from '@/components/ui/ErrorState'
import { LoadingState } from '@/components/ui/LoadingState'
import { SelectField } from '@/components/ui/SelectField'
import { getDesktopHost } from '@/lib/desktopHost'
import { getBaseUrl } from '@/api/client'
import { connectionSignal } from '@/api/connectionScope'
import { sessionsApi } from '@/api/sessions'
import { useSessionStore } from '@/stores/sessionStore'
import { useServerConnectionStore } from '@/stores/serverConnectionStore'
import { expireSelectionScope } from '@/stores/selectionScope'
import { requireSelectionScope } from './selectionChat'
import { useTabStore } from '@/stores/tabStore'
import { useTranslation, type TranslationKey } from '@/i18n'
import { libraryError, localLibraryAvailable, type Selection } from '@/components/research/library/libraryApi'
import { acquireLibrary, type LibraryLease } from '@/components/research/library/libraryLease'
import { LibraryWorkspace } from '@/pages/research/library/LibraryWorkspace'
import { openPairedChat } from './pairedChat'

type Open = LibraryLease & { workDir: string; controller: AbortController }

type Props = {
  active: boolean
  sessionId: string | null
  withGitHub?: boolean
  autoEnable?: boolean
  onBack?: () => void
  onSelection?: (selection: Selection) => void
  onUseSelection?: (selection: Selection) => void
}

export default function ResearchLibrary(props: Props) {
  const { active, autoEnable, sessionId } = props
  const local = useServerConnectionStore(s => s.activeMode === 'local' && !s.switching) && getDesktopHost().isDesktop
  const session = useSessionStore(s => autoEnable && sessionId && !isSideChatSession(sessionId)
    ? s.sessions.find(item => item.id === sessionId && item.workDir && item.workDirExists !== false && !item.archived)
    : undefined)
  if (!autoEnable) return <ManualLibrary {...props} local={local} />
  if (!active || !local) return null
  // Never fall back to a different project when the originating session is
  // missing, archived, or still being restored from the session list.
  return <ChatLibrary key={JSON.stringify([sessionId, session?.workDir])} {...props} workDir={session?.workDir ?? undefined} />
}

function ChatLibrary({ sessionId, workDir, onBack, onSelection, onUseSelection }: Props & { workDir?: string }) {
  const t = useTranslation()
  const [lease, setLease] = useState<LibraryLease>()
  const [error, setError] = useState<TranslationKey>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!sessionId || !workDir) return
    const controller = new AbortController()
    const { signal } = controller
    setError(undefined)
    // StrictMode replays this effect before the first frame. Avoid a needless
    // open/close pair when the view has already been discarded.
    queueMicrotask(() => {
      if (signal.aborted) return
      void acquireLibrary(sessionId, signal).then(value => {
        if (signal.aborted) return
        setLease(value)
        void value.closed.then(() => {
          if (signal.aborted) return
          setLease(undefined)
          setError('research.library.changed')
        })
      }, cause => {
        if (!signal.aborted) setError(libraryError(cause))
      })
    })
    return () => controller.abort()
  }, [sessionId, workDir, attempt])
  return (
    <section aria-label={t('research.library.title')} className="absolute inset-0 z-[var(--z-raised)] flex min-h-0 min-w-0 flex-col overflow-hidden bg-[var(--color-surface)] text-[var(--color-text-primary)]">
      {lease && !lease.api.signal.aborted && workDir ? (
        <LibraryWorkspace api={lease.api} subscribe={lease.subscribe} workDir={workDir} onBack={onBack}
          onChat={selection => openPairedChat(selection, lease.api.signal, t('research.library.chat'))}
          onSelection={onSelection} onUseSelection={onUseSelection} />
      ) : (
        <div className="m-auto flex max-w-[480px] flex-col items-center gap-4 px-6">
          {error || !workDir ? <ErrorState title={t(error ?? 'research.library.unavailable')}
            onRetry={workDir ? () => setAttempt(n => n + 1) : undefined} retryLabel={t('common.retry')} />
            : <LoadingState label={t('common.loading')} />}
          {onBack && <Button variant="secondary" onClick={onBack} icon={<ArrowLeft size={15} strokeWidth={1.75} />}>
            {t('research.library.backToResearch')}
          </Button>}
        </div>
      )}
    </section>
  )
}

function ManualLibrary({ active, sessionId, withGitHub, local }: Props & { local: boolean }) {
  const t = useTranslation()
  const sessions = useSessionStore(s => s.sessions)
  const choices = useMemo(() => sessions.filter(s => s.workDir && s.workDirExists !== false &&
    !s.archived && !isSideChatSession(s.id)), [sessions])
  const [chosen, setChosen] = useState<string | undefined>()
  const [directory, setDirectory] = useState('')
  const created = useRef<{ id: string; workDir: string; base: string }>()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<TranslationKey>()
  const [opened, setOpened] = useState<Open>()
  const [unconfirmed, setUnconfirmed] = useState<Open>()
  const current = useRef<Open>()
  const closing = useRef<Open>()
  const opening = useRef<AbortController>()
  const pendingClose = useRef<Open>()
  const selected = choices.find(s => s.id === (chosen ?? sessionId)) ?? (chosen === undefined ? choices[0] : undefined)

  function chooseProject(id: string, path = '') {
    created.current = undefined
    setChosen(id)
    setDirectory(path)
  }

  const close = useCallback(async () => {
    opening.current?.abort()
    opening.current = undefined
    const value = current.current ?? closing.current
    if (value && pendingClose.current === value && !value.state.owner.aborted && value.base === getBaseUrl()) return
    current.current = undefined
    setOpened(undefined)
    setPending(false)
    if (!value) return
    if (value.state.chatId) expireSelectionScope(value.state.chatId, value.state.paperScope)
    value.controller.abort()
    // A restarted local server can have another port. The old receipt cannot
    // confirm closure there, even when the user retries or leaves this page.
    if (value.state.owner.aborted || value.base !== getBaseUrl()) {
      closing.current = undefined
      setUnconfirmed(undefined)
      setError('research.library.serverChanged')
      return
    }
    closing.current = value
    pendingClose.current = value
    setUnconfirmed(value)
    setError(undefined)
    setPending(true)
    try {
      await value.close()
      if (closing.current === value) {
        closing.current = undefined
        setUnconfirmed(undefined)
        setPending(false)
        return true
      }
    } catch {
      if (closing.current === value) {
        setError('research.library.closeFailed')
        setPending(false)
      }
    } finally {
      if (pendingClose.current === value) pendingClose.current = undefined
    }
  }, [])

  const bound = opened ?? unconfirmed
  const serverChanged = !!bound && (bound.state.owner.aborted || bound.base !== getBaseUrl())
  useEffect(() => {
    if (serverChanged) void close()
  }, [serverChanged, close])

  // Keep the existing grant for a paired chat or for the same session's
  // GitHub tab. Switching there never enables either source on its own.
  useEffect(() => {
    const state = current.current?.state
    const paired = sessionId && (sessionId === state?.chatId || withGitHub && sessionId === state?.sessionId)
    if (!local || !active && !paired) {
      created.current = undefined
      setChosen(undefined)
      setDirectory('')
      if (current.current || opening.current) void close()
    }
  }, [active, local, sessionId, withGitHub, close])
  useEffect(() => {
    const leave = () => { void close() }
    window.addEventListener('pagehide', leave)
    return () => {
      window.removeEventListener('pagehide', leave)
      leave()
    }
  }, [close])

  async function enable() {
    if (opening.current || closing.current || current.current || !local) return
    const controller = new AbortController()
    opening.current = controller
    const scope = connectionSignal()
    scope.addEventListener('abort', () => {
      if (opening.current === controller || current.current?.controller === controller) void close()
    }, { once: true, signal: controller.signal })
    setPending(true)
    setError(undefined)
    try {
      const workDir = selected?.workDir || directory
      if (!workDir) return
      const base = getBaseUrl()
      if (!localLibraryAvailable(base)) {
        setError('research.library.unauthorized')
        return
      }
      // Creating a library owner must not change the active chat. Retain its
      // receipt for retries even if the sidebar has not loaded the new row yet.
      const cached = created.current
      const owner = selected?.id ?? (cached?.workDir === workDir && cached.base === base
        ? cached.id
        : (await sessionsApi.create({ workDir, agentProfile: 'standard', permissionMode: 'default' }, { signal: controller.signal, pinServer: true })).sessionId)
      if (controller.signal.aborted || getBaseUrl() !== base) return
      if (!selected) created.current = { id: owner, workDir, base }
      setChosen(owner)
      const value = { ...await acquireLibrary(owner, controller.signal), workDir, controller }
      if (controller.signal.aborted) {
        await value.close()
        return
      }
      current.current = value
      const disconnected = () => {
        if (controller.signal.aborted || current.current?.controller !== controller) return
        void close().then(closed => {
          if (closed && !current.current && !opening.current) setError('research.library.changed')
        })
      }
      void value.closed.then(disconnected)
      setOpened(value)
    } catch (cause) {
      if (!controller.signal.aborted && current.current?.controller === controller) {
        if (await close()) setError(libraryError(cause))
      } else if (!controller.signal.aborted) setError(libraryError(cause))
    } finally {
      if (current.current?.controller !== controller) controller.abort()
      if (opening.current === controller) {
        opening.current = undefined
        setPending(false)
      }
    }
  }

  function rememberSelection(selection: Selection) {
    const previous = current.current
    if (!previous || previous.controller.signal.aborted || previous.controller !== opened?.controller) return
    const { chatId, paperScope, picks } = selection
    const last = previous.state
    if (last.chatId && (chatId !== last.chatId || last.paperScope !== paperScope)) {
      expireSelectionScope(last.chatId, last.paperScope)
    }
    current.current = { ...previous, state: { ...last, picks, chatId, paperScope } }
  }

  if (!active || !local) return null
  return (
    <section aria-label={t('research.library.title')} className="absolute inset-0 z-[var(--z-raised)] flex min-h-0 min-w-0 flex-col overflow-hidden bg-[var(--color-surface)] text-[var(--color-text-primary)]">
      {serverChanged || error === 'research.library.serverChanged' ? (
        <div className="m-auto flex max-w-[480px] flex-col gap-4 px-6">
          <ErrorState title={t('research.library.serverChanged')} size="sm" />
          <Button onClick={() => {
            chooseProject('')
            setError(undefined)
          }}>{t('research.library.chooseAgain')}</Button>
        </div>
      ) : opened ? (
        <LibraryWorkspace
          api={opened.api}
          subscribe={opened.subscribe}
          workDir={opened.workDir}
          onDisable={() => void close()}
          onSelection={rememberSelection}
          onChat={selection => {
            if (opened.controller.signal.aborted || !selection.chatId || current.current?.controller !== opened.controller) return
            requireSelectionScope(selection)
            rememberSelection(selection)
            useTabStore.getState().openTab(selection.chatId, t('research.library.chat'), 'session')
          }}
        />
      ) : unconfirmed ? (
        <div className="m-auto flex max-w-[480px] flex-col gap-4 px-6">
          {error && <ErrorState title={t(error)} size="sm" />}
          <Button onClick={() => void close()} loading={pending}>{t('research.library.disable')}</Button>
        </div>
      ) : (
        <ResearchStart icon={LibraryBig} title={t('research.library.title')} status={t('research.library.closed')}
          intro={t('research.library.intro', { mode: t('research.brainstorm.title') })} note={t('research.library.scope')}
          features={[
            [Files, t('research.library.useImport')],
            [BookOpenCheck, t('research.library.useRead')],
            [NotebookPen, t('research.library.useNotes')],
          ]}>
          {choices.length > 0 && (
            <SelectField
              label={t('research.library.project')} value={selected?.id ?? ''} onChange={id => chooseProject(id)}
              disabled={pending} size="md" title={selected?.workDir || undefined}
              hint={selected?.workDir && <span className="block truncate" dir="auto">{selected.workDir}</span>}
              options={[...choices.map(s => ({ value: s.id, label: researchSessionLabel(s.id, s.title, s.workDir) })),
                { value: '', label: t('research.library.anotherProject') }]}
            />
          )}
          {!selected && (
            <fieldset disabled={pending} className="min-w-0">
              <DirectoryPicker value={directory} onChange={path => chooseProject('', path)} placeholder={t('research.library.project')} />
              <p className="mt-2 text-xs text-[var(--color-text-secondary)]">{t('research.library.newSession')}</p>
            </fieldset>
          )}
          {error && <ErrorState title={t(error)} size="sm" />}
          <Button className="self-start" variant="primary" loading={pending}
            disabled={!selected && !directory} onClick={() => void enable()}
            icon={<ArrowRight size={15} strokeWidth={1.75} aria-hidden="true" />} iconPosition="end">
            {t('research.library.enable')}
          </Button>
        </ResearchStart>
      )}
    </section>
  )
}
