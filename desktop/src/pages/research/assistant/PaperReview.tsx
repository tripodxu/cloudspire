import { useEffect, useRef, useState } from 'react'
import { ApiError } from '@/api/client'
import { OriginalView } from '@/components/research/library/OriginalView'
import { libraryError, type EvidenceRef } from '@/components/research/library/libraryApi'
import { Button } from '@/components/ui/Button'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import type { TranslationKey } from '@/i18n'
import { useChatStore } from '@/stores/chatStore'
import { useSessionStore } from '@/stores/sessionStore'
import { useTabStore } from '@/stores/tabStore'
import { researchTopics } from '../../../../../src/shared/researchTopics'
import { openPairedChat } from '../library/pairedChat'
import { bindSelectionChat, selectionNames, type PendingChat } from '../library/selectionChat'
import { useResearchLanguage, useResearchTranslation } from '../tree/treeLanguage'
import { PaperFigures } from './PaperFigures'
import type { PaperFigureResult } from './paperFigureEvidence'
import type { ResearchSession } from './run'

type Reader = NonNullable<ResearchSession['paperReader']>
type Props = { reader: Reader; result: PaperFigureResult; question: string; localOnly: boolean }

// Only the local view gets access to the edition reader. Discussion requires
// the same review as the library and a fresh, separately bound chat.
export function PaperReview({ reader, result, question, localOnly }: Props) {
  const t = useResearchTranslation(useResearchLanguage(question))
  const draft = !!question.trim() && researchTopics(question.normalize('NFKC')).status !== 'restricted'
  const { api, sessionId, picks } = reader
  const workDir = useSessionStore(s => s.sessions.find(item => item.id === sessionId &&
    !item.archived && item.workDirExists !== false)?.workDir)
  const [original, setOriginal] = useState<EvidenceRef>()
  const [names, setNames] = useState<string[]>()
  const [error, setError] = useState<TranslationKey>()
  const [withdrawn, setWithdrawn] = useState(false)
  const [busy, setBusy] = useState(false)
  const pending = useRef<PendingChat>()
  const lifetime = useRef<AbortController>()
  const working = useRef(false)

  useEffect(() => {
    const controller = new AbortController()
    lifetime.current = controller
    function withdraw() {
      controller.abort()
      setWithdrawn(true)
    }
    const unsubscribe = reader.subscribe(withdraw)
    api.signal.addEventListener('abort', withdraw, { signal: controller.signal })
    if (api.signal.aborted) withdraw()
    return () => {
      controller.abort()
      unsubscribe()
    }
  }, [reader, api])

  async function act(action: 'original' | 'review' | 'confirm', ref?: EvidenceRef) {
    const current = lifetime.current
    const active = () => !!current && !current.signal.aborted && !api.signal.aborted &&
      useTabStore.getState().activeTabId === sessionId
    if (working.current || !active() || action !== 'original' && (localOnly || !workDir)) return
    working.current = true
    setBusy(true)
    setError(undefined)
    let verified = false
    try {
      await reader.verifyOriginals()
      verified = true
      if (!active()) return
      if (action === 'confirm') {
        if (!workDir || !names) return
        const title = t('research.library.chat')
        const selection = await bindSelectionChat(api, reader, workDir, title, pending, active)
        if (!selection?.chatId || !active()) return
        await openPairedChat(selection, api.signal, title)
        const chat = useChatStore.getState()
        const { chatId } = selection
        const target = chat.sessions[chatId]
        if (draft && useTabStore.getState().activeTabId === chatId && !target?.composerDraft && !target?.composerPrefill) {
          // Paths and PDF payloads never go in the draft. Opening the paired
          // session is not permission to send even the user's own question.
          chat.queueComposerPrefill(chatId, { text: question, mode: 'replace' }, { restoreMissingSession: true })
        }
        return
      }
      const review = await api.post<{ sourceId: string; title?: string; file?: string }[]>('review', { expectedPicks: picks })
      if (!active()) return
      const labels = selectionNames(review, picks, t('research.library.metadata'))
      if (action === 'review') setNames(labels)
      else if (ref && picks.some(pick => pick.sourceId === ref.sourceId && pick.sourceRevision === ref.revision)) setOriginal(ref)
      else throw new ApiError(409, null)
    } catch (cause) {
      if (!active()) return
      if (!verified || action !== 'confirm' || cause instanceof ApiError && [403, 404, 409].includes(cause.status)) {
        current?.abort()
        setWithdrawn(true)
      } else setError(libraryError(cause))
    } finally {
      working.current = false
      if (current && !current.signal.aborted) {
        setBusy(false)
        if (action === 'confirm') setNames(undefined)
      }
    }
  }

  if (withdrawn || api.signal.aborted) return <p role="alert">{t('research.library.changed')}</p>
  return <>
    <PaperFigures t={t} result={result} onOpen={ref => void act('original', ref)} />
    {!localOnly && workDir && result.checked > 0 && <Button size="sm" variant="secondary" disabled={busy}
      onClick={() => void act('review')}>{t('research.assistant.paperDiscuss')}</Button>}
    {error && <p role="alert" className="text-xs text-[var(--color-error)]">{t(error)}</p>}
    {original && <OriginalView api={api} authorized sourceId={original.sourceId} evidence={original} onClose={() => setOriginal(undefined)} />}
    {names && !localOnly && <ConfirmDialog open onClose={() => setNames(undefined)} onConfirm={() => act('confirm')}
      title={t('research.library.chat')} confirmLabel={t('research.library.newChat')} confirmVariant="primary"
      cancelLabel={t('common.cancel')} loading={busy} body={<>
        {t('research.library.chatConsent', { count: names.length })}
        <span className="scrollbar-autohide my-2 block max-h-40 overflow-auto">
          {names.map((name, i) => <span key={picks[i]!.sourceId} className="block break-words py-0.5 text-xs">{name}</span>)}
        </span>
        {t(draft ? 'research.assistant.paperDraft' : 'research.assistant.paperNoDraft')}
      </>} />}
  </>
}
